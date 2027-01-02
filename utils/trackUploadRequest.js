import Joi from "joi";
import { TRACK_CATEGORIES, TRACK_GENRES, TRACK_MOODS } from "./trackAttributes.js";
import { TRACK_METADATA_LIMITS } from "./uploadConstraints.js";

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
