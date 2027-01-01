import express from "express";
import { belongsToUserUpload } from "../services/s3Service.js";
import { addMediaJob } from "../services/mediaCleanup.js";
import path from "path";
import { audioConversionQueue } from "../queue/audioConversionQueue.js";
import { audioAnalysisQueue } from "../queue/audioAnalysisQueue.js";
import { authenticateToken } from "../middlewares/authMiddleware.js";
import { analyzeAudioSchema } from "../utils/audioAnalysisRequest.js";
import { withActiveJobRetention } from "../queue/jobRetention.js";
import { buildUploadJobOptions } from "../queue/uploadJobPolicy.js";
import { getOwnedJobStatus, userOwnsJob } from "../queue/jobStatus.js";

const router = express.Router();
router.use(authenticateToken);

router.get("/status/:jobId", async (req, res) => {
  try {
    const status = await getOwnedJobStatus(audioConversionQueue, req.params.jobId, req.user.id);
    if (!status) return res.status(404).send({ error: "Job not found" });
    const { job, state } = status;
    const progress = job.progress();

    if (state === "failed") {
      return res.status(400).send({ state, progress, error: "Audio conversion failed" });
    }
    if (state === "completed") {
      return res.send({ state, progress, result: job.returnvalue });
    }
    return res.send({ state, progress });
  } catch {
    return res.status(503).json({ error: "Failed to get status" });
  }
});

async function loadConversion(req, res, next) {
  try {
    const job = await audioConversionQueue.getJob(req.params.jobId);
    if (!userOwnsJob(job, req.user.id)) {
      return res.status(404).send({ error: "Job not found" });
    }
    res.locals.conversion = job.returnvalue;
    next();
  } catch {
    res.status(503).send({ error: "Audio result is temporarily unavailable" });
  }
}

router.get("/result/:jobId", loadConversion, (_req, res) => {
  if (!res.locals.conversion) return res.status(404).send({ error: "Result not found" });
  res.send(res.locals.conversion);
});

router.get("/download/:jobId", loadConversion, (_req, res) => {
  const filePath = res.locals.conversion?.file_path;
  if (!filePath) return res.status(404).send({ error: "File not found" });

  res.download(filePath, path.basename(filePath), (err) => {
    if (!err) return;
    if (res.headersSent) return res.destroy(err);
    res.status(err.code === "ENOENT" ? 404 : 500).send({ error: "Failed to download file" });
  });
});

router.post("/analyze", async (req, res) => {
  try {
    const { error, value } = analyzeAudioSchema.validate(req.body);
    if (error) {
      return res.status(400).json({ error: error.details[0].message });
    }

    const { trackUrl, bpmRange } = value;
    if (!belongsToUserUpload(trackUrl.key, req.user.id)) {
      return res.status(403).json({ error: "Upload key does not belong to this user" });
    }

    const { jobId } = buildUploadJobOptions("analysis", req.user.id, `${trackUrl.key}\0${bpmRange}`);
    const job = await addMediaJob(audioAnalysisQueue, req.user.id,
      {
        userId: req.user.id,
        trackUrl,
        bpmRange,
      },
      withActiveJobRetention({ jobId, attempts: 2, backoff: 1000 }),
    );

    res.status(202).json({ 
      jobId: job.id,
      message: 'Analysis started' 
    });
  } catch (error) {
    console.error("Error queueing analysis", { code: error.code });
    res.status(500).json({ error: "Failed to start analysis" });
  }
});

router.get("/analysis-status/:jobId", async (req, res) => {
  try {
    const status = await getOwnedJobStatus(audioAnalysisQueue, req.params.jobId, req.user.id);
    if (!status) return res.status(404).json({ error: "Analysis job not found" });
    const { job, state } = status;

    const response = {
      id: job.id,
      state,
      progress: job._progress,
      result: job.returnvalue,
      // Bull retains failedReason after a successful retry.
      error: state === "failed" ? "Audio analysis failed. Please try again." : undefined,
    };

    res.json(response);
  } catch (error) {
    res.status(500).json({ error: "Failed to get status" });
  }
});

export default router;
