import { s3Service } from "../services/s3Service.js";
import { audioService } from "../services/audioService.js";
import { createAnalysisWorkspace, requireScratchSpace } from "../utils/analysisScratch.js";
import { rm } from "node:fs/promises";

jest.mock("./createQueue.js", () => ({
  createQueue: () => ({ process: jest.fn() }),
}));
jest.mock("../services/s3Service.js", () => ({
  s3Service: { getMetadata: jest.fn(), downloadToTemp: jest.fn() },
}));
jest.mock("../services/audioService.js", () => ({
  audioService: { validateAudio: jest.fn() },
}));
jest.mock("../utils/analysisScratch.js", () => ({
  createAnalysisWorkspace: jest.fn(),
  requireScratchSpace: jest.fn(),
}));
jest.mock("node:fs/promises", () => ({ rm: jest.fn().mockResolvedValue() }));

let processAnalysis;
beforeAll(async () => {
  const environment = process.env;
  try {
    process.env = { ...environment, AUDIO_ANALYSIS_CONCURRENCY: "1" };
    const { audioAnalysisQueue } = await import("./audioAnalysisQueue.js");
    const [concurrency, worker] = audioAnalysisQueue.process.mock.calls[0];
    expect(concurrency).toBe(1);
    processAnalysis = worker;
  } finally {
    process.env = environment;
  }
});

function analysisJob() {
  return {
    data: { trackUrl: { key: "uploads/7/test.wav" }, bpmRange: "50-100" },
    progress: jest.fn(),
    discard: jest.fn(),
    update: jest.fn(),
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  s3Service.getMetadata.mockResolvedValue({ exists: true, contentLength: 32 });
  createAnalysisWorkspace.mockResolvedValue("test-workspace");
});

test("returns a saved analysis even after staging expires", async () => {
  const job = analysisJob();
  job.data.analysisResult = { bpm: 80, key: "D minor" };

  await expect(processAnalysis(job)).resolves.toEqual(job.data.analysisResult);
  expect(job.progress).toHaveBeenCalledWith("completed");
  expect(s3Service.getMetadata).not.toHaveBeenCalled();
  expect(createAnalysisWorkspace).not.toHaveBeenCalled();
});

test("invalid audio stops retries and releases the workspace", async () => {
  const job = analysisJob();
  s3Service.downloadToTemp.mockResolvedValue({ filePath: "test-workspace/test.wav" });
  audioService.validateAudio.mockResolvedValue({ isValid: false, error: "Invalid audio" });

  await expect(processAnalysis(job)).rejects.toThrow("Invalid audio");
  expect(job.update).toHaveBeenCalledWith({ ...job.data, failure: { permanent: true } });
  expect(job.discard).toHaveBeenCalled();
  expect(rm).toHaveBeenCalledWith("test-workspace", { recursive: true, force: true });
});

test("a full workspace permits another attempt without downloading", async () => {
  const job = analysisJob();
  requireScratchSpace.mockRejectedValueOnce(Object.assign(new Error(), { code: "ENOSPC" }));

  await expect(processAnalysis(job)).rejects.toThrow("Analysis workspace is full");
  expect(s3Service.downloadToTemp).not.toHaveBeenCalled();
  expect(job.discard).not.toHaveBeenCalled();
  expect(rm).toHaveBeenCalledWith("test-workspace", { recursive: true, force: true });
});
