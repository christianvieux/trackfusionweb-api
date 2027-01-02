import { ListObjectsV2Command } from "@aws-sdk/client-s3";
import { createClient } from "redis";
import pg from "pg";
import dotenv from "dotenv";
import { enqueueMediaDeletion, getMediaCleanupQueue } from "../queue/mediaCleanupQueue.js";
import { mediaOwner, mediaQueues, mediaReviewState, referencedMediaKeys } from "../services/mediaCleanup.js";
import { getS3Service } from "../services/s3Service.js";
import { loadSecretFiles } from "../utils/secretFiles.js";

const [, , flag, userId, ...extra] = process.argv;
const execute = extra.length === 1 && extra[0] === "--execute";
const failures = flag === "--failures" && userId === undefined;
if (!failures && (flag !== "--user" || !/^[1-9][0-9]{0,9}$/.test(userId || "")
    || (extra.length && !execute))) {
  console.error("Usage: node scripts/reconcileMedia.js --user <numeric-id> [--execute] | --failures");
  process.exit(1);
}

let cleanup;

let redis;
let pool;
try {
  dotenv.config();
  loadSecretFiles(["DATABASE_URL", "REDIS_URL"]);
  if (!process.env.REDIS_URL || (!failures && !process.env.DATABASE_URL)) {
    throw new Error("Missing dependency URLs");
  }
  redis = createClient({
    url: process.env.REDIS_URL,
    socket: { connectTimeout: 3500, reconnectStrategy: false },
  });
  redis.on("error", () => {});
  await redis.connect();
  const client = redis.withCommandOptions({ timeout: 3500 });
  if (failures) {
    const prefix = "bull:media-cleanup:";
    const [failed, ids] = await Promise.all([
      client.zCard(prefix + "failed"),
      client.zRange(prefix + "failed", -100, -1),
    ]);
    for (const jobId of ids) {
      const [data, attempts] = await client.hmGet(prefix + jobId, ["data", "attemptsMade"]);
      console.log(JSON.stringify({ jobId, key: JSON.parse(data)?.key, attempts: Number(attempts), status: "unresolved" }));
    }
    console.log(JSON.stringify({ failed, shown: ids.length }));
    if (failed) process.exitCode = 1;
  } else {
    const storage = getS3Service();
    pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 3500 });

    const recoveryPending = async () => {
      for (const queue of mediaQueues) {
        const prefix = `bull:${queue}:`;
        const counts = await Promise.all([
          ...["wait", "active", "paused"].map(state => client.lLen(prefix + state)),
          ...["delayed", "failed"].map(state => client.zCard(prefix + state)),
        ]);
        if (counts.some(Boolean)) return true;
      }
      return false;
    };

    const pendingBefore = await recoveryPending();
    const pages = await Promise.all(["tracks", "covers", "profiles", "albums", "uploads"].map(folder =>
      storage.client.send(new ListObjectsV2Command({
        Bucket: storage.bucket,
        Prefix: `${folder}/${userId}/`,
        MaxKeys: 1000,
      }), { abortSignal: AbortSignal.timeout(10_000) })));
    if (pages.some(page => page.IsTruncated)) throw new Error("Inventory exceeds the dry-run page budget");
    const live = await referencedMediaKeys(
      (text, values) => pool.query({ text, values, query_timeout: 5000 }),
      storage,
    );
    const hold = pendingBefore || await recoveryPending();
    const threshold = Date.now() - 24 * 60 * 60 * 1000;
    const counts = { referenced: 0, held: 0, recent: 0, candidate: 0 };
    const candidates = [];
    for (const object of pages.flatMap(page => page.Contents || [])) {
      const state = mediaReviewState(object, live, hold, threshold);
      counts[state]++;
      if (state === "candidate") candidates.push(object);
    }
    let queued = 0;
    if (execute) {
      if (hold || await recoveryPending()) throw new Error("Media jobs must be resolved before execution");
      if (candidates.length > 100) throw new Error("Execution exceeds the 100-object budget");
      if (candidates.some(({ Key, ETag, Size }) => mediaOwner(Key) !== userId
        || !ETag || !Number.isSafeInteger(Size))) throw new Error("Candidate identity unavailable");
      if (candidates.length) cleanup = getMediaCleanupQueue();
      for (const { Key, ETag, Size, LastModified } of candidates) {
        const job = await enqueueMediaDeletion(Key, threshold + 1, 0, {
          etag: ETag, size: Size, modified: LastModified.getTime(),
        });
        queued++;
        console.log(JSON.stringify({ key: Key, jobId: job.id, status: "queued" }));
      }
    } else {
      for (const { Key } of candidates) console.log(JSON.stringify({ key: Key, status: "candidate" }));
    }
    console.log(JSON.stringify({ dryRun: !execute, recoveryPending: hold, ...counts, queued }));
  }
} catch (error) {
  console.error("Media reconciliation stopped. Any reported job IDs remain queued.", error.name);
  process.exitCode = 1;
} finally {
  if (redis?.isOpen) redis.destroy();
  await Promise.allSettled([cleanup?.close(), pool?.end()]);
}
