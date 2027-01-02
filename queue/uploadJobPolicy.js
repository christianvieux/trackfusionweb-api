import crypto from "crypto";
import { getUploadConstraints, MEBIBYTE } from "../utils/uploadConstraints.js";
import { withActiveJobRetention } from "./jobRetention.js";

function uploadJobId(kind, userId, key) {
  const digest = crypto
    .createHash("sha256")
    .update(`${kind}\0${userId}\0${key}`)
    .digest("hex")
    .slice(0, 32);

  return `${kind}-${digest}`;
}

export function buildAnalysisJobOptions(userId, key, bpmRange) {
  // Analyzing the same file in a different tempo range is a separate job.
  return withActiveJobRetention({
    jobId: uploadJobId("analysis", userId, `${key}\0${bpmRange}`),
    attempts: 2,
    backoff: 1000,
  });
}

export function buildUploadJobOptions(kind, userId, key) {
  const options = {
    jobId: uploadJobId(kind, userId, key),
    attempts: 3,
    backoff: { type: "exponential", delay: 1_000 },
  };

  return kind === "track" ? withActiveJobRetention(options) : options;
}

export function classifyUploadFailure(reason) {
  const message = String(reason || "");
  const constraints = getUploadConstraints();
  const audioLimit = constraints.audio.maxBytes / MEBIBYTE;
  const imageLimit = constraints.image.maxBytes / MEBIBYTE;

  if (/profile picture was replaced|invalid upload key/i.test(message)) {
    return {
      code: "UPLOAD_EXPIRED",
      error: "This upload is no longer available.",
      permanent: true,
    };
  }
  if (/image.*(?:file size exceeds|exceeds.*size)|image file exceeds/i.test(message)) {
    return {
      code: "IMAGE_TOO_LARGE",
      error: `Your artwork exceeds the ${imageLimit} MiB limit. Choose a smaller file.`,
      permanent: true,
    };
  }
  if (/audio.*(?:file size exceeds|exceeds.*size)|audio file exceeds|file size exceeds|entity too large/i.test(message)) {
    return {
      code: "AUDIO_TOO_LARGE",
      error: `Your audio file exceeds the ${audioLimit} MiB limit. Choose a smaller file.`,
      permanent: true,
    };
  }
  if (/audio duration exceeds/i.test(message)) {
    return {
      code: "AUDIO_TOO_LONG",
      error: "The audio is longer than the allowed duration.",
      permanent: true,
    };
  }
  if (/unsupported audio format/i.test(message)) {
    return {
      code: "UNSUPPORTED_AUDIO_FORMAT",
      error: "This audio format isn't supported. Choose a WAV, MP3, M4A, AAC, or OGG file.",
      permanent: true,
    };
  }
  if (/dimensions too small/i.test(message)) {
    return {
      code: "ARTWORK_TOO_SMALL",
      error: `This artwork is too small. Please use an image at least ${constraints.image.minWidth} × ${constraints.image.minHeight} pixels.`,
      permanent: true,
    };
  }
  if (/pixel limit|dimensions too large|input image exceeds/i.test(message)) {
    return {
      code: "ARTWORK_DIMENSIONS_UNSAFE",
      error: "This artwork is too large to process safely. Choose an image with smaller dimensions.",
      permanent: true,
    };
  }
  if (/unsupported image|invalid image|process track artwork/i.test(message)) {
    return {
      code: "INVALID_IMAGE",
      error: "We couldn't read this artwork. Try another JPEG, PNG, WebP, HEIC, or HEIF image.",
      permanent: true,
    };
  }
  if (/invalid audio|audio file structure|analyze audio|validate audio/i.test(message)) {
    return {
      code: "INVALID_AUDIO",
      error: "We couldn't read this audio file. Try another supported file.",
      permanent: true,
    };
  }
  // A DNS lookup failure (ENOTFOUND) says nothing about the object.
  if (/upload file not found|no such key|\bNotFound\b/i.test(message)) {
    return {
      code: "UPLOAD_EXPIRED",
      error: "The temporary upload expired. Select the files and try again.",
      permanent: true,
    };
  }

  return {
    code: "PROCESSING_FAILED",
    error: "We couldn't process this track. Please try again.",
    permanent: false,
  };
}

export function publicUploadFailure(reasonOrFailure) {
  // Older jobs stored only Bull's failure message. Keep raw diagnostics and
  // the internal retry decision out of the HTTP response.
  let failure = reasonOrFailure;
  if (typeof failure === "string" || !failure) {
    failure = classifyUploadFailure(failure);
  }
  return { code: failure.code, error: failure.error };
}
