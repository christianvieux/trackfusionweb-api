import { spawn } from "node:child_process";
import { once } from "node:events";
import { rm } from "node:fs/promises";
import { createQueue } from "./createQueue.js";
import { audioService } from "../services/audioService.js";
import { s3Service } from "../services/s3Service.js";
import {
  analysisScratchLockFd,
  createAnalysisWorkspace,
  requireScratchSpace,
} from "../utils/analysisScratch.js";
import { getUploadConstraints } from "../utils/uploadConstraints.js";

const pythonExecutable = process.env.PYTHON_EXECUTABLE || "python3";
export const audioAnalysisQueue = createQueue("audio-analysis");

async function runAnalyzer(stage, args) {
  const unix = process.platform !== "win32";
  const lockFd = analysisScratchLockFd();
  const stdio = ["ignore", "pipe", "ignore"];
  // Inherit the scratch lock so a restarted API cannot reclaim files
  // while this analyzer still has them open.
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

async function rejectInvalidUpload(job, message) {
  await job.update({ ...job.data, failure: { permanent: true } });
  job.discard();
  throw new Error(message);
}

async function analyzeFile(job, filePath, bpmRange) {
  // Run one Python process at a time to bound peak memory per job.
  await job.progress("analyzing_bpm");
  const [minBpm, maxBpm] = bpmRange.split("-").map(Number);
  const { bpm } = await runAnalyzer("BPM", [
    "python/scripts/bpm_analyzer.py", filePath, String(minBpm), String(maxBpm),
  ]);

  await job.progress("analyzing_key");
  const { key } = await runAnalyzer("key", ["python/scripts/key_analyzer.py", filePath]);
  return { bpm, key };
}

async function processAnalysis(job) {
  const { trackUrl, bpmRange } = job.data;
  let workspace;
  try {
    if (job.data.analysisResult) {
      await job.progress("completed");
      return job.data.analysisResult;
    }

    const maxBytes = getUploadConstraints().audio.maxBytes;
    const metadata = await s3Service.getMetadata(trackUrl.key);
    if (!metadata.exists || !metadata.contentLength || metadata.contentLength > maxBytes) {
      await rejectInvalidUpload(job, "Audio upload is missing, empty or exceeds the size limit");
    }

    await job.progress("downloading");
    workspace = await createAnalysisWorkspace();
    await requireScratchSpace(workspace, metadata.contentLength);
    const { filePath } = await s3Service.downloadToTemp(trackUrl.key, {
      directory: workspace,
      maxBytes,
    });

    await job.progress("Validating audio...");
    const validation = await audioService.validateAudio(filePath);
    if (!validation.isValid) {
      await rejectInvalidUpload(job, validation.error);
    }

    const analysisResult = await analyzeFile(job, filePath, bpmRange);
    // A stalled attempt can finish from this checkpoint even if staged media later expires.
    await job.update({ ...job.data, analysisResult });
    await job.progress("completed");
    return analysisResult;
  } catch (error) {
    if (error.code === "ENOSPC" || error.cause?.code === "ENOSPC") {
      throw new Error("Analysis workspace is full. Try again later.");
    }
    throw error;
  } finally {
    if (workspace) {
      await rm(workspace, { recursive: true, force: true }).catch((error) => {
        console.error("Unable to remove analysis workspace", { code: error.code });
      });
    }
  }
}

const analysisConcurrency = Number(process.env.AUDIO_ANALYSIS_CONCURRENCY ?? 1);
if (analysisConcurrency > 0) {
  audioAnalysisQueue.process(analysisConcurrency, processAnalysis);
}
