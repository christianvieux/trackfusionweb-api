import Joi from "joi";
import { TRACK_CATEGORIES, TRACK_GENRES, TRACK_MOODS } from "./trackAttributes.js";
import { getUploadConstraints, MEBIBYTE, TRACK_METADATA_LIMITS } from "./uploadConstraints.js";

export const uploadReferenceSchema = Joi.object({
  key: Joi.string().trim().required(),
  // Accepted for older clients, but never retained in Redis jobs.
  uploadUrl: Joi.string().optional().strip(),
  publicUrl: Joi.string().optional().strip(),
}).required();

function metadataListSchema(label, allowedValues) {
  return Joi.any()
    .custom((value, helpers) => {
      const values = (Array.isArray(value) ? value : String(value || "").split(","))
        .map((item) => String(item).trim())
        .filter(Boolean);

      if (!values.length) return [];
      if (values.some((item) => !allowedValues.includes(item))) {
        return helpers.error("any.only");
      }
      return [...new Set(values)];
    })
    .default([])
    .messages({
      "any.only": `${label} contains an unsupported value`,
    });
}

const { nameMaxLength, descriptionMaxLength, bpmMin, bpmMax } = TRACK_METADATA_LIMITS;
const trackName = Joi.string().trim().min(1).max(nameMaxLength).required().messages({
  "string.empty": "Track title is required",
  "string.max": `Track title cannot exceed ${nameMaxLength} characters`,
  "any.required": "Track title is required",
});
const trackDescription = Joi.string().max(descriptionMaxLength).allow("").messages({
  "string.max": `Track description cannot exceed ${descriptionMaxLength} characters`,
  "any.required": "Track description is required",
});
const bpmRangeMessage = `BPM must be between ${bpmMin} and ${bpmMax}`;

export const uploadTrackSchema = Joi.object({
  trackUrl: uploadReferenceSchema,
  imageUrl: uploadReferenceSchema.optional(),
  name: trackName,
  artist: Joi.string().trim().max(255).allow(null, "").optional(),
  description: trackDescription.optional(),
  is_private: Joi.boolean().default(false),
  category: Joi.string().valid(...TRACK_CATEGORIES).allow(null, "").optional().messages({
    "any.only": "Select a supported track category",
  }),
  genre: metadataListSchema("Genre", TRACK_GENRES),
  mood: metadataListSchema("Mood", TRACK_MOODS),
  bpm: Joi.number().integer().min(bpmMin).max(bpmMax).allow(null).optional().messages({
    "number.base": "BPM must be a whole number",
    "number.integer": "BPM must be a whole number",
    "number.min": bpmRangeMessage,
    "number.max": bpmRangeMessage,
  }),
});

export const updateTrackSchema = Joi.object({
  name: trackName,
  description: trackDescription.required(),
  is_private: Joi.boolean().required().messages({
    "any.required": "Track privacy setting is required",
  }),
});

export function safeUploadFailure(reason) {
  const message = String(reason || "");
  const constraints = getUploadConstraints();
  const audioLimit = constraints.audio.maxBytes / MEBIBYTE;
  const imageLimit = constraints.image.maxBytes / MEBIBYTE;

  if (/profile picture was replaced|invalid upload key/i.test(message)) {
    return { code: "UPLOAD_EXPIRED", error: "This upload is no longer available.", permanent: true };
  }
  if (/image.*(?:file size exceeds|exceeds.*size)|image file exceeds/i.test(message)) {
    return { code: "IMAGE_TOO_LARGE", error: `Your artwork exceeds the ${imageLimit} MiB limit. Choose a smaller file.`, permanent: true };
  }
  if (/audio.*(?:file size exceeds|exceeds.*size)|audio file exceeds|file size exceeds|entity too large/i.test(message)) {
    return { code: "AUDIO_TOO_LARGE", error: `Your audio file exceeds the ${audioLimit} MiB limit. Choose a smaller file.`, permanent: true };
  }
  if (/audio duration exceeds/i.test(message)) {
    return { code: "AUDIO_TOO_LONG", error: "The audio is longer than the allowed duration.", permanent: true };
  }
  if (/unsupported audio format/i.test(message)) {
    return { code: "UNSUPPORTED_AUDIO_FORMAT", error: "This audio format isn't supported. Choose a WAV, MP3, M4A, AAC, or OGG file.", permanent: true };
  }
  if (/dimensions too small/i.test(message)) {
    return { code: "ARTWORK_TOO_SMALL", error: `This artwork is too small. Please use an image at least ${constraints.image.minWidth} × ${constraints.image.minHeight} pixels.`, permanent: true };
  }
  if (/pixel limit|dimensions too large|input image exceeds/i.test(message)) {
    return { code: "ARTWORK_DIMENSIONS_UNSAFE", error: "This artwork is too large to process safely. Choose an image with smaller dimensions.", permanent: true };
  }
  if (/unsupported image|invalid image|process track artwork/i.test(message)) {
    return { code: "INVALID_IMAGE", error: "We couldn't read this artwork. Try another JPEG, PNG, WebP, HEIC, or HEIF image.", permanent: true };
  }
  if (/invalid audio|audio file structure|analyze audio|validate audio/i.test(message)) {
    return { code: "INVALID_AUDIO", error: "We couldn't read this audio file. Try another supported file.", permanent: true };
  }
  // A DNS lookup failure (ENOTFOUND) says nothing about the object.
  if (/upload file not found|no such key|\bNotFound\b/i.test(message)) {
    return { code: "UPLOAD_EXPIRED", error: "The temporary upload expired. Select the files and try again.", permanent: true };
  }

  return {
    code: "PROCESSING_FAILED",
    error: "We couldn't process this track. Please try again.",
    permanent: false,
  };
}

export function publicUploadFailure(reasonOrFailure) {
  const failure = typeof reasonOrFailure === "string"
    ? safeUploadFailure(reasonOrFailure)
    : reasonOrFailure || safeUploadFailure();
  return { code: failure.code, error: failure.error };
}
