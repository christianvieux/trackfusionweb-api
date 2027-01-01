import express from "express";
import { belongsToUserUpload } from "../services/s3Service.js";
import { addMediaJob } from "../services/mediaCleanup.js";
import path from "path";
import { audioAnalysisQueue, audioQueue } from '../queue/audioQueue.js';
import { authenticateToken } from "../middlewares/authMiddleware.js";
import { analyzeAudioSchema } from "../utils/audioAnalysisRequest.js";
import { withActiveJobRetention } from "../queue/jobRetention.js";
import { buildUploadJobOptions } from "../queue/uploadJobPolicy.js";
import { getOwnedJobStatus, userOwnsJob } from "../queue/jobStatus.js";

const router = express.Router();
router.use(authenticateToken);

router.get("/status/:jobId", async (req, res) => {
  try {
    const status = await getOwnedJobStatus(audioQueue, req.params.jobId, req.user.id);
    if (!status) return res.status(404).send({ error: "Job not found" });
    const { job, state } = status;
    const progress = job.progress();

    if (state === "failed") {
      return res.status(400).send({ state, progress, error: job.failedReason || "Unknown error" });
    }
    if (state === "completed") {
      return res.send({ state, progress, result: job.returnvalue });
    }
    return res.send({ state, progress });
  } catch {
    return res.status(503).json({ error: "Failed to get status" });
  }
});
router.get("/result/:jobId", async (req, res) => {
  const job = await audioQueue.getJob(req.params.jobId);

  if (!userOwnsJob(job, req.user.id)) {
    return res.status(404).send({ error: "Job not found" });
  }

  if (job.returnvalue) {
    res.send(job.returnvalue);
  } else {
    res.status(404).send({ error: "Result not found" });
  }
});
router.get('/download/:jobId', async (req, res) => {
  const job = await audioQueue.getJob(req.params.jobId);

  if (!userOwnsJob(job, req.user.id)) {
    return res.status(404).send({ error: 'Job not found' });
  }

  if (job.returnvalue && job.returnvalue.file_path) {
    const filePath = job.returnvalue.file_path;
    res.download(filePath, path.basename(filePath), (err) => {
      if (!err) return;
      if (res.headersSent) return res.destroy(err);
      res.status(err.code === "ENOENT" ? 404 : 500).send({ error: "Failed to download file" });
    });
  } else {
    res.status(404).send({ error: 'File not found' });
  }
});

// Route to analyze audio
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
    // Add to analysis queue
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
    console.error("Error queueing analysis:", error);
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
      error: job.failedReason,
    };

    res.json(response);
  } catch (error) {
    res.status(500).json({ error: "Failed to get status" });
  }
});

export default router;
