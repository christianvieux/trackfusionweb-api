import { validateEnvironment } from "./loadEnv.js";

const originalEnvironment = { ...process.env };

const validEnvironment = {
  NODE_ENV: "development",
  HOST: "127.0.0.1",
  PORT: "8081",
  REQUEST_BODY_LIMIT: "1mb",
  FRONTEND_URL: "http://localhost:3001",
  CORS_ALLOWED_ORIGINS: "http://localhost:3001",
  SESSION_SECRET: "test-session-secret",
  JWT_SECRET: "test-jwt-secret",
  DATABASE_URL: "postgresql://user:password@localhost:5432/trackfusionweb_db",
  REDIS_URL: "redis://127.0.0.1:6379",
  PYTHON_EXECUTABLE: "venv/bin/python",
  STORAGE_PROVIDER: "aws-s3",
  AWS_REGION: "us-east-1",
  AWS_S3_BUCKET: "trackfusionweb-api-test-bucket",
  AUDIO_MAX_LENGTH: "900",
  AUDIO_MAX_FILE_SIZE: "300",
  IMAGE_MAX_FILE_SIZE: "50",
  ALLOWED_AUDIO_TYPES: "audio/mpeg,audio/wav",
  ALLOWED_IMAGE_TYPES: "image/jpeg,image/png",
  COOKIE_SECURE: "false",
  COOKIE_SAME_SITE: "lax",
  EMAIL_PROVIDER: "disabled",
  EMAIL_DELIVERY_ENABLED: "false",
  EMAIL_VALIDATE_MX: "false",
  EXPOSE_OTP_IN_DEVELOPMENT: "true",
  EXPOSE_RESET_TOKEN_IN_DEVELOPMENT: "true",
};

function configureValidProductionEnvironment() {
  Object.assign(process.env, {
    NODE_ENV: "production",
    SESSION_SECRET: "s".repeat(32),
    JWT_SECRET: "j".repeat(32),
    DATABASE_URL: "postgresql://trackfusionweb:password@127.0.0.1:5432/trackfusionweb_db",
    EMAIL_DELIVERY_ENABLED: "true",
    EMAIL_PROVIDER: "resend",
    RESEND_API_KEY: "test-resend-api-key",
    EXPOSE_OTP_IN_DEVELOPMENT: "false",
    EXPOSE_RESET_TOKEN_IN_DEVELOPMENT: "false",
    FRONTEND_URL: "https://www.trackfusionweb.com",
    CORS_ALLOWED_ORIGINS: "https://www.trackfusionweb.com",
    COOKIE_SECURE: "true",
  });
}

beforeEach(() => {
  process.env = { ...originalEnvironment, ...validEnvironment };
  delete process.env.COOKIE_DOMAIN;
  delete process.env.PRIVATE_DATABASE_HOST;
});

afterAll(() => {
  process.env = originalEnvironment;
});

test("returns a parsed port for valid configuration", () => {
  expect(validateEnvironment()).toEqual({ port: 8081, apiBasePath: "" });
});

test("accepts the descriptive browser-origin setting without legacy aliases", () => {
  process.env.ALLOWED_BROWSER_ORIGINS =
    "http://localhost:3001,http://192.168.1.50:3001";
  delete process.env.CORS_ALLOWED_ORIGINS;

  expect(validateEnvironment()).toEqual({ port: 8081, apiBasePath: "" });
});

test("supports an explicit all-interface bind without changing the default", () => {
  process.env.HOST = "0.0.0.0";

  expect(validateEnvironment()).toEqual({ port: 8081, apiBasePath: "" });
  expect(validEnvironment.HOST).toBe("127.0.0.1");
});

test("rejects arbitrary host binding values", () => {
  process.env.HOST = "192.168.1.50";

  expect(() => validateEnvironment()).toThrow(
    "HOST must be 127.0.0.1, 0.0.0.0, localhost, or ::",
  );
});

test("reports missing required variables together", () => {
  delete process.env.DATABASE_URL;
  delete process.env.REDIS_URL;

  expect(() => validateEnvironment()).toThrow(
    "Missing required environment variables: DATABASE_URL, REDIS_URL",
  );
});

test("rejects an invalid port", () => {
  process.env.PORT = "70000";

  expect(() => validateEnvironment()).toThrow(
    "PORT must be an integer between 1 and 65535",
  );
});

test("requires strong secrets in production", () => {
  configureValidProductionEnvironment();
  process.env.SESSION_SECRET = "too-short";

  expect(() => validateEnvironment()).toThrow(
    "SESSION_SECRET must be at least 32 characters in production",
  );
});

test("requires the production database identity before deployment", () => {
  configureValidProductionEnvironment();
  process.env.DATABASE_URL =
    "postgresql://different-user:password@database.example:5432/other";

  expect(() => validateEnvironment()).toThrow(
    "DATABASE_URL must identify the trackfusionweb production database",
  );
});

test("requires email delivery in production", () => {
  configureValidProductionEnvironment();
  process.env.EMAIL_DELIVERY_ENABLED = "false";

  expect(() => validateEnvironment()).toThrow(
    "EMAIL_DELIVERY_ENABLED must be true in production",
  );
});

test("requires the Resend API key when email delivery is enabled", () => {
  process.env.EMAIL_PROVIDER = "resend";
  process.env.EMAIL_DELIVERY_ENABLED = "true";
  delete process.env.RESEND_API_KEY;

  expect(() => validateEnvironment()).toThrow(
    "RESEND_API_KEY is required when email delivery is enabled",
  );
});

test("rejects insecure cookies in production", () => {
  configureValidProductionEnvironment();
  process.env.COOKIE_SECURE = "false";

  expect(() => validateEnvironment()).toThrow(
    "COOKIE_SECURE must be true in production",
  );
});

test("requires an exact frontend origin in production", () => {
  configureValidProductionEnvironment();
  process.env.FRONTEND_URL = "https://www.trackfusionweb.com/app";

  expect(() => validateEnvironment()).toThrow(
    "FRONTEND_URL must be an exact HTTPS origin without credentials or a path in production",
  );
});

test("requires the canonical frontend in production CORS origins", () => {
  configureValidProductionEnvironment();
  process.env.CORS_ALLOWED_ORIGINS = "https://untrusted.example";

  expect(() => validateEnvironment()).toThrow(
    "CORS_ALLOWED_ORIGINS must include FRONTEND_URL in production",
  );
});

test("requires host-only cookies in production", () => {
  configureValidProductionEnvironment();
  process.env.COOKIE_DOMAIN = ".trackfusionweb.com";

  expect(() => validateEnvironment()).toThrow(
    "COOKIE_DOMAIN must be unset in production",
  );
});

test("requires exact CORS origins without paths", () => {
  process.env.CORS_ALLOWED_ORIGINS = "https://www.trackfusionweb.com/app";

  expect(() => validateEnvironment()).toThrow(
    "CORS_ALLOWED_ORIGINS must contain exact HTTP(S) origins without paths",
  );
});

test("requires exact configured browser origins without paths", () => {
  process.env.ALLOWED_BROWSER_ORIGINS = "http://localhost:3001/app";

  expect(() => validateEnvironment()).toThrow(
    "ALLOWED_BROWSER_ORIGINS must contain exact HTTP(S) origins without paths",
  );
});

test("applies production restrictions to the preferred browser allowlist", () => {
  configureValidProductionEnvironment();
  process.env.ALLOWED_BROWSER_ORIGINS = "http://www.trackfusionweb.com";

  expect(() => validateEnvironment()).toThrow(
    "ALLOWED_BROWSER_ORIGINS must use https: in production",
  );
});

test("rejects malformed service URLs", () => {
  process.env.DATABASE_URL = "not-a-database-url";

  expect(() => validateEnvironment()).toThrow("DATABASE_URL must be a valid URL");
});

test("rejects invalid boolean values", () => {
  process.env.COOKIE_SECURE = "yes";

  expect(() => validateEnvironment()).toThrow("COOKIE_SECURE must be true or false");
});

test("requires a usable local email flow", () => {
  process.env.EMAIL_DELIVERY_ENABLED = "false";
  process.env.EXPOSE_OTP_IN_DEVELOPMENT = "false";

  expect(() => validateEnvironment()).toThrow(
    "Development without email delivery requires both development token exposure flags",
  );
});

test("accepts explicit local SMTP delivery", () => {
  Object.assign(process.env, {
    EMAIL_PROVIDER: "smtp",
    EMAIL_DELIVERY_ENABLED: "true",
    SMTP_HOST: "mailpit",
    SMTP_PORT: "1025",
    SMTP_SECURE: "false",
    EXPOSE_OTP_IN_DEVELOPMENT: "false",
    EXPOSE_RESET_TOKEN_IN_DEVELOPMENT: "false",
  });

  expect(validateEnvironment()).toEqual({ port: 8081, apiBasePath: "" });
});

test("prevents production from selecting local SMTP", () => {
  configureValidProductionEnvironment();
  Object.assign(process.env, {
    EMAIL_PROVIDER: "smtp",
    SMTP_HOST: "mailpit",
    SMTP_PORT: "1025",
    SMTP_SECURE: "false",
  });

  expect(() => validateEnvironment()).toThrow(
    "EMAIL_PROVIDER must be resend in production",
  );
});

test("requires explicit credentials and endpoints for local compatible storage", () => {
  process.env.STORAGE_PROVIDER = "s3-compatible";

  expect(() => validateEnvironment()).toThrow(
    "Missing required environment variable: STORAGE_ENDPOINT",
  );
});

test("accepts explicit local S3-compatible storage configuration", () => {
  Object.assign(process.env, {
    STORAGE_PROVIDER: "s3-compatible",
    STORAGE_ENDPOINT: "http://storage:8333",
    STORAGE_PUBLIC_ENDPOINT: "http://127.0.0.1:9000",
    STORAGE_ACCESS_KEY_ID: "local-access-key",
    STORAGE_SECRET_ACCESS_KEY: "local-secret-key",
  });

  expect(validateEnvironment()).toEqual({ port: 8081, apiBasePath: "" });
});

test("prevents production from pointing at a local compatible provider", () => {
  configureValidProductionEnvironment();
  process.env.STORAGE_PROVIDER = "s3-compatible";
  Object.assign(process.env, {
    STORAGE_ENDPOINT: "http://storage:8333",
    STORAGE_PUBLIC_ENDPOINT: "http://127.0.0.1:9000",
    STORAGE_ACCESS_KEY_ID: "local-access-key",
    STORAGE_SECRET_ACCESS_KEY: "local-secret-key",
  });

  expect(() => validateEnvironment()).toThrow(
    "STORAGE_PROVIDER must be aws-s3 in production",
  );
});

test("accepts an explicitly configured production database with full TLS verification", () => {
  configureValidProductionEnvironment();
  process.env.PRIVATE_DATABASE_HOST = "postgres.internal";
  process.env.DATABASE_URL =
    "postgresql://trackfusionweb:password@postgres.internal:5432/trackfusionweb_db?sslmode=verify-full";
  expect(validateEnvironment()).toEqual({ port: 8081, apiBasePath: "" });
});

test.each([
  ["other.internal", "sslmode=verify-full"],
  ["postgres.internal", ""],
  ["postgres.internal", "sslmode=require"],
  ["postgres.internal", "sslmode=verify-full&sslmode=disable"],
  ["postgres.internal", "sslmode=verify-full&host=other.internal"],
  ["postgres.internal", "sslmode=verify-full&uselibpqcompat=true"],
])("rejects an unapproved production database target or TLS override", (host, query) => {
  configureValidProductionEnvironment();
  process.env.PRIVATE_DATABASE_HOST = "postgres.internal";
  process.env.DATABASE_URL =
    `postgresql://trackfusionweb:password@${host}:5432/trackfusionweb_db?${query}`;
  expect(() => validateEnvironment()).toThrow(/DATABASE_URL/);
});

test("allows hosts to opt into a lower analysis sample rate", () => {
  process.env.AUDIO_ANALYSIS_SAMPLE_RATE = "22050";
  expect(validateEnvironment()).toEqual({ port: 8081, apiBasePath: "" });
  process.env.AUDIO_ANALYSIS_SAMPLE_RATE = "8000";
  expect(() => validateEnvironment()).toThrow(/AUDIO_ANALYSIS_SAMPLE_RATE/);
});

test("accepts a hosted route prefix and host-only cookie configuration", () => {
  Object.assign(process.env, {
    API_BASE_PATH: "/app",
    SESSION_COOKIE_NAME: "__Host-sessionId",
    JWT_COOKIE_NAME: "__Host-token",
    COOKIE_SECURE: "true",
  });
  expect(validateEnvironment()).toEqual({ port: 8081, apiBasePath: "/app" });
});

test.each(["app", "/app/", "/app/../auth", "/:route", "/app?x=y"])(
  "rejects a malformed API prefix (%s)",
  (value) => {
    process.env.API_BASE_PATH = value;
    expect(() => validateEnvironment()).toThrow(/API_BASE_PATH/);
  },
);

test.each([
  { COOKIE_SECURE: "false" },
  { COOKIE_SAME_SITE: "none" },
  { COOKIE_DOMAIN: ".example.com" },
])("rejects incompatible attributes on a host-only cookie (%j)", (overrides) => {
  Object.assign(process.env, {
    SESSION_COOKIE_NAME: "__Host-sessionId",
    COOKIE_SECURE: "true",
    ...overrides,
  });
  expect(() => validateEnvironment()).toThrow(/__Host- cookies require/);
});

test("rejects colliding session and JWT cookie names", () => {
  process.env.SESSION_COOKIE_NAME = "token";
  expect(() => validateEnvironment()).toThrow(/distinct cookie names/);
});

test("rejects blank storage overrides even with the AWS compatibility names configured", () => {
  process.env.STORAGE_BUCKET = "  ";
  expect(() => validateEnvironment()).toThrow(/STORAGE_BUCKET/);
});
