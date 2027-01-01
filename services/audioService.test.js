import { parseFile } from "music-metadata";
import { audioService } from "./audioService.js";
import { getUploadConstraints } from "../utils/uploadConstraints.js";

// The parser exposes only an ESM entry point. Jest runs this suite through CommonJS.
jest.mock("music-metadata", () => ({ parseFile: jest.fn() }), { virtual: true });
jest.mock("node:fs/promises", () => ({ stat: async () => ({ size: 100 }) }));

const format = { container: "WAVE", sampleRate: 22050, numberOfChannels: 1 };
const limit = getUploadConstraints().audio.maxDurationSeconds;

test("checks the exact duration before storing whole seconds and skips embedded artwork", async () => {
  parseFile.mockResolvedValueOnce({ format: { ...format, duration: limit + 0.1 } })
    .mockResolvedValueOnce({ format: { ...format, duration: limit } });

  await expect(audioService.validateAudio("test.wav")).resolves.toMatchObject({
    isValid: false, error: expect.stringMatching(/duration exceeds/),
  });
  await expect(audioService.validateAudio("test.wav")).resolves.toEqual({
    isValid: true, metadata: { format: "wav", duration: limit },
  });
  expect(parseFile).toHaveBeenCalledWith("test.wav", { skipCovers: true, duration: true });
});

test.each([undefined, NaN, 0, -1])("rejects a recording with unusable duration %s", async duration => {
  parseFile.mockResolvedValueOnce({ format: { ...format, duration } });
  await expect(audioService.validateAudio("test.wav")).resolves.toMatchObject({ isValid: false });
});

test("allows the worker to retry an interrupted file read", async () => {
  const error = Object.assign(new Error("read failed"), { syscall: "read" });
  parseFile.mockRejectedValueOnce(error);
  await expect(audioService.validateAudio("test.wav")).rejects.toBe(error);
});
