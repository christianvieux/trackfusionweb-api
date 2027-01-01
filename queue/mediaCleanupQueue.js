import { ACTIVE_JOB_RETENTION } from "./jobRetention.js";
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

const batchSize = 100;
const failureLimit = ACTIVE_JOB_RETENTION.removeOnFail.count;

function needsObject(queue, storage, owner, key, id, data) {
  const { userId, trackUrl, imageUrl } = data;
  if (String(userId) !== owner) return false;
  if (key.startsWith("uploads/")) return trackUrl?.key === key || imageUrl?.key === key;
  if (queue.name === "file-processing" && trackUrl?.key) {
    return key === storage.finalUploadKey(trackUrl.key, userId, "TRACK", id)
      || key === `covers/${owner}/${id}-cover.webp`;
  }
  return queue.name === "profile-picture-processing" && imageUrl?.key
    && key === storage.finalUploadKey(imageUrl.key, userId, "PROFILE_PICTURE");
}

export async function hasMediaRecovery(queues, storage, owner, key) {
  for (const source of queues) {
    // Snapshot the states together so a transition cannot hide a job. Retained
    // failures have a longer lifetime and a separate bound from live work.
    const request = source.client.multi();
    for (const state of ["wait", "active", "paused"]) request.lrange(source.toKey(state), 0, batchSize);
    request.zrange(source.toKey("delayed"), 0, batchSize);
    request.zrange(source.toKey("failed"), 0, failureLimit);
    const results = await request.exec();
    if (results?.length !== 5 || results.some(([error, ids]) => error || !Array.isArray(ids))) {
      throw new Error("Media recovery state unavailable");
    }
    const failed = results[4][1];
    const live = results.slice(0, 4).flatMap(([, ids]) => ids);
    if (live.length > batchSize || failed.length > failureLimit) {
      throw new Error("Media recovery check exceeded its job budget");
    }

    // Fetch just the input data in bounded batches, excluding results and stacks.
    const ids = [...live, ...failed];
    for (let start = 0; start < ids.length; start += batchSize) {
      const batch = ids.slice(start, start + batchSize);
      const reads = source.client.pipeline();
      for (const id of batch) reads.hget(source.toKey(id), "data");
      const inputs = await reads.exec();
      if (inputs?.length !== batch.length) throw new Error("Media recovery data unavailable");
      for (const [index, [error, raw]] of inputs.entries()) {
        if (error || !raw) throw new Error("Media recovery data unavailable");
        const data = JSON.parse(raw);
        if (start + index >= live.length && data.failure?.permanent) continue;
        if (needsObject(source, storage, owner, key, batch[index], data)) return true;
      }
    }
  }
  return false;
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
        hasRecovery: key => hasMediaRecovery(queues, storage, owner, key),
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
