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
  const express = (await import("express")).default;
  const session = (await import("express-session")).default;
  const cookieParser = (await import("cookie-parser")).default;
  const cors = (await import("cors")).default;
  const helmet = (await import("helmet")).default;
  const { createClient } = await import("redis");
  const { RedisStore } = await import("connect-redis");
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

  const { corsOptions } = await import("./middlewares/corsOptions.js");
  const { default: sessionConfig } = await import("./middlewares/sessionConfig.js");
  const { apiLimiter } = await import("./middlewares/limiterConfig.js");
  const { requestContext } = await import("./middlewares/requestContext.js");
  const { default: authRoutes } = await import("./routes/authRoutes.js");
  const { default: userRoutes } = await import("./routes/userRoutes.js");
  const { default: trackRoutes } = await import("./routes/trackRoutes.js");
  const { default: otpRoutes } = await import("./routes/otpRoutes.js");
  const { default: enumRoutes } = await import("./routes/enumRoutes.js");
  const { default: audioRoutes } = await import("./routes/audioRoutes.js");
  const { default: publicRoutes } = await import("./routes/publicRoutes.js");
  const { default: awsRoutes } = await import("./routes/awsRoutes.js");
  const { default: uploadRoutes } = await import("./routes/uploadRoutes.js");
  const { default: feedbackRoutes } = await import("./routes/feedbackRoutes.js");
  const { audioConversionQueue, conversionCleanupQueue } = await import("./queue/audioConversionQueue.js");
  const { audioAnalysisQueue } = await import("./queue/audioAnalysisQueue.js");
  const { trackUploadQueue, profilePictureUploadQueue } = await import("./queue/uploadQueue.js");
  const { startMediaCleanup } = await import("./queue/mediaCleanupQueue.js");
  const { errorHandler } = await import("./middlewares/errorHandler.js");

  const app = express();
  const requestBodyLimit = process.env.REQUEST_BODY_LIMIT || "1mb";

  const trustProxy = process.env.NODE_ENV === "production"
    ? 1
    : process.env.TRUST_LOOPBACK_PROXY === "true" && "loopback";
  app.set("trust proxy", trustProxy);
  app.use(
    helmet({
      // TLS terminates at Nginx, which owns the single production HSTS header.
      strictTransportSecurity: false,
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'"],
          imgSrc: ["'self'", "data:", "blob:"],
          connectSrc: ["'self'"],
        },
      },
    }),
  );
  app.use(cors(corsOptions));
  app.use((req, res, next) => {
    if (stopping) return res.set("Connection", "close").status(503).json({ status: "draining" });
    next();
  });
  app.use(requestContext);
  const checkReadiness = createReadinessCheck(async () => {
    if (!redisClient.isReady) return false;
    const checks = await Promise.allSettled([
      databasePool.query({ text: "SELECT 1", query_timeout: 1500 }),
      redisClient.withCommandOptions({ timeout: 1500 }).ping(),
    ]);
    return checks.every(({ status }) => status === "fulfilled");
  });
  app.get("/health", async (_req, res) => {
    if ((await checkReadiness()) && !stopping) return res.status(200).json({ status: "healthy" });
    res.status(503).json({ status: "unavailable" });
  });
  app.use(apiLimiter);
  app.use(cookieParser());
  app.use(session({
    ...sessionConfig,
    store: new RedisStore({
      client: redisClient,
      prefix: "trackfusionweb:session:",
    }),
  }));
  app.use(express.json({ limit: requestBodyLimit }));
  app.use(express.urlencoded({ limit: requestBodyLimit, extended: true }));

  app.use(apiBasePath + "/public", publicRoutes);
  app.use(apiBasePath + "/auth", authRoutes);
  app.use(apiBasePath + "/users", userRoutes);
  app.use(apiBasePath + "/tracks", trackRoutes);
  app.use(apiBasePath + "/otp", otpRoutes);
  app.use(apiBasePath + "/enums", enumRoutes);
  app.use(apiBasePath + "/audio", audioRoutes);
  app.use(apiBasePath + "/aws", awsRoutes);
  app.use(apiBasePath + "/upload", uploadRoutes);
  app.use(apiBasePath + "/feedback", feedbackRoutes);

  app.use(errorHandler);

  const queues = [
    audioConversionQueue,
    conversionCleanupQueue,
    audioAnalysisQueue,
    trackUploadQueue,
    profilePictureUploadQueue,
  ];
  const mediaCleanupQueue = startMediaCleanup([trackUploadQueue, profilePictureUploadQueue, audioAnalysisQueue]);
  const server = http.createServer(app);
  server.timeout = 120000;
  let checkServer;

  shutdown = async () => {
    try {
      await drainApplication({ server, checkServer, queues: [...queues, mediaCleanupQueue], redisClient, databasePool });
      console.log("Shutdown complete");
      process.exit(0);
    } catch {
      console.error("Application drain failed");
      process.exit(1);
    }
  };

  if (stopping) return shutdown();
  await Promise.all(queues.map((queue) => queue.isReady()));
  if (stopping) return;

  if (process.env.ENABLE_SHUTDOWN_CHECK === "true") {
    checkServer = await listenForShutdownChecks(port, queues, () => stopping);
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
