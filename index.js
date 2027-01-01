import dotenv from "dotenv";
import { validateEnvironment } from "./utils/loadEnv.js";

import { verifyManagedSchema } from "./utils/databaseSchema.js";
import { prepareAnalysisScratch } from "./utils/analysisScratch.js";
import { loadSecretFiles } from "./utils/secretFiles.js";
import { createReadinessCheck, drainApplication, listenForShutdownChecks } from "./utils/lifecycle.js";

dotenv.config();

let stopping = false;
let shutdown;
function terminate(signal) {
  if (stopping) return;
  stopping = true;
  console.log(`${signal} received, draining requests and workers`);
  // Leave time for the supervisor to reap any remaining child processes.
  setTimeout(() => {
    console.error("Application drain deadline expired");
    process.exit(1);
  }, 29_000).unref();
  shutdown?.();
}

process.on("SIGINT", terminate);
process.on("SIGTERM", terminate);

async function startServer() {
  loadSecretFiles(["DATABASE_URL", "REDIS_URL", "SESSION_SECRET", "JWT_SECRET", "RESEND_API_KEY"]);
  const { port, apiBasePath } = validateEnvironment();
  if (process.env.AUDIO_ANALYSIS_CONCURRENCY !== "0") {
    await prepareAnalysisScratch(process.env.AUDIO_ANALYSIS_SCRATCH_DIR);
  }

  const http = (await import("http")).default;
  const { createClient } = await import("redis");
  const { default: databasePool } = await import("./services/dbService.js");

  await databasePool.query("SELECT 1");
  if (process.env.REQUIRE_MANAGED_SCHEMA === "true") await verifyManagedSchema(databasePool);
  console.log("PostgreSQL connection verified");

  const redisClient = createClient({ url: process.env.REDIS_URL });
  redisClient.on("error", (error) => {
    console.error("Redis client error:", error.message);
  });
  await redisClient.connect();
  await redisClient.ping();
  console.log("Redis connection verified");

  // Route imports capture cookie settings and register Bull workers. Load
  // them only after reading mounted secrets and checking both connections.
  const { createApp } = await import("./app.js");
  const { audioConversionQueue, conversionCleanupQueue } = await import("./queue/audioConversionQueue.js");
  const { audioAnalysisQueue } = await import("./queue/audioAnalysisQueue.js");
  const { trackUploadQueue, profilePictureUploadQueue } = await import("./queue/uploadQueue.js");
  const { startMediaCleanup } = await import("./queue/mediaCleanupQueue.js");

  const checkReadiness = createReadinessCheck(async () => {
    if (!redisClient.isReady) return false;
    const checks = await Promise.allSettled([
      databasePool.query({ text: "SELECT 1", query_timeout: 1500 }),
      redisClient.withCommandOptions({ timeout: 1500 }).ping(),
    ]);
    return checks.every(({ status }) => status === "fulfilled");
  });
  const app = createApp({ apiBasePath, redisClient, checkReadiness, isStopping: () => stopping });

  const requestQueues = [
    audioConversionQueue,
    conversionCleanupQueue,
    audioAnalysisQueue,
    trackUploadQueue,
    profilePictureUploadQueue,
  ];
  // Delayed media deletions can wait for the next start. Drain this worker
  // on exit but keep its backlog out of the idle check.
  const mediaCleanupQueue = startMediaCleanup([
    trackUploadQueue,
    profilePictureUploadQueue,
    audioAnalysisQueue,
  ]);
  const server = http.createServer(app);
  server.timeout = 120000;
  let checkServer;

  shutdown = async () => {
    try {
      await drainApplication({
        server,
        checkServer,
        queues: [...requestQueues, mediaCleanupQueue],
        redisClient,
        databasePool,
      });
      console.log("Shutdown complete");
      process.exit(0);
    } catch {
      console.error("Application drain failed");
      process.exit(1);
    }
  };

  if (stopping) return shutdown();
  await Promise.all(requestQueues.map((queue) => queue.isReady()));
  if (stopping) return;

  if (process.env.ENABLE_SHUTDOWN_CHECK === "true") {
    checkServer = await listenForShutdownChecks(port, requestQueues, () => stopping);
    if (stopping) return;
  }
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, process.env.HOST, resolve);
  });

  console.log(`TrackFusionWeb API listening on http://${process.env.HOST}:${port}`);
  console.log(`Environment: ${process.env.NODE_ENV}`);
}

startServer().catch((error) => {
  console.error("Unable to start TrackFusionWeb API:", error.message);
  process.exit(1);
});
