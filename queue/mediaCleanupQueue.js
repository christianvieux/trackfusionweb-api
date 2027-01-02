import { ACTIVE_JOB_RETENTION } from "./jobRetention.js";
import { createQueue } from "./createQueue.js";
import { deleteIfUnreferenced, lockMediaOwner, mediaOwner } from "../services/mediaCleanup.js";
import { getS3Service, trackCoverKey } from "../services/s3Service.js";

let queue;
export function getMediaCleanupQueue() {
  return queue ??= createQueue("media-cleanup");
}

export async function enqueueMediaDeletion(key, observedBefore, delay = 60_000, listed, identity) {
  const { bucket, provider, region, endpoint } = getS3Service().config;
  const target = { bucket, provider, region, endpoint };
  const data = { key, observedBefore, listed, identity, target };
  return getMediaCleanupQueue().add(data, {
    delay,
    attempts: 12,
    backoff: { type: "fixed", delay: 60 * 60_000 },
    removeOnComplete: true,
    removeOnFail: false,
  });
}

const batchSize = 100;
const failureLimit = ACTIVE_JOB_RETENTION.removeOnFail.count;

function needsObject(queue, storage, owner, key, id, data) {
  const { userId, trackUrl, imageUrl } = data;
  if (String(userId) !== owner) return false;

  if (key.startsWith("uploads/")) {
    return trackUrl?.key === key || imageUrl?.key === key;
  }
  if (queue.name === "file-processing" && trackUrl?.key) {
    const trackKey = storage.finalUploadKey(trackUrl.key, userId, "TRACK", id);
    return key === trackKey || key === trackCoverKey(owner, id);
  }
  if (queue.name === "profile-picture-processing" && imageUrl?.key) {
    return key === storage.finalUploadKey(imageUrl.key, userId, "PROFILE_PICTURE");
  }
  return false;
}

async function readRecoverySnapshot(queue) {
  // Read all states together so moving a job from waiting to active cannot
  // hide it. Redis includes the end index, giving us one extra ID to detect
  // overflow. A partial snapshot cannot establish that deletion is safe.
  const request = queue.client.multi();
  for (const state of ["wait", "active", "paused"]) {
    request.lrange(queue.toKey(state), 0, batchSize);
  }
  request.zrange(queue.toKey("delayed"), 0, batchSize);
  request.zrange(queue.toKey("failed"), 0, failureLimit);

  const results = await request.exec();
  if (results?.length !== 5 || results.some(([error, ids]) => error || !Array.isArray(ids))) {
    throw new Error("Media recovery state unavailable");
  }

  const [waiting, active, paused, delayed, failed] = results.map(([, ids]) => ids);
  const live = [...waiting, ...active, ...paused, ...delayed];
  if (live.length > batchSize || failed.length > failureLimit) {
    throw new Error("Media recovery check exceeded its job budget");
  }
  return { live, failed };
}

async function readJobInputs(queue, ids) {
  // Read only the job inputs. Results and error stacks can be much larger.
  const reads = queue.client.pipeline();
  for (const id of ids) {
    reads.hget(queue.toKey(id), "data");
  }
  const inputs = await reads.exec();
  if (inputs?.length !== ids.length) throw new Error("Media recovery data unavailable");
  return inputs;
}

export async function hasMediaRecovery(queues, storage, owner, key) {
  for (const queue of queues) {
    const { live, failed } = await readRecoverySnapshot(queue);
    const ids = [...live, ...failed];
    for (let start = 0; start < ids.length; start += batchSize) {
      const batch = ids.slice(start, start + batchSize);
      const inputs = await readJobInputs(queue, batch);
      for (const [index, result] of inputs.entries()) {
        const [error, raw] = result;
        if (error || !raw) throw new Error("Media recovery data unavailable");

        // Active retries can still carry a failure from an earlier attempt.
        const inFailedSet = start + index >= live.length;
        const data = JSON.parse(raw);
        if (inFailedSet && data.failure?.permanent) continue;
        if (needsObject(queue, storage, owner, key, batch[index], data)) return true;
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
    const { target } = job.data;
    const targetFields = ["bucket", "provider", "region", "endpoint"];
    if (!target || targetFields.some(field => target[field] !== storage.config[field])) {
      throw new Error("Media cleanup target changed");
    }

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
