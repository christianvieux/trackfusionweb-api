import { s3Service } from "./s3Service.js";

const references = `
  SELECT url AS reference FROM tracks
  UNION ALL SELECT image_url FROM tracks WHERE image_url IS NOT NULL
  UNION ALL SELECT profile_picture_url FROM users WHERE profile_picture_url IS NOT NULL
`;

export async function referencedMediaKeys(query, storage = s3Service, key = null) {
  const { rows } = await query(
    key === null ? references : `SELECT reference FROM (${references}) AS media
      WHERE reference = $1 OR reference ~* '^https?://' OR left(reference, 1) = '/'`,
    key === null ? [] : [key],
  );
  return new Set(rows.map(({ reference }) => storage.getKeyFromPublicUrl(reference)));
}

export function mediaReviewState({ Key, LastModified }, live, recoveryPending, oldestRecentTime) {
  if (live.has(Key)) return "referenced";
  if (recoveryPending) return "held";
  if (LastModified instanceof Date && LastModified.getTime() <= oldestRecentTime) return "candidate";
  return "recent";
}

export const stagingGraceMs = 24 * 60 * 60_000;
export const mediaQueues = ["file-processing", "profile-picture-processing", "audio-analysis"];

export function mediaOwner(key) {
  if (typeof key !== "string" || /[:\\\x00-\x1f]/.test(key)
      || key.split("/").some(part => !part || part === "." || part === "..")) return undefined;
  return /^(?:tracks|covers|profiles|albums|uploads)\/([1-9][0-9]*)\/.+/.exec(key)?.[1];
}

export function lockMediaOwner(query, ownerId) {
  return query("SELECT pg_advisory_xact_lock(hashtextextended($1, 1))", [String(ownerId)]);
}

export async function addMediaJob(queue, ownerId, ...args) {
  const { withTransaction } = await import("./dbService.js");
  return withTransaction(async query => {
    await query("SET LOCAL lock_timeout = '3s'");
    await lockMediaOwner(query, ownerId);
    return queue.add(...args);
  });
}

export function objectIdentity(metadata) {
  if (!metadata.etag || !Number.isFinite(metadata.lastModified?.getTime())
      || !Number.isSafeInteger(metadata.contentLength)) throw new Error("Object identity unavailable");
  return {
    etag: metadata.etag, modified: metadata.lastModified.getTime(),
    size: metadata.contentLength, version: metadata.versionId ?? null,
  };
}

export async function deleteIfUnreferenced(job, { storage, query, hasRecovery }) {
  const { key, observedBefore } = job.data;
  if (!mediaOwner(key) || !Number.isFinite(observedBefore)) throw new Error("Invalid media cleanup job");
  const metadata = await storage.getMetadata(key);
  if (!metadata.exists) return "absent";
  const identity = objectIdentity(metadata);
  const recorded = job.data.identity;
  if ((!recorded && identity.modified >= observedBefore) ||
      (job.data.listed && (job.data.listed.etag !== identity.etag ||
       job.data.listed.modified !== identity.modified || job.data.listed.size !== identity.size)) ||
      (recorded && Object.keys(identity).some(field => identity[field] !== recorded[field]))) {
    return "replaced";
  }
  if (await hasRecovery(key)) throw new Error("Recoverable media work still exists");
  if ((await referencedMediaKeys(query, storage, key)).has(key)) return "referenced";
  if (!recorded) await job.update({ ...job.data, identity });
  try {
    await storage.deleteFile(key, undefined, identity.etag);
    return "deleted";
  } catch (error) {
    if (error.cause?.$metadata?.httpStatusCode === 412) return "replaced";
    throw error;
  }
}

export async function deleteDetachedMedia(reference, folder, ownerId) {
  if (String(ownerId) !== mediaOwner(reference) || !reference.startsWith(folder + "/")) return;
  const { enqueueMediaDeletion } = await import("../queue/mediaCleanupQueue.js");
  // Exclude same-second rewrites because Last-Modified has one-second precision.
  const before = Math.floor(Date.now() / 1000) * 1000;
  const metadata = await s3Service.getMetadata(reference).catch(() => null);
  if (metadata?.exists === false) return;
  const identity = metadata?.exists ? objectIdentity(metadata) : undefined;
  await enqueueMediaDeletion(reference, before, 60_000, undefined, identity);
}
