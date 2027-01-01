import { getUploadConstraints } from "./uploadConstraints.js";
import {
  safeUploadFailure,
  publicUploadFailure,
  updateTrackSchema,
  uploadTrackSchema,
} from "./trackUploadRequest.js";

const validRequest = {
  trackUrl: {
    key: "uploads/42/demo.m4a",
    uploadUrl: "https://storage.example/signed-put",
    publicUrl: "uploads/42/demo.m4a",
  },
  name: "R&B — live mix",
  description: "A local regression fixture",
  is_private: "true",
  category: "Music",
  genre: "R&B,Electronic",
  mood: ["Energetic"],
  bpm: "120",
};

test("normalizes metadata and strips signed URLs before queueing", () => {
  const { error, value } = uploadTrackSchema.validate(validRequest);

  expect(error).toBeUndefined();
  expect(value).toEqual({
    trackUrl: { key: "uploads/42/demo.m4a" },
    name: "R&B — live mix",
    description: "A local regression fixture",
    is_private: true,
    category: "Music",
    genre: ["R&B", "Electronic"],
    mood: ["Energetic"],
    bpm: 120,
  });
});

test.each([
  ["mood", "Unknown", "Mood contains an unsupported value"],
  ["bpm", 301, "BPM must be between 0 and 300"],
])("rejects invalid %s metadata with a specific message", (field, value, message) => {
  const request = { ...validRequest, [field]: value };
  const { error } = uploadTrackSchema.validate(request);
  expect(error.details[0].message).toBe(message);
});

test("allows optional category, genre, and mood metadata", () => {
  const { error, value } = uploadTrackSchema.validate({
    ...validRequest,
    category: undefined,
    genre: "",
    mood: undefined,
  });

  expect(error).toBeUndefined();
  expect(value).toEqual(expect.objectContaining({ genre: [], mood: [] }));
});

test("maps worker details to safe client errors", () => {
  expect(safeUploadFailure("Failed to validate audio file: corrupt atom")).toEqual({
    code: "INVALID_AUDIO",
    error: "We couldn't read this audio file. Try another supported file.",
    permanent: true,
  });
  expect(safeUploadFailure("ECONNRESET storage.internal.local")).toEqual({
    code: "PROCESSING_FAILED",
    error: "We couldn't process this track. Please try again.",
    permanent: false,
  });
});

test("serializes only safe worker failure fields", () => {
  expect(publicUploadFailure({
    code: "PROCESSING_FAILED",
    error: "We couldn't process this track. Please try again.",
    permanent: false,
    stack: "private stack",
  })).toEqual({
    code: "PROCESSING_FAILED",
    error: "We couldn't process this track. Please try again.",
  });
});

test("allows an empty optional description when an owner updates a track", () => {
  const { error, value } = updateTrackSchema.validate({
    name: "Updated title",
    description: "",
    is_private: "true",
  });

  expect(error).toBeUndefined();
  expect(value).toEqual({
    name: "Updated title",
    description: "",
    is_private: true,
  });
});

test("creation and editing enforce the published metadata limits", () => {
  const { nameMaxLength, descriptionMaxLength, bpmMin, bpmMax } = getUploadConstraints().metadata;
  const fields = { name: "x".repeat(nameMaxLength), description: "x".repeat(descriptionMaxLength), is_private: false };
  const upload = { ...fields, trackUrl: validRequest.trackUrl };
  for (const [schema, request] of [[uploadTrackSchema, upload], [updateTrackSchema, fields]]) {
    expect(schema.validate(request).error).toBeUndefined();
    for (const field of ["name", "description"]) {
      expect(schema.validate({ ...request, [field]: fields[field] + "x" }).error).toBeDefined();
    }
  }
  for (const bpm of [bpmMin, bpmMax]) {
    expect(uploadTrackSchema.validate({ ...upload, bpm }).error).toBeUndefined();
  }
  for (const bpm of [bpmMin - 1, bpmMax + 1]) {
    expect(uploadTrackSchema.validate({ ...upload, bpm }).error).toBeDefined();
  }
});

test("only edits require an explicit description and privacy setting", () => {
  const name = "Track";
  expect(uploadTrackSchema.validate({ name, trackUrl: validRequest.trackUrl }).value.is_private).toBe(false);
  expect(updateTrackSchema.validate({ name, is_private: true }).error).toBeDefined();
  expect(updateTrackSchema.validate({ name, description: "" }).error).toBeDefined();
});
