import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveStorageConfig } from "../utils/storageConfig.js";
import { Readable } from "node:stream";
import {
  belongsToUserUpload,
  S3Service,
} from "./s3Service.js";

const localEnvironment = {
  STORAGE_PROVIDER: "s3-compatible",
  STORAGE_REGION: "us-east-1",
  STORAGE_BUCKET: "trackfusionweb-local",
  STORAGE_ENDPOINT: "http://storage:8333",
  STORAGE_PUBLIC_ENDPOINT: "http://127.0.0.1:9000",
  STORAGE_ACCESS_KEY_ID: "trackfusionweb-local",
  STORAGE_SECRET_ACCESS_KEY: "trackfusionweb-local-secret",
};

afterEach(() => {
  jest.restoreAllMocks();
});

test("selects AWS S3 without static credentials or a custom endpoint", () => {
  expect(
    resolveStorageConfig({
      STORAGE_PROVIDER: "aws-s3",
      AWS_REGION: "us-east-1",
      AWS_S3_BUCKET: "production-bucket",
    }),
  ).toEqual({
    provider: "aws-s3",
    region: "us-east-1",
    bucket: "production-bucket",
    forcePathStyle: false,
  });
});

test("selects explicit local credentials and path-style addressing", () => {
  expect(resolveStorageConfig(localEnvironment)).toEqual({
    provider: "s3-compatible",
    region: "us-east-1",
    bucket: "trackfusionweb-local",
    endpoint: "http://storage:8333",
    publicEndpoint: "http://127.0.0.1:9000",
    forcePathStyle: true,
    credentials: {
      accessKeyId: "trackfusionweb-local",
      secretAccessKey: "trackfusionweb-local-secret",
    },
  });
});

test("rejects incomplete local storage instead of falling back to AWS", () => {
  expect(() =>
    resolveStorageConfig({
      ...localEnvironment,
      STORAGE_ENDPOINT: "",
    }),
  ).toThrow("Missing required environment variable: STORAGE_ENDPOINT");
});

test("creates browser-compatible signed URLs without evaluating AWS SSO", async () => {
  const service = new S3Service(localEnvironment);

  const result = await service.getPresignedUploadUrl(42, {
    fileName: "demo track.mp3",
    contentType: "audio/mpeg",
    folder: "uploads",
  });

  const signedUrl = new URL(result.uploadUrl);
  expect(signedUrl.origin).toBe("http://127.0.0.1:9000");
  expect(signedUrl.pathname).toContain("/trackfusionweb-local/uploads/42/");
  expect(signedUrl.searchParams.get("X-Amz-Signature")).toMatch(/^[a-f0-9]+$/);
  expect(signedUrl.searchParams.has("x-amz-checksum-crc32")).toBe(false);
  expect(result.key).toMatch(/^uploads\/42\/[a-f0-9-]{36}-demo_track\.mp3$/);
  expect(result.publicUrl).toBe(result.key);
});

test("reads both stable keys and legacy AWS URLs", () => {
  const service = new S3Service(localEnvironment);

  expect(service.getKeyFromPublicUrl("tracks/4/example.mp3")).toBe(
    "tracks/4/example.mp3",
  );
  expect(
    service.getKeyFromPublicUrl(
      "https://production-bucket.s3.amazonaws.com/tracks/4/example.mp3",
    ),
  ).toBe("tracks/4/example.mp3");
  expect(
    service.getKeyFromPublicUrl(
      "http://127.0.0.1:9000/trackfusionweb-local/tracks/4/example.mp3",
    ),
  ).toBe("tracks/4/example.mp3");
});

test("restricts staging keys to the authenticated user's prefix", () => {
  expect(belongsToUserUpload("uploads/42/example.mp3", 42)).toBe(true);
  expect(belongsToUserUpload("uploads/7/example.mp3", 42)).toBe(false);
  expect(belongsToUserUpload("tracks/42/example.mp3", 42)).toBe(false);
});

test("stores normalized track covers with a WebP content type", async () => {
  const service = new S3Service(localEnvironment);
  const uploadFile = jest
    .spyOn(service, "uploadFile")
    .mockResolvedValue("covers/42/7-cover.webp");

  await expect(
    service.uploadProcessedCover("/tmp/cover.webp", 42, 7),
  ).resolves.toEqual({
    key: "covers/42/7-cover.webp",
    url: "covers/42/7-cover.webp",
  });
  expect(uploadFile).toHaveBeenCalledWith(
    "/tmp/cover.webp",
    "covers/42/7-cover.webp",
    "image/webp",
  );
});

test("stops and removes a staged download that grows past its byte limit", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bounded-storage-test-"));
  const service = new S3Service(localEnvironment);
  jest.spyOn(service.client, "send").mockResolvedValue({
    Body: Readable.from([Buffer.alloc(4), Buffer.alloc(4)]),
    ContentLength: 4,
  });
  try {
    await expect(service.downloadToTemp("uploads/42/test.wav", { directory, maxBytes: 5 }))
      .rejects.toThrow(/file size exceeds/);
    expect(await readdir(directory)).toEqual([]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test.each(["", ".", "..", "../7/other.wav", "other/file.wav", "name?version=2", "file\\other"])(
  "rejects a noncanonical staging filename %j", name => {
    expect(belongsToUserUpload("uploads/42/" + name, 42)).toBe(false);
  },
);

test("copies only the version that was downloaded for validation", async () => {
  const service = new S3Service(localEnvironment);
  const send = jest.spyOn(service.client, "send").mockResolvedValue({});
  await expect(service.copyValidatedUpload("uploads/42/test.wav", "tracks/42/test.wav"))
    .rejects.toThrow(/identity/);
  expect(send).not.toHaveBeenCalled();

  await service.copyValidatedUpload("uploads/42/test.wav", "tracks/42/test.wav", '"validated"');
  expect(send.mock.calls[0][0].input).toMatchObject({
    CopySource: "trackfusionweb-local/uploads/42/test.wav",
    CopySourceIfMatch: '"validated"',
    Key: "tracks/42/test.wav",
  });
});
