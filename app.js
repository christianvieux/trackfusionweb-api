import express from "express";
import session from "express-session";
import cookieParser from "cookie-parser";
import cors from "cors";
import helmet from "helmet";
import { RedisStore } from "connect-redis";

import { corsOptions } from "./middlewares/corsOptions.js";
import sessionConfig from "./middlewares/sessionConfig.js";
import { apiLimiter } from "./middlewares/limiterConfig.js";
import { requestContext } from "./middlewares/requestContext.js";
import authRoutes from "./routes/authRoutes.js";
import userRoutes from "./routes/userRoutes.js";
import trackRoutes from "./routes/trackRoutes.js";
import otpRoutes from "./routes/otpRoutes.js";
import enumRoutes from "./routes/enumRoutes.js";
import audioRoutes from "./routes/audioRoutes.js";
import publicRoutes from "./routes/publicRoutes.js";
import awsRoutes from "./routes/awsRoutes.js";
import uploadRoutes from "./routes/uploadRoutes.js";
import feedbackRoutes from "./routes/feedbackRoutes.js";
import { errorHandler } from "./middlewares/errorHandler.js";

export function createApp({ apiBasePath, redisClient, checkReadiness, isStopping }) {
  const app = express();
  const requestBodyLimit = process.env.REQUEST_BODY_LIMIT || "1mb";

  let trustProxy = false;
  if (process.env.NODE_ENV === "production") {
    trustProxy = 1;
  } else if (process.env.TRUST_LOOPBACK_PROXY === "true") {
    trustProxy = "loopback";
  }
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
    if (isStopping()) {
      return res.set("Connection", "close").status(503).json({ status: "draining" });
    }
    next();
  });
  app.use(requestContext);

  // The supervisor probes this unprefixed route without a session.
  app.get("/health", async (_req, res) => {
    if ((await checkReadiness()) && !isStopping()) {
      return res.status(200).json({ status: "healthy" });
    }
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
  return app;
}
