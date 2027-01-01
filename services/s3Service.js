import {
  CopyObjectCommand,
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutBucketCorsCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { createWriteStream, promises as fsPromises } from "node:fs";
import os from "os";
import path from "path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { randomUUID } from "node:crypto";
import { resolveStorageBrowserOrigins } from "../utils/browserOrigins.js";

const FileConfig = {
  TRACK: {
    generateKey: (userId, fileId, fileName) =>
      `tracks/${userId}/${fileId}-${fileName}`,
  },
  PROFILE_PICTURE: {
    generateKey: (userId, fileId, fileName) =>
      `profiles/${userId}/${fileName}`,
  },
};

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
  const provider = requiredValue(environment, "STORAGE_PROVIDER");
  if (!["aws-s3", "s3-compatible"].includes(provider)) {
    throw new Error("STORAGE_PROVIDER must be aws-s3 or s3-compatible");
  }

  const region =
    environment.STORAGE_REGION?.trim() || requiredValue(environment, "AWS_REGION");
  const bucket =
    environment.STORAGE_BUCKET?.trim() || requiredValue(environment, "AWS_S3_BUCKET");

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

function clientOptions(config, endpoint) {
  const options = {
    region: config.region,
    forcePathStyle: config.forcePathStyle,
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  };
  if (endpoint) options.endpoint = endpoint;
  if (config.credentials) options.credentials = config.credentials;
  return options;
}

export class S3Service {
  constructor(environment = process.env) {
    this.environment = environment;
    this.config = resolveStorageConfig(environment);
    this.bucket = this.config.bucket;
    this.client = new S3Client(clientOptions(this.config, this.config.endpoint));
    this.signingClient =
      this.config.publicEndpoint &&
      this.config.publicEndpoint !== this.config.endpoint
        ? new S3Client(clientOptions(this.config, this.config.publicEndpoint))
        : this.client;
  }

  inferContentType(fileName) {
    const extension = fileName.toLowerCase().split(".").pop();
    const contentTypeMap = {
      jpg: "image/jpeg",
      jpeg: "image/jpeg",
      png: "image/png",
      gif: "image/gif",
      webp: "image/webp",
      mp3: "audio/mpeg",
      wav: "audio/wav",
      m4a: "audio/x-m4a",
      ogg: "audio/ogg",
      pdf: "application/pdf",
      doc: "application/msword",
      docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    };
    return contentTypeMap[extension] || "application/octet-stream";
  }

  async generatePresignedUrl(key, contentType, expiresIn = 3600) {
    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ContentType: contentType,
    });
    return getSignedUrl(this.signingClient, command, { expiresIn });
  }

  async getPresignedUploadUrl(userId, { fileName, folder, contentType }) {
    if (!fileName) throw new Error("File name is required");
    if (!folder) throw new Error("Folder path is required");

    const key = this.generateKey(folder, userId, fileName);
    const uploadUrl = await this.generatePresignedUrl(
      key,
      contentType || this.inferContentType(fileName),
    );
    return { key, uploadUrl, publicUrl: key };
  }

  getKeyFromPublicUrl(reference) {
    if (!reference) throw new Error("Storage object reference is required");
    if (!reference.includes("://")) return reference.replace(/^\/+/, "");

    const parsed = new URL(reference);
    let key = decodeURIComponent(parsed.pathname).replace(/^\/+/, "");
    if (key.startsWith(`${this.bucket}/`)) {
      key = key.slice(this.bucket.length + 1);
    }
    return key;
  }

  async downloadToTemp(key, { directory = os.tmpdir(), maxBytes, media = "Audio" }) {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error("Missing download limit");
    let tempFilePath = null;
    try {
      const signal = AbortSignal.timeout(120_000);
      const response = await this.client.send(
        new GetObjectCommand({ Bucket: this.bucket, Key: key }),
        { abortSignal: signal },
      );
      tempFilePath = path.join(directory, `storage_${randomUUID()}${path.extname(path.basename(key))}`);
      const body = response.Body instanceof Readable
        ? response.Body
        : Readable.fromWeb(response.Body.transformToWebStream());

      const tooLarge = `${media} file size exceeds the configured limit`;
      if (response.ContentLength > maxBytes) {
        body.destroy();
        throw new Error(tooLarge);
      }
      let bytes = 0;
      const limit = new Transform({
        transform(chunk, _encoding, done) {
          bytes += chunk.length;
          if (bytes > maxBytes) return done(new Error(tooLarge));
          done(null, chunk);
        },
      });
      const destination = createWriteStream(tempFilePath, { mode: 0o600, flags: "wx" });
      await pipeline(body, limit, destination, { signal });
      if (!bytes) throw new Error(`Invalid ${media.toLowerCase()} file: file is empty`);
      if (response.ContentLength != null && bytes !== response.ContentLength) {
        throw new Error("Incomplete storage download");
      }
      return { filePath: tempFilePath, etag: response.ETag };
    } catch (error) {
      if (tempFilePath) await fsPromises.unlink(tempFilePath).catch(() => {});
      if (error.name === "NoSuchKey" || error.$metadata?.httpStatusCode === 404) {
        throw new Error("Upload file not found", { cause: error });
      }
      throw new Error(`Failed to download file: ${error.message}`, { cause: error });
    }
  }

  async uploadFile(localFilePath, key, contentType) {
    try {
      await this.client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Body: await fsPromises.readFile(localFilePath),
          ContentType: contentType,
        }),
        { abortSignal: AbortSignal.timeout(60_000) },
      );
      return key;
    } catch (error) {
      throw new Error(`Failed to upload file: ${error.message}`);
    }
  }

  async deleteFile(key, signal = AbortSignal.timeout(5000), etag) {
    try {
      await this.client.send(
        new DeleteObjectCommand({ Bucket: this.bucket, Key: key, IfMatch: etag }),
        { abortSignal: signal },
      );
      return true;
    } catch (error) {
      throw new Error(`Failed to delete file: ${error.message}`, { cause: error });
    }
  }

  async getMetadata(key, signal = AbortSignal.timeout(5000)) {
    try {
      const response = await this.client.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
        { abortSignal: signal },
      );
      return {
        exists: true,
        contentType: response.ContentType,
        contentLength: response.ContentLength,
        lastModified: response.LastModified,
        etag: response.ETag,
        versionId: response.VersionId,
        metadata: response.Metadata,
      };
    } catch (error) {
      if (error.name === "NotFound" || error.$metadata?.httpStatusCode === 404) {
        return { exists: false };
      }
      throw error;
    }
  }

  generateKey(folder, userId, fileName) {
    const sanitizedFileName = path.basename(fileName).replace(/[^a-zA-Z0-9.-]/g, "_");
    return `${folder}/${userId}/${randomUUID()}-${sanitizedFileName}`;
  }

  async testConnection() {
    const testKey = `health/storage-${Date.now()}`;
    try {
      await this.client.send(
        new PutObjectCommand({ Bucket: this.bucket, Key: testKey, Body: "test" }),
      );
      await this.deleteFile(testKey);
      return true;
    } catch {
      return false;
    }
  }

  async initializeBucket() {
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
    } catch (error) {
      if (
        !["NotFound", "NoSuchBucket"].includes(error.name) &&
        error.$metadata?.httpStatusCode !== 404
      ) {
        throw error;
      }
      await this.client.send(new CreateBucketCommand({ Bucket: this.bucket }));
    }

    const allowedOrigins = resolveStorageBrowserOrigins(this.environment);
    if (allowedOrigins.length > 0) {
      await this.client.send(
        new PutBucketCorsCommand({
          Bucket: this.bucket,
          CORSConfiguration: {
            CORSRules: [
              {
                AllowedOrigins: allowedOrigins,
                AllowedMethods: ["GET", "HEAD", "PUT"],
                AllowedHeaders: ["*"],
                ExposeHeaders: ["ETag"],
                MaxAgeSeconds: 3600,
              },
            ],
          },
        }),
      );
    }
  }

  async copyValidatedUpload(sourceKey, destinationKey, etag) {
    if (!etag) throw new Error("Missing validated upload identity");
    // A presigned PUT can replace staging while the worker validates its copy.
    // On a mismatch the job must retry the download and validation together.
    await this.client.send(
      new CopyObjectCommand({
        Bucket: this.bucket,
        CopySource: `${this.bucket}/${sourceKey}`,
        CopySourceIfMatch: etag,
        Key: destinationKey,
      }),
      { abortSignal: AbortSignal.timeout(60_000) },
    );
  }

  finalUploadKey(uploadKey, userId, fileType, fileId = null) {
    const config = FileConfig[fileType];
    if (!config) throw new Error(`Unsupported file type: ${fileType}`);
    return config.generateKey(userId, fileId, uploadKey.split("/").pop());
  }

  async uploadProcessedCover(localFilePath, userId, trackId) {
    const destinationKey = `covers/${userId}/${trackId}-cover.webp`;
    const url = await this.uploadFile(localFilePath, destinationKey, "image/webp");
    return { key: destinationKey, url };
  }

  async generateSecureUrl(keyOrReference, expiresIn = 3600) {
    const key = this.getKeyFromPublicUrl(keyOrReference);
    const command = new GetObjectCommand({ Bucket: this.bucket, Key: key });
    return getSignedUrl(this.signingClient, command, { expiresIn });
  }

  getTrackPlaybackUrl(trackReference, expiresIn = 3600) {
    if (!trackReference) throw new Error("Track reference is required");
    return this.generateSecureUrl(trackReference, expiresIn);
  }
}

export function belongsToUserUpload(key, userId) {
  const prefix = `uploads/${userId}/`;
  if (typeof key !== "string" || !key.startsWith(prefix)) return false;
  const name = key.slice(prefix.length);
  return name !== "." && name !== ".." && /^[a-zA-Z0-9._-]{1,292}$/.test(name);
}

let defaultService;

export function getS3Service() {
  if (!defaultService) defaultService = new S3Service();
  return defaultService;
}

// Keep the existing import contract while delaying client construction until a
// storage operation actually runs. Startup configuration validation still
// rejects incomplete provider settings before routes are loaded.
export const s3Service = new Proxy({}, {
  get(_target, property) {
    const value = getS3Service()[property];
    return typeof value === "function" ? value.bind(getS3Service()) : value;
  },
});
