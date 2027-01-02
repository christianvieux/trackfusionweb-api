// Older jobs convert a URL and leave the result available for a delayed download.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { basename, dirname, join } from "node:path";
import { tmpdir } from "node:os";
import fs from "fs";
import { createQueue } from "./createQueue.js";
const pythonExecutable = process.env.PYTHON_EXECUTABLE || "python3";

export const audioConversionQueue = createQueue("audio conversion");
export const conversionCleanupQueue = createQueue("audio cleanup");

const ERROR_TYPES = {
  VIDEO_UNAVAILABLE: "VIDEO_UNAVAILABLE",
  NETWORK_ERROR: "NETWORK_ERROR",
  CONVERSION_ERROR: "CONVERSION_ERROR",
  UNKNOWN_ERROR: "UNKNOWN_ERROR",
};

const convertAudio = async (job, directory, useProxy = true) => {
  await job.progress(0);
  const { url, format } = job.data;
  const env = { ...process.env };

  if (!useProxy) delete env.YT_DLP_PROXY_URL;

  // Keep FFmpeg in the same process group as the converter. The API can
  // finish its normal drain while the converter is still using the group.
  const args = ["python/scripts/url_to_audio.py", url, format, directory];
  const converter = spawn(pythonExecutable, args, {
    env,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const timeout = setTimeout(() => {
    if (!converter.pid) return;
    try {
      process.kill(-converter.pid, "SIGKILL");
    } catch (error) {
      if (error.code !== "ESRCH") console.error("Unable to stop audio converter");
    }
  }, 10 * 60_000).unref();

  // Only the tail is needed for the final RESULT_FILE line and error messages.
  let output = "";
  let errors = "";
  let lastProgress = 0;
  converter.stdout.on("data", (data) => {
    output = (output + data).slice(-16_384);
    const match = data.toString().match(/(\d+\.?\d*)%/);
    if (!match) return;
    const progress = Math.min(Number(match[1]), 99);
    if (progress <= lastProgress) return;
    lastProgress = progress;
    job.progress(progress).catch(() => {});
  });
  converter.stderr.on("data", (data) => {
    errors = (errors + data).slice(-16_384);
  });
  try {
    const [code] = await once(converter, "close");
    clearTimeout(timeout);
    if (code !== 0) {
      const error = conversionError(errors);
      if (useProxy && error.type === ERROR_TYPES.NETWORK_ERROR) {
        // Retry once without the proxy in the same job directory.
        return await convertAudio(job, directory, false);
      }
      throw error;
    }
    const match = output.match(/^RESULT_FILE:(.+)$/m);
    if (!match) throw new Error("Result file not found");

    const resultFile = match[1].trim();
    const fileContent = await fs.promises.readFile(resultFile);
    const result = JSON.parse(fileContent);
    await fs.promises.unlink(resultFile);
    await conversionCleanupQueue.add({ directory }, { delay: 15 * 60_000 });
    await job.progress(100);
    return { success: true, file_content: fileContent, ...result };
  } finally {
    clearTimeout(timeout);
  }
};

const createError = (type, message) => Object.assign(new Error(message), { type });

function conversionError(errorOutput) {
  if (errorOutput.includes("Video unavailable")) {
    return createError(
      ERROR_TYPES.VIDEO_UNAVAILABLE,
      "The requested video is unavailable"
    );
  }
  if (
    errorOutput.includes("Unable to download") ||
    errorOutput.includes("Network Error")
  ) {
    return createError(
      ERROR_TYPES.NETWORK_ERROR,
      "Failed to download due to network issues"
    );
  }
  if (errorOutput.includes("ERROR:")) {
    return createError(ERROR_TYPES.CONVERSION_ERROR, "Failed to convert audio");
  }
  return createError(ERROR_TYPES.UNKNOWN_ERROR, "An unexpected error occurred");
}

audioConversionQueue.process(async (job) => {
  const directory = await fs.promises.mkdtemp(join(tmpdir(), "trackfusion-convert-"));
  try {
    return await convertAudio(job, directory);
  } catch (error) {
    await fs.promises.rm(directory, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
});

conversionCleanupQueue.process(async (job) => {
  const { directory, filePath } = job.data;
  try {
    if (directory) {
      if (dirname(directory) !== tmpdir() || !basename(directory).startsWith("trackfusion-convert-")) {
        throw new Error("Invalid conversion scratch directory");
      }
      await fs.promises.rm(directory, { recursive: true, force: true });
    } else if (filePath) {
      // Jobs queued with older versions carry a single file path.
      await fs.promises.rm(filePath, { force: true });
    }
  } catch {
    console.error("Unable to clean up legacy conversion files");
  }
});
