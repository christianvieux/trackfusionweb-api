import { stat } from "node:fs/promises";
import { parseFile } from "music-metadata";
import { normalizeAudioType } from "../utils/mediaTypes.js";
import { getUploadConstraints, MEBIBYTE } from "../utils/uploadConstraints.js";

function detectedType(container = "") {
  const type = container.trim().toLowerCase();
  // Check AAC first because ADTS is reported as ADTS/MPEG-4.
  if (/adts|aac/.test(type)) return "aac";
  if (/m4a|mp4|isom|mpeg-4/.test(type)) return "m4a";
  if (type.includes("mpeg")) return "mp3";
  if (type.includes("wave")) return "wav";
  if (type.includes("ogg")) return "ogg";
  return normalizeAudioType(type);
}

export const audioService = {
  async validateAudio(filePath) {
    const constraints = getUploadConstraints().audio;
    const { size } = await stat(filePath);
    if (size > constraints.maxBytes) {
      return { isValid: false, error: `Audio file exceeds the ${constraints.maxBytes / MEBIBYTE} MiB limit` };
    }

    let format;
    try {
      // The worker uses only format metadata. Embedded covers can be large.
      ({ format } = await parseFile(filePath, { skipCovers: true, duration: true }));
    } catch (error) {
      if (error.syscall) throw error;
      return { isValid: false, error: "Invalid audio file structure" };
    }

    if (!format?.container || !format.sampleRate || !format.numberOfChannels ||
        !Number.isFinite(format.duration) || format.duration <= 0) {
      return { isValid: false, error: "Invalid audio file structure" };
    }

    const type = detectedType(format.container);
    if (!constraints.allowedTypes.map(normalizeAudioType).includes(type)) {
      return { isValid: false, error: "Unsupported audio format" };
    }
    if (format.duration > constraints.maxDurationSeconds) {
      return { isValid: false, error: "Audio duration exceeds maximum allowed length" };
    }

    return {
      isValid: true,
      metadata: { duration: Math.floor(format.duration), format: type },
    };
  },
};
