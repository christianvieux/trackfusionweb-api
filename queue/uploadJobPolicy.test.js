import {
  buildAnalysisJobOptions,
  buildUploadJobOptions,
  classifyUploadFailure,
  publicUploadFailure,
} from "./uploadJobPolicy.js";

test("deduplicates retries for the same user upload key", () => {
  const first = buildUploadJobOptions("track", 42, "uploads/42/example.wav");
  const repeated = buildUploadJobOptions("track", 42, "uploads/42/example.wav");
  const otherUser = buildUploadJobOptions("track", 7, "uploads/7/example.wav");

  expect(first).toEqual(repeated);
  expect(first.jobId).not.toBe(otherUser.jobId);
  expect(first).toMatchObject({
    attempts: 3,
    backoff: { type: "exponential", delay: 1_000 },
    removeOnComplete: { age: 86_400, count: 1_000 },
    removeOnFail: { age: 2_592_000, count: 5_000 },
  });
});

test("does not change the blocked profile-picture compatibility queue", () => {
  const options = buildUploadJobOptions(
    "profile",
    42,
    "uploads/42/profile.png",
  );

  expect(options).not.toHaveProperty("removeOnComplete");
  expect(options).not.toHaveProperty("removeOnFail");
});

test("keeps the analysis job ID and retry policy for previously submitted audio", () => {
  const options = buildAnalysisJobOptions(7, "uploads/7/demo.wav", "50-100");
  expect(options).toMatchObject({
    jobId: "analysis-c6933f5fa1612b609641a32147993474",
    attempts: 2,
    backoff: 1000,
    removeOnComplete: { count: 1000 },
    removeOnFail: { count: 5000 },
  });
  const differentRange = buildAnalysisJobOptions(7, "uploads/7/demo.wav", "75-150");
  expect(differentRange.jobId).not.toBe(options.jobId);
});

test("maps worker details to safe client errors", () => {
  expect(classifyUploadFailure("Failed to validate audio file: corrupt atom")).toEqual({
    code: "INVALID_AUDIO",
    error: "We couldn't read this audio file. Try another supported file.",
    permanent: true,
  });
  expect(classifyUploadFailure("ECONNRESET storage.internal.local")).toEqual({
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

test("maps a legacy failure message without disclosing storage details", () => {
  expect(publicUploadFailure("Upload file not found: private/file.wav")).toEqual({
    code: "UPLOAD_EXPIRED",
    error: "The temporary upload expired. Select the files and try again.",
  });
});
