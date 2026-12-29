// Bull workers for legacy conversion, file cleanup and audio analysis.

import { spawn } from "node:child_process";
import { once } from "node:events";
import { basename, dirname, join } from "node:path";
import { tmpdir } from "node:os";
import fs from "fs";
import { createQueue } from "./createQueue.js";
import dotenv from "dotenv";
import { s3Service } from "../services/s3Service.js";
import { analysisScratchLockFd, createAnalysisWorkspace, requireScratchSpace } from "../utils/analysisScratch.js";
import { audioService } from "../services/audioService.js";
import { getUploadConstraints } from "../utils/uploadConstraints.js";
import { isFinalJobAttempt } from "./uploadJobPolicy.js";

dotenv.config();

const pythonExecutable = process.env.PYTHON_EXECUTABLE || "python3";

export const audioQueue = createQueue("audio conversion");
export const cleanupQueue = createQueue("audio cleanup");
export const audioAnalysisQueue = createQueue("audio-analysis");

const ERROR_TYPES = {
  VIDEO_UNAVAILABLE: "VIDEO_UNAVAILABLE",
  NETWORK_ERROR: "NETWORK_ERROR",
  CONVERSION_ERROR: "CONVERSION_ERROR",
  UNKNOWN_ERROR: "UNKNOWN_ERROR",
};

const processAudioJob = async (job, directory, useProxy = true) => {
  await job.progress(0);
  const { url, format } = job.data;
  const env = { ...process.env };

  if (!useProxy) delete env.YT_DLP_PROXY_URL;

  // Keep FFmpeg in the same process group as the converter. The API can
  // finish its normal drain while the converter is still using the group.
  const converter = spawn(pythonExecutable, ["python/scripts/url_to_audio.py", url, format, directory], {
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
      const error = parseError(errors);
      if (useProxy && error.type === ERROR_TYPES.NETWORK_ERROR) {
        return await processAudioJob(job, directory, false);
      }
      throw error;
    }
    const match = output.match(/^RESULT_FILE:(.+)$/m);
    if (!match) throw new Error("Result file not found");

    const resultFile = match[1].trim();
    const fileContent = await fs.promises.readFile(resultFile);
    const result = JSON.parse(fileContent);
    await fs.promises.unlink(resultFile);
    await cleanupQueue.add({ directory }, { delay: 15 * 60_000 });
    await job.progress(100);
    return { success: true, file_content: fileContent, ...result };
  } finally {
    clearTimeout(timeout);
  }
};

const createError = (type, message) => Object.assign(new Error(message), { type });

// Error parsing utility
function parseError(errorOutput) {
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

audioQueue.process(async (job) => {
  const directory = await fs.promises.mkdtemp(join(tmpdir(), "trackfusion-convert-"));
  try {
    return await processAudioJob(job, directory);
  } catch (error) {
    await fs.promises.rm(directory, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
});

cleanupQueue.process(async (job) => {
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

async function runAnalyzer(stage, args) {
  const unix = process.platform !== "win32";
  const lockFd = analysisScratchLockFd();
  const stdio = ["ignore", "pipe", "ignore"];
  if (lockFd !== undefined) stdio.push(lockFd);
  const child = spawn(pythonExecutable, args, { stdio, detached: unix });

  function stopAnalyzer() {
    if (!child.pid) return;
    try {
      process.kill(unix ? -child.pid : child.pid, "SIGKILL");
    } catch (error) {
      if (error.code !== "ESRCH") console.error("Unable to stop analyzer process group");
    }
  }

  let output = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => {
    output += chunk;
    if (output.length > 4096) stopAnalyzer();
  });
  const timeout = setTimeout(stopAnalyzer, 180_000).unref();
  try {
    const [code, signal] = await once(child, "close");
    if (code !== 0) {
      console.error(`Audio ${stage} analyzer exited`, { code, signal });
      throw new Error("Analyzer exited before producing a result");
    }
    return JSON.parse(output);
  } catch {
    throw new Error(`Audio ${stage} analysis failed`);
  } finally {
    clearTimeout(timeout);
  }
}

async function processAnalysis(job) {
  const { trackUrl, bpmRange } = job.data;
  let workspace;
  let completed = Boolean(job.data.analysisResult);
  try {
    if (completed) {
      await job.progress("completed");
      return job.data.analysisResult;
    }

    const maxBytes = getUploadConstraints().audio.maxBytes;
    const metadata = await s3Service.getMetadata(trackUrl.key);
    if (!metadata.exists || !metadata.contentLength ||
        metadata.contentLength > maxBytes) {
      job.discard();
      completed = true;
      throw new Error("Audio upload is missing, empty or exceeds the size limit");
    }
    // Download file from S3
    await job.progress("downloading");
    workspace = await createAnalysisWorkspace();
    await requireScratchSpace(workspace, metadata.contentLength);
    const { filePath } = await s3Service.downloadToTemp(trackUrl.key, { directory: workspace, maxBytes });

    // Check if audio is valid
    await job.progress("Validating audio...");
    const validation = await audioService.validateAudio(filePath);
    if (!validation.isValid) {
      job.discard();
      completed = true;
      throw new Error(validation.error);
    }

    // Run BPM analysis
    await job.progress("analyzing_bpm");
    const [minBpm, maxBpm] = bpmRange.split("-").map(Number);
    const bpm = await runAnalyzer("BPM", [
      "python/scripts/bpm_analyzer.py", filePath, String(minBpm), String(maxBpm),
    ]);

    // Run key analysis
    await job.progress("analyzing_key");
    const key = await runAnalyzer("key", ["python/scripts/key_analyzer.py", filePath]);

    const analysisResult = {
      bpm: bpm.bpm,
      key: key.key,
    };
    // A stalled attempt can finish from this checkpoint after staging is gone.
    await job.update({ ...job.data, analysisResult });
    completed = true;
    await job.progress("completed");
    return analysisResult;
  } catch (error) {
    if (error.code === "ENOSPC" || error.cause?.code === "ENOSPC") {
      throw new Error("Analysis workspace is full. Try again later.");
    }
    throw error;
  } finally {
    if (workspace) {
      await fs.promises.rm(workspace, { recursive: true, force: true }).catch((error) => {
        console.error("Unable to remove analysis workspace", { code: error.code });
      });
    }
    if (completed || isFinalJobAttempt(job)) {
      await s3Service.deleteFile(trackUrl.key).catch(() => {});
    }
  }
}

const analysisConcurrency = Number(process.env.AUDIO_ANALYSIS_CONCURRENCY ?? 1);
if (analysisConcurrency > 0) audioAnalysisQueue.process(analysisConcurrency, processAnalysis);
