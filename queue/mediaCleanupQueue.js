import { createQueue } from "./createQueue.js";
import { deleteIfUnreferenced, lockMediaOwner, mediaOwner } from "../services/mediaCleanup.js";
import { getS3Service } from "../services/s3Service.js";

let queue;
export function getMediaCleanupQueue() {
  return queue ??= createQueue("media-cleanup");
}

export async function enqueueMediaDeletion(key, observedBefore, delay = 60_000, listed, identity) {
  const { bucket, provider, region, endpoint } = getS3Service().config;
  return getMediaCleanupQueue().add({ key, observedBefore, listed, identity, target: { bucket, provider, region, endpoint } }, {
    delay, attempts: 12, backoff: { type: "fixed", delay: 60 * 60_000 },
    removeOnComplete: true, removeOnFail: false,
  });
}

export function startMediaCleanup(queues) {
  const cleanup = getMediaCleanupQueue();
  cleanup.process(1, async job => {
    const { withTransaction } = await import("../services/dbService.js");
    const owner = mediaOwner(job.data.key);
    if (!owner) throw new Error("Invalid cleanup key");
    const storage = getS3Service();
    if (!job.data.target || ["bucket", "provider", "region", "endpoint"].some(
      field => job.data.target[field] !== storage.config[field],
    )) throw new Error("Media cleanup target changed");
    return withTransaction(async query => {
      await query("SET LOCAL lock_timeout = '3s'");
      await lockMediaOwner(query, owner);
      const result = await deleteIfUnreferenced(job, {
        storage, query,
        hasRecovery: async key => {
          for (const source of queues) {
            const request = source.client.multi();
            for (const state of ["wait", "active", "paused"]) request.lrange(source.toKey(state), 0, 100);
            for (const state of ["delayed", "failed"]) request.zrange(source.toKey(state), 0, 100);
            const results = await request.exec();
            if (!results || results.some(([error, ids]) => error || !Array.isArray(ids))) {
              throw new Error("Media recovery state unavailable");
            }
            const ids = new Set(results.flatMap(([, values]) => values));
            if (ids.size > 100) throw new Error("Media recovery check exceeded its job budget");
            const jobs = await Promise.all([...ids].map(id => source.getJob(id)));
            if (jobs.some(candidate => {
              const { userId, trackUrl, imageUrl, failure } = candidate?.data ?? {};
              if (String(userId) !== owner || failure?.permanent) return false;
              if (key.startsWith("uploads/")) return trackUrl?.key === key || imageUrl?.key === key;
              if (source.name === "file-processing" && trackUrl?.key) {
                return key === storage.finalUploadKey(trackUrl.key, userId, "TRACK", candidate.id)
                  || key === `covers/${owner}/${candidate.id}-cover.webp`;
              }
              return source.name === "profile-picture-processing" && imageUrl?.key
                && key === storage.finalUploadKey(imageUrl.key, userId, "PROFILE_PICTURE");
            })) return true;
          }
          return false;
        },
      });
      if (result === "replaced") console.info("Media cleanup skipped a replaced object", { jobId: job.id });
      return result;
    });
  });
  cleanup.on("failed", job => {
    if (job && job.attemptsMade >= job.opts.attempts) {
      console.error("Media cleanup exhausted retries", { jobId: job.id });
    }
  });
  return cleanup;
}
