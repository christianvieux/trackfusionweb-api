import {
  browserOriginSettingName,
  parseBrowserOriginList,
} from "./browserOrigins.js";
import { storageKeyPrefix } from "./storageNamespace.js";
import { resolveCookieNames } from "./cookieNames.js";

const REQUIRED_ENVIRONMENT_VARIABLES = [
  "NODE_ENV",
  "HOST",
  "PORT",
  "REQUEST_BODY_LIMIT",
  "FRONTEND_URL",
  "SESSION_SECRET",
  "JWT_SECRET",
  "DATABASE_URL",
  "REDIS_URL",
  "PYTHON_EXECUTABLE",
  "STORAGE_PROVIDER",
  "AUDIO_MAX_LENGTH",
  "AUDIO_MAX_FILE_SIZE",
  "IMAGE_MAX_FILE_SIZE",
  "ALLOWED_AUDIO_TYPES",
  "ALLOWED_IMAGE_TYPES",
  "COOKIE_SECURE",
  "COOKIE_SAME_SITE",
  "EMAIL_PROVIDER",
  "EMAIL_DELIVERY_ENABLED",
  "EMAIL_VALIDATE_MX",
  "EXPOSE_OTP_IN_DEVELOPMENT",
  "EXPOSE_RESET_TOKEN_IN_DEVELOPMENT",
];

const BOOLEAN_ENVIRONMENT_VARIABLES = [
  "COOKIE_SECURE",
  "EMAIL_DELIVERY_ENABLED",
  "EMAIL_VALIDATE_MX",
  "EXPOSE_OTP_IN_DEVELOPMENT",
  "EXPOSE_RESET_TOKEN_IN_DEVELOPMENT",
];

function validateUrl(name, allowedProtocols) {
  let value;
  try {
    value = new URL(process.env[name]);
  } catch {
    throw new Error(`${name} must be a valid URL`);
  }

  if (!allowedProtocols.includes(value.protocol)) {
    throw new Error(`${name} must use ${allowedProtocols.join(" or ")}`);
  }

  return value;
}

export function validateEnvironment() {
  const missing = REQUIRED_ENVIRONMENT_VARIABLES.filter(
    (name) => !process.env[name]?.trim(),
  );

  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variables: ${missing.join(", ")}`,
    );
  }

  if (
    !process.env.ALLOWED_BROWSER_ORIGINS?.trim() &&
    !process.env.CORS_ALLOWED_ORIGINS?.trim()
  ) {
    throw new Error(
      "Missing required environment variable: ALLOWED_BROWSER_ORIGINS (or legacy CORS_ALLOWED_ORIGINS)",
    );
  }

  if (!["development", "test", "production"].includes(process.env.NODE_ENV)) {
    throw new Error("NODE_ENV must be development, test, or production");
  }

  if (!/^\d+$/.test(process.env.PORT)) {
    throw new Error("PORT must be an integer between 1 and 65535");
  }

  if (!["127.0.0.1", "0.0.0.0", "localhost", "::"].includes(process.env.HOST)) {
    throw new Error("HOST must be 127.0.0.1, 0.0.0.0, localhost, or ::");
  }

  const port = Number.parseInt(process.env.PORT, 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT must be an integer between 1 and 65535");
  }

  for (const name of BOOLEAN_ENVIRONMENT_VARIABLES) {
    if (!["true", "false"].includes(process.env[name])) {
      throw new Error(`${name} must be true or false`);
    }
  }

  if (!["lax", "strict", "none"].includes(process.env.COOKIE_SAME_SITE.toLowerCase())) {
    throw new Error("COOKIE_SAME_SITE must be lax, strict, or none");
  }

  resolveCookieNames();
  storageKeyPrefix(process.env);
  if (process.env.REQUIRE_MANAGED_SCHEMA !== undefined
    && !["true", "false"].includes(process.env.REQUIRE_MANAGED_SCHEMA)) {
    throw new Error("REQUIRE_MANAGED_SCHEMA must be true or false");
  }
  const apiBasePath = process.env.API_BASE_PATH || "";
  if (apiBasePath && !/^(?:\/[A-Za-z0-9_-]+)+$/.test(apiBasePath)) {
    throw new Error("API_BASE_PATH must be an absolute path without a trailing slash");
  }
  if (process.env.TRUST_LOOPBACK_PROXY && !["true", "false"].includes(process.env.TRUST_LOOPBACK_PROXY)) {
    throw new Error("TRUST_LOOPBACK_PROXY must be true or false");
  }

  if (!/^\d+(b|kb|mb|gb)$/i.test(process.env.REQUEST_BODY_LIMIT)) {
    throw new Error("REQUEST_BODY_LIMIT must be a size such as 1mb");
  }

  for (const name of ["AUDIO_MAX_LENGTH", "AUDIO_MAX_FILE_SIZE", "IMAGE_MAX_FILE_SIZE"]) {
    if (!/^\d+$/.test(process.env[name]) || Number(process.env[name]) <= 0) {
      throw new Error(`${name} must be a positive integer`);
    }
  }

  if (process.env.API_BASE_PATH && !/^\/[a-z0-9-]+$/.test(process.env.API_BASE_PATH)) {
    throw new Error("API_BASE_PATH must be a single lowercase URL path segment");
  }

  const emailTimeout = process.env.EMAIL_DELIVERY_TIMEOUT_MS;
  if (emailTimeout && (!/^\d+$/.test(emailTimeout) || Number(emailTimeout) < 500 || Number(emailTimeout) > 10000)) {
    throw new Error("EMAIL_DELIVERY_TIMEOUT_MS must be between 500 and 10000");
  }

  const analysisConcurrency = process.env.AUDIO_ANALYSIS_CONCURRENCY;
  if (analysisConcurrency !== undefined && !/^[0-4]$/.test(analysisConcurrency)) {
    throw new Error("AUDIO_ANALYSIS_CONCURRENCY must be an integer from 0 to 4");
  }

  const analysisRate = process.env.AUDIO_ANALYSIS_SAMPLE_RATE;
  if (analysisRate && (!/^\d+$/.test(analysisRate) || Number(analysisRate) < 11025 || Number(analysisRate) > 48000)) {
    throw new Error("AUDIO_ANALYSIS_SAMPLE_RATE must be between 11025 and 48000");
  }

  const frontendUrl = validateUrl("FRONTEND_URL", ["http:", "https:"]);
  const databaseUrl = validateUrl("DATABASE_URL", ["postgres:", "postgresql:"]);
  validateUrl("REDIS_URL", ["redis:", "rediss:"]);

  if (!["aws-s3", "s3-compatible"].includes(process.env.STORAGE_PROVIDER)) {
    throw new Error("STORAGE_PROVIDER must be aws-s3 or s3-compatible");
  }

  const storageRegion = process.env.STORAGE_REGION || process.env.AWS_REGION;
  const storageBucket = process.env.STORAGE_BUCKET || process.env.AWS_S3_BUCKET;
  if (!storageRegion?.trim() || !storageBucket?.trim()) {
    throw new Error(
      "Storage requires STORAGE_REGION and STORAGE_BUCKET (or the AWS_REGION and AWS_S3_BUCKET compatibility names)",
    );
  }

  if (process.env.STORAGE_PROVIDER === "s3-compatible") {
    for (const name of [
      "STORAGE_ENDPOINT",
      "STORAGE_PUBLIC_ENDPOINT",
      "STORAGE_ACCESS_KEY_ID",
      "STORAGE_SECRET_ACCESS_KEY",
    ]) {
      if (!process.env[name]?.trim()) {
        throw new Error(`${name} is required for s3-compatible storage`);
      }
    }
    validateUrl("STORAGE_ENDPOINT", ["http:", "https:"]);
    validateUrl("STORAGE_PUBLIC_ENDPOINT", ["http:", "https:"]);
  }

  for (const name of [
    "ALLOWED_BROWSER_ORIGINS",
    "CORS_ALLOWED_ORIGINS",
    "DEV_URLS",
    "STORAGE_CORS_ALLOWED_ORIGINS",
  ]) {
    if (process.env[name]?.trim()) {
      parseBrowserOriginList(name, process.env[name]);
    }
  }
  const browserOriginsName = browserOriginSettingName(process.env);
  const browserOrigins = parseBrowserOriginList(
    browserOriginsName,
    process.env[browserOriginsName],
  );

  const emailDeliveryEnabled = process.env.EMAIL_DELIVERY_ENABLED === "true";
  if (!["resend", "smtp", "disabled"].includes(process.env.EMAIL_PROVIDER)) {
    throw new Error("EMAIL_PROVIDER must be resend, smtp, or disabled");
  }
  if (emailDeliveryEnabled) {
    if (process.env.EMAIL_PROVIDER === "disabled") {
      throw new Error("EMAIL_PROVIDER cannot be disabled when email delivery is enabled");
    }
    if (
      process.env.EMAIL_PROVIDER === "resend" &&
      !process.env.RESEND_API_KEY?.trim()
    ) {
      throw new Error(
        "RESEND_API_KEY is required when email delivery is enabled",
      );
    }
    if (process.env.EMAIL_PROVIDER === "smtp") {
      if (!process.env.SMTP_HOST?.trim()) {
        throw new Error("SMTP_HOST is required for SMTP email delivery");
      }
      if (!/^\d+$/.test(process.env.SMTP_PORT || "")) {
        throw new Error("SMTP_PORT must be an integer between 1 and 65535");
      }
      const smtpPort = Number(process.env.SMTP_PORT);
      if (smtpPort < 1 || smtpPort > 65535) {
        throw new Error("SMTP_PORT must be an integer between 1 and 65535");
      }
      if (!['true', 'false'].includes(process.env.SMTP_SECURE || "")) {
        throw new Error("SMTP_SECURE must be true or false");
      }
    }
  }

  if (
    process.env.NODE_ENV === "development" &&
    !emailDeliveryEnabled &&
    (process.env.EXPOSE_OTP_IN_DEVELOPMENT !== "true" ||
      process.env.EXPOSE_RESET_TOKEN_IN_DEVELOPMENT !== "true")
  ) {
    throw new Error(
      "Development without email delivery requires both development token exposure flags",
    );
  }

  if (process.env.NODE_ENV === "production") {
    if (
      databaseUrl.username !== "trackfusionweb" ||
      !databaseUrl.password ||
      (databaseUrl.port && databaseUrl.port !== "5432") ||
      databaseUrl.pathname !== "/trackfusionweb_db" ||
      ["host", "user", "password", "port", "dbname", "database"].some((name) => databaseUrl.searchParams.has(name))
    ) {
      throw new Error(
        "DATABASE_URL must identify the trackfusionweb production database",
      );
    }
    if (!["127.0.0.1", "localhost"].includes(databaseUrl.hostname)) {
      const allowedOptions = ["sslmode", "sslrootcert"];
      const options = [...databaseUrl.searchParams.keys()];
      if (
        databaseUrl.hostname !== process.env.PRIVATE_DATABASE_HOST ||
        databaseUrl.searchParams.get("sslmode") !== "verify-full" ||
        options.some((name) => !allowedOptions.includes(name)) ||
        new Set(options).size !== options.length ||
        process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0"
      ) {
        throw new Error(
          "A remote production DATABASE_URL requires the exact PRIVATE_DATABASE_HOST and sslmode=verify-full",
        );
      }
    }
    if (process.env.STORAGE_PROVIDER !== "aws-s3") {
      throw new Error("STORAGE_PROVIDER must be aws-s3 in production");
    }
    if (!emailDeliveryEnabled) {
      throw new Error("EMAIL_DELIVERY_ENABLED must be true in production");
    }
    if (process.env.EMAIL_PROVIDER !== "resend") {
      throw new Error("EMAIL_PROVIDER must be resend in production");
    }
    if (process.env.COOKIE_SECURE !== "true") {
      throw new Error("COOKIE_SECURE must be true in production");
    }
    if (frontendUrl.protocol !== "https:") {
      throw new Error("FRONTEND_URL must use https: in production");
    }
    if (
      frontendUrl.username ||
      frontendUrl.password ||
      frontendUrl.pathname !== "/" ||
      frontendUrl.search ||
      frontendUrl.hash
    ) {
      throw new Error(
        "FRONTEND_URL must be an exact HTTPS origin without credentials or a path in production",
      );
    }
    if (browserOrigins.some((origin) => origin.protocol !== "https:")) {
      throw new Error(`${browserOriginsName} must use https: in production`);
    }
    if (
      !browserOrigins.some((origin) => origin.origin === frontendUrl.origin)
    ) {
      throw new Error(
        `${browserOriginsName} must include FRONTEND_URL in production`,
      );
    }
    if (process.env.COOKIE_DOMAIN?.trim()) {
      throw new Error("COOKIE_DOMAIN must be unset in production");
    }

    for (const name of ["SESSION_SECRET", "JWT_SECRET"]) {
      if (process.env[name].length < 32) {
        throw new Error(`${name} must be at least 32 characters in production`);
      }
    }

    for (const name of [
      "EXPOSE_OTP_IN_DEVELOPMENT",
      "EXPOSE_RESET_TOKEN_IN_DEVELOPMENT",
    ]) {
      if (process.env[name] === "true") {
        throw new Error(`${name} cannot be true in production`);
      }
    }
  }

  return { port, apiBasePath };
}
