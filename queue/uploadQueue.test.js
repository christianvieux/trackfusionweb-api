import { trackUploadQueue, profilePictureUploadQueue } from "./uploadQueue.js";
import { getUserById } from "../services/userService.js";
import { queryToDatabase } from "../services/dbService.js";
import { enqueueMediaDeletion } from "./mediaCleanupQueue.js";
import { s3Service } from "../services/s3Service.js";

jest.mock("./createQueue.js", () => ({
  createQueue: () => ({ process: jest.fn() }),
}));

jest.mock("../services/userService.js", () => ({ getUserById: jest.fn() }));
jest.mock("../services/dbService.js", () => {
  const query = jest.fn();
  return { queryToDatabase: query, withTransaction: callback => callback(query) };
});
jest.mock("./mediaCleanupQueue.js", () => ({ enqueueMediaDeletion: jest.fn() }));
jest.mock("../services/audioService.js", () => ({
  audioService: { validateAudio: jest.fn().mockResolvedValue({ isValid: true, metadata: { duration: 3, format: "wav" } }) },
}));
jest.mock("../services/imageService.js", () => ({
  imageService: { validateImage: jest.fn().mockResolvedValue({ isValid: true }) },
}));
jest.mock("../utils/cleanup.js", () => ({ cleanupFiles: jest.fn() }));
jest.mock("../utils/apiErrors.js", () => ({ logDiagnostic: jest.fn() }));
jest.mock("../services/s3Service.js", () => ({
  belongsToUserUpload: jest.requireActual("../services/s3Service.js").belongsToUserUpload,
  s3Service: {
    finalUploadKey: (key, id, type) => type === "TRACK" ? "tracks/7/test.wav" : "profiles/7/new.png",
    getMetadata: jest.fn().mockResolvedValue({ exists: true, contentLength: 100, etag: '"fixture"', lastModified: new Date(1000) }),
    downloadToTemp: jest.fn().mockResolvedValue({ filePath: "/fixture/new.png", etag: "validated" }),
    copyValidatedUpload: jest.fn().mockResolvedValue({ url: "profiles/7/new.png" }),
    generateSecureUrl: jest.fn(),
    deleteFile: jest.fn().mockResolvedValue(true),
  },
}));

function profileJob() {
  const job = {
    data: { userId: 7, imageUrl: { key: "uploads/7/new.png" } },
    progress: jest.fn(),
    discard: jest.fn(),
    attemptsMade: 0,
    opts: { attempts: 3 },
  };
  job.update = jest.fn(async (data) => { job.data = data; });
  return job;
}

const processProfile = profilePictureUploadQueue.process.mock.calls[0][1];

beforeEach(() => jest.clearAllMocks());

test("a stalled job recovers its committed profile image after staging was removed", async () => {
  const job = profileJob();
  getUserById.mockResolvedValue({ profile_picture_url: "profiles/7/new.png" });
  s3Service.generateSecureUrl.mockResolvedValue("https://storage.example/new.png");

  await expect(processProfile(job)).resolves.toBe("https://storage.example/new.png");
  expect(s3Service.downloadToTemp).not.toHaveBeenCalled();
  expect(queryToDatabase).not.toHaveBeenCalled();
});

test("a retry cannot overwrite a profile image committed by a newer job", async () => {
  const job = profileJob();
  getUserById.mockResolvedValueOnce({ profile_picture_url: "profiles/7/original.png" });
  queryToDatabase.mockResolvedValueOnce({}).mockResolvedValueOnce({ rowCount: 1 });
  s3Service.generateSecureUrl.mockRejectedValueOnce(new Error("Signing temporarily unavailable"));

  await expect(processProfile(job)).rejects.toThrow("Signing temporarily unavailable");
  expect(s3Service.deleteFile).not.toHaveBeenCalled();

  getUserById.mockResolvedValueOnce({ profile_picture_url: "profiles/7/replacement.png" });
  await expect(processProfile(job)).rejects.toThrow("Profile picture was replaced by a newer upload");
  expect(job.discard).toHaveBeenCalled();
  expect(s3Service.copyValidatedUpload).toHaveBeenCalledTimes(1);
  expect(s3Service.deleteFile).not.toHaveBeenCalled();
});

test("profile replacement registers old media for deferred conditional cleanup", async () => {
  const job = profileJob();
  getUserById.mockResolvedValue({ profile_picture_url: "profiles/7/original.png" });
  s3Service.generateSecureUrl.mockResolvedValue("https://storage.example/new.png");
  queryToDatabase.mockResolvedValueOnce({}).mockResolvedValueOnce({ rowCount: 1 });
  s3Service.getMetadata
    .mockResolvedValueOnce({ exists: true, contentLength: 80, etag: '"old"', lastModified: new Date(1000) });
  await expect(processProfile(job)).resolves.toBe("https://storage.example/new.png");
  expect(s3Service.copyValidatedUpload).toHaveBeenCalledWith("uploads/7/new.png", "profiles/7/new.png", "validated");
  expect(enqueueMediaDeletion).toHaveBeenCalledWith("profiles/7/original.png",
    expect.any(Number), 60_000, undefined, { etag: '"old"', size: 80, modified: 1000, version: null });
  expect(s3Service.deleteFile).not.toHaveBeenCalled();
});

const processTrack = trackUploadQueue.process.mock.calls[0][1];

test("a retry after commit reuses the same track without reading staging again", async () => {
  const job = profileJob();
  job.data = { userId: 7, trackUrl: { key: "uploads/7/test.wav" } };
  queryToDatabase.mockResolvedValueOnce({ rows: [{ id: 9, image_url: null }] });
  await expect(processTrack(job)).resolves.toEqual({ id: 9, image_url: null });
  expect(s3Service.downloadToTemp).not.toHaveBeenCalled();
  expect(s3Service.copyValidatedUpload).not.toHaveBeenCalled();
});

test("a replaced source prevents insertion and keeps the upload retryable", async () => {
  const job = profileJob();
  job.data = { userId: 7, trackUrl: { key: "uploads/7/test.wav" } };
  queryToDatabase.mockResolvedValue({ rows: [] });
  s3Service.copyValidatedUpload.mockRejectedValueOnce(new Error("Precondition failed"));

  await expect(processTrack(job)).rejects.toThrow("Precondition failed");

  expect(s3Service.downloadToTemp).toHaveBeenCalledWith("uploads/7/test.wav", {
    maxBytes: expect.any(Number), media: "Audio",
  });
  expect(s3Service.copyValidatedUpload).toHaveBeenCalledWith("uploads/7/test.wav", "tracks/7/test.wav", "validated");
  expect(queryToDatabase.mock.calls.some(([sql]) => sql.includes("INSERT"))).toBe(false);
  expect(job.discard).not.toHaveBeenCalled();
});

test.each([
  ["Failed to download file: getaddrinfo ENOTFOUND storage", "PROCESSING_FAILED", false],
  ["Upload file not found", "UPLOAD_EXPIRED", true],
])("only permanent download failures stop retries for %s", async (reason, code, permanent) => {
  const job = profileJob();
  job.data = { userId: 7, trackUrl: { key: "uploads/7/test.wav" } };
  queryToDatabase.mockResolvedValueOnce({ rows: [] });
  s3Service.downloadToTemp.mockRejectedValueOnce(new Error(reason));

  await expect(processTrack(job)).rejects.toThrow(reason);
  expect(job.data.failure).toMatchObject({ code, permanent });
  expect(job.discard).toHaveBeenCalledTimes(permanent ? 1 : 0);
  expect(s3Service.copyValidatedUpload).not.toHaveBeenCalled();
});

test("a competing attempt that commits during validation wins under the owner lock", async () => {
  const job = profileJob();
  job.data = { userId: 7, trackUrl: { key: "uploads/7/test.wav" } };
  const track = { id: 9, image_url: "covers/7/existing.webp" };
  queryToDatabase
    .mockResolvedValueOnce({ rows: [] })
    .mockResolvedValueOnce({})
    .mockResolvedValueOnce({ rows: [track] });
  s3Service.generateSecureUrl.mockResolvedValueOnce("signed-cover");

  await expect(processTrack(job)).resolves.toEqual({ id: 9, image_url: "signed-cover" });
  expect(queryToDatabase).toHaveBeenNthCalledWith(
    2, expect.stringContaining("pg_advisory_xact_lock"), ["7"],
  );
  expect(s3Service.downloadToTemp).toHaveBeenCalledTimes(1);
  expect(s3Service.copyValidatedUpload).not.toHaveBeenCalled();
  expect(queryToDatabase).toHaveBeenCalledTimes(3);
});
