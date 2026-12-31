import { profilePictureUploadQueue } from "./uploadQueue.js";
import { getUserById } from "../controllers/userController.js";
import { queryToDatabase } from "../services/dbService.js";
import { s3Service } from "../services/s3Service.js";

jest.mock("./createQueue.js", () => ({
  createQueue: () => ({ process: jest.fn() }),
}));
jest.mock("../controllers/trackController.js", () => ({}));
jest.mock("../controllers/userController.js", () => ({ getUserById: jest.fn() }));
jest.mock("../services/dbService.js", () => ({ queryToDatabase: jest.fn() }));
jest.mock("../services/audioService.js", () => ({}));
jest.mock("../services/imageService.js", () => ({
  imageService: { validateImage: jest.fn().mockResolvedValue({ isValid: true }) },
}));
jest.mock("../utils/cleanup.js", () => ({ cleanupFiles: jest.fn() }));
jest.mock("../utils/apiErrors.js", () => ({ logDiagnostic: jest.fn() }));
jest.mock("../services/s3Service.js", () => ({
  s3Service: {
    finalUploadKey: () => "profiles/7/new.png",
    getMetadata: jest.fn().mockResolvedValue({ exists: true, contentLength: 100 }),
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
  s3Service.generateSecureUrl.mockRejectedValueOnce(new Error("Signing temporarily unavailable"));

  await expect(processProfile(job)).rejects.toThrow("Signing temporarily unavailable");
  expect(s3Service.deleteFile).not.toHaveBeenCalled();

  getUserById.mockResolvedValueOnce({ profile_picture_url: "profiles/7/replacement.png" });
  await expect(processProfile(job)).rejects.toThrow("Profile picture was replaced by a newer upload");
  expect(job.discard).toHaveBeenCalled();
  expect(s3Service.finalizeProfilePictureUpload).toHaveBeenCalledTimes(1);
  expect(queryToDatabase).not.toHaveBeenCalled();
  expect(s3Service.deleteFile).toHaveBeenCalledWith("uploads/7/new.png");
});

test("profile replacement keeps the new image and finishes even if deleting the old object fails", async () => {
  const job = profileJob();
  getUserById.mockResolvedValue({ profile_picture_url: "profiles/7/original.png" });
  s3Service.generateSecureUrl.mockResolvedValue("https://storage.example/new.png");
  queryToDatabase.mockResolvedValueOnce({ rowCount: 1 }).mockResolvedValueOnce({ rows: [] });
  s3Service.deleteFile.mockRejectedValueOnce(new Error("fixture S3 unavailable"));
  const log = jest.spyOn(console, "error").mockImplementation(() => {});
  try {
    await expect(processProfile(job)).resolves.toBe("https://storage.example/new.png");
    expect(queryToDatabase.mock.calls[0][1]).toEqual([7, "profiles/7/new.png", "profiles/7/original.png"]);
    expect(s3Service.deleteFile.mock.calls).toEqual([["profiles/7/original.png"], ["uploads/7/new.png"]]);
    expect(log).toHaveBeenCalled();
  } finally {
    log.mockRestore();
  }
});
