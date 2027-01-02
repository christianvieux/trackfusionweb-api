// Shared by the dependency-free deployment preflight and the runtime S3 client.
function requiredValue(environment, name) {
  const value = environment[name]?.trim();
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

function normalizeEndpoint(value, name) {
  let endpoint;
  try {
    endpoint = new URL(value);
  } catch {
    throw new Error(`${name} must be a valid HTTP(S) URL`);
  }
  if (!["http:", "https:"].includes(endpoint.protocol)) {
    throw new Error(`${name} must be a valid HTTP(S) URL`);
  }
  endpoint.pathname = endpoint.pathname.replace(/\/$/, "");
  return endpoint.toString().replace(/\/$/, "");
}

export function resolveStorageConfig(environment = process.env) {
  const provider = environment.STORAGE_PROVIDER;
  if (!["aws-s3", "s3-compatible"].includes(provider)) {
    throw new Error("STORAGE_PROVIDER must be aws-s3 or s3-compatible");
  }

  const region = (environment.STORAGE_REGION || environment.AWS_REGION)?.trim();
  const bucket = (environment.STORAGE_BUCKET || environment.AWS_S3_BUCKET)?.trim();
  if (!region || !bucket) {
    throw new Error(
      "Storage requires STORAGE_REGION and STORAGE_BUCKET (or the AWS_REGION and AWS_S3_BUCKET compatibility names)",
    );
  }

  if (provider === "aws-s3") {
    return { provider, region, bucket, forcePathStyle: false };
  }

  const endpoint = normalizeEndpoint(
    requiredValue(environment, "STORAGE_ENDPOINT"),
    "STORAGE_ENDPOINT",
  );
  const publicEndpoint = normalizeEndpoint(
    requiredValue(environment, "STORAGE_PUBLIC_ENDPOINT"),
    "STORAGE_PUBLIC_ENDPOINT",
  );

  return {
    provider,
    region,
    bucket,
    endpoint,
    publicEndpoint,
    forcePathStyle: true,
    credentials: {
      accessKeyId: requiredValue(environment, "STORAGE_ACCESS_KEY_ID"),
      secretAccessKey: requiredValue(environment, "STORAGE_SECRET_ACCESS_KEY"),
    },
  };
}
