import { profilePictureUploadQueue } from "./uploadQueue.js";
import { getUserById } from "../controllers/userController.js";
import { queryToDatabase } from "../services/dbService.js";
import { enqueueMediaDeletion } from "./mediaCleanupQueue.js";
import { s3Service } from "../services/s3Service.js";

jest.mock("./createQueue.js", () => ({
  createQueue: () => ({ process: jest.fn() }),
}));
jest.mock("../controllers/trackController.js", () => ({}));
jest.mock("../controllers/userController.js", () => ({ getUserById: jest.fn() }));
jest.mock("../services/dbService.js", () => {
  const query = jest.fn();
  return { queryToDatabase: query, withTransaction: callback => callback(query) };
});
jest.mock("./mediaCleanupQueue.js", () => ({ enqueueMediaDeletion: jest.fn() }));
jest.mock("../services/audioService.js", () => ({}));
jest.mock("../services/imageService.js", () => ({
  imageService: { validateImage: jest.fn().mockResolvedValue({ isValid: true }) },
}));
jest.mock("../utils/cleanup.js", () => ({ cleanupFiles: jest.fn() }));
jest.mock("../utils/apiErrors.js", () => ({ logDiagnostic: jest.fn() }));
jest.mock("../services/s3Service.js", () => ({
  s3Service: {
    finalUploadKey: () => "profiles/7/new.png",
    getMetadata: jest.fn().mockResolvedValue({ exists: true, contentLength: 100, etag: '"fixture"', lastModified: new Date(1000) }),
    downloadToTemp: jest.fn().mockResolvedValue({ filePath: "/fixture/new.png" }),
    finalizeProfilePictureUpload: jest.fn().mockResolvedValue({ url: "profiles/7/new.png" }),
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
  expect(s3Service.finalizeProfilePictureUpload).toHaveBeenCalledTimes(1);
  expect(s3Service.deleteFile).not.toHaveBeenCalled();
});

test("profile replacement registers old media for deferred conditional cleanup", async () => {
  const job = profileJob();
  getUserById.mockResolvedValue({ profile_picture_url: "profiles/7/original.png" });
  s3Service.generateSecureUrl.mockResolvedValue("https://storage.example/new.png");
  queryToDatabase.mockResolvedValueOnce({}).mockResolvedValueOnce({ rowCount: 1 });
  s3Service.getMetadata.mockResolvedValueOnce({ exists: true, contentLength: 100 })
    .mockResolvedValueOnce({ exists: true, contentLength: 80, etag: '"old"', lastModified: new Date(1000) });
  await expect(processProfile(job)).resolves.toBe("https://storage.example/new.png");
  expect(enqueueMediaDeletion).toHaveBeenCalledWith("profiles/7/original.png",
    expect.any(Number), 60_000, undefined, { etag: '"old"', size: 80, modified: 1000, version: null });
  expect(s3Service.deleteFile).not.toHaveBeenCalled();
});
