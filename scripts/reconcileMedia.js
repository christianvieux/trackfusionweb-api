import { ListObjectsV2Command } from "@aws-sdk/client-s3";
import { createClient } from "redis";
import pg from "pg";
import dotenv from "dotenv";
import { mediaReviewState, referencedMediaKeys } from "../services/mediaCleanup.js";
import { getS3Service } from "../services/s3Service.js";
import { loadSecretFiles } from "../utils/secretFiles.js";

const [, , flag, userId, ...extra] = process.argv;
if (flag !== "--user" || !/^[1-9][0-9]{0,9}$/.test(userId || "") || extra.length) {
  console.error("Usage: node scripts/reconcileMedia.js --user <numeric-id> (dry run only)");
  process.exit(1);
}

let redis;
let pool;
try {
  dotenv.config();
  loadSecretFiles(["DATABASE_URL", "REDIS_URL"]);
  const storage = getS3Service();
  redis = createClient({
    url: process.env.REDIS_URL,
    socket: { connectTimeout: 3500, reconnectStrategy: false },
  });
  if (!process.env.DATABASE_URL || !process.env.REDIS_URL) throw new Error("Missing dependency URLs");
  pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 3500 });
  redis.on("error", () => {});
  await redis.connect();

  const recoveryPending = async () => {
    const client = redis.withCommandOptions({ timeout: 3500 });
    const queues = ["file-processing", "profile-picture-processing", "audio-analysis"];
    for (const queue of queues) {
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
  for (const object of pages.flatMap(page => page.Contents || [])) {
    const state = mediaReviewState(object, live, hold, threshold);
    counts[state]++;
    if (state === "candidate") console.log(JSON.stringify({ key: object.Key, status: state }));
  }
  console.log(JSON.stringify({ dryRun: true, recoveryPending: hold, ...counts }));
} catch (error) {
  console.error("Media reconciliation stopped without changing storage.", error.name);
  process.exitCode = 1;
} finally {
  if (redis?.isOpen) redis.destroy();
  await pool?.end();
}
