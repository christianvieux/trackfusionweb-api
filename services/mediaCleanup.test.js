import { deleteIfUnreferenced, mediaReviewState } from "./mediaCleanup.js";
import { deleteTrack } from "./trackService.js";
import { queryToDatabase } from "./dbService.js";
import { enqueueMediaDeletion } from "../queue/mediaCleanupQueue.js";

jest.mock("./dbService.js", () => {
  const query = jest.fn();
  return { queryToDatabase: query, withTransaction: callback => callback(query) };
});
jest.mock("../queue/mediaCleanupQueue.js", () => ({ enqueueMediaDeletion: jest.fn() }));
jest.mock("./s3Service.js", () => ({
  s3Service: { getMetadata: jest.fn().mockRejectedValue(new Error("HEAD unavailable")) },
}));

const key = "tracks/7/demo.wav";
const observed = { exists: true, etag: '"fixture"', lastModified: new Date(1000), contentLength: 7 };

function fixture() {
  const job = { data: { key, observedBefore: 2000 } };
  job.update = jest.fn(async data => { job.data = data; });
  const storage = {
    getMetadata: jest.fn().mockResolvedValue(observed),
    getKeyFromPublicUrl: value => value.replace("https://fixture.test/", ""),
    deleteFile: jest.fn(),
  };
  const query = jest.fn().mockResolvedValue({ rows: [] });
  const hasRecovery = jest.fn().mockResolvedValue(false);
  const run = () => deleteIfUnreferenced(job, { storage, query, hasRecovery });
  return { job, storage, query, hasRecovery, run };
}

beforeEach(() => jest.clearAllMocks());

test("persists identity before a failed delete and retries with the same conditional request", async () => {
  const { run, job, storage } = fixture();
  storage.deleteFile.mockRejectedValueOnce(new Error("fixture storage unavailable"));
  await expect(run()).rejects.toThrow("fixture storage unavailable");
  expect(job.data.identity).toEqual({ etag: '"fixture"', modified: 1000, size: 7, version: null });
  job.data = JSON.parse(JSON.stringify(job.data)); // Worker restart reloads the Bull payload.
  await expect(run()).resolves.toBe("deleted");
  expect(storage.deleteFile.mock.calls).toEqual([[key, undefined, '"fixture"'], [key, undefined, '"fixture"']]);
});

test("retains a reused key after retry, even when its ETag is unchanged", async () => {
  const { run, storage } = fixture();
  storage.deleteFile.mockRejectedValueOnce(new Error("fixture failure"));
  await expect(run()).rejects.toThrow("fixture failure");
  storage.getMetadata.mockResolvedValueOnce({ ...observed, lastModified: new Date(1500) });
  await expect(run()).resolves.toBe("replaced");
  expect(storage.deleteFile).toHaveBeenCalledTimes(1);
});

test("leaves shared references and recoverable uploads alone", async () => {
  const { run, storage, query, hasRecovery } = fixture();
  query.mockResolvedValueOnce({ rows: [{ reference: "https://fixture.test/" + key }] });
  await expect(run()).resolves.toBe("referenced");
  hasRecovery.mockResolvedValueOnce(true);
  await expect(run()).rejects.toThrow("Recoverable media");
  expect(storage.deleteFile).not.toHaveBeenCalled();
});

test("does not delete an object replaced between inspection and the conditional request", async () => {
  const { run, storage } = fixture();
  const conflict = { $metadata: { httpStatusCode: 412 } };
  storage.deleteFile.mockRejectedValueOnce(new Error("conditional failure", { cause: conflict }));
  await expect(run()).resolves.toBe("replaced");
});

test("uses the reviewed listing identity before an explicitly queued cleanup", async () => {
  const { run, job, storage } = fixture();
  job.data.listed = { etag: '"old"', modified: 1000, size: 7 };
  await expect(run()).resolves.toBe("replaced");
  expect(storage.deleteFile).not.toHaveBeenCalled();
});

test("queues cleanup as part of removing an owned track and propagates queue admission failure", async () => {
  queryToDatabase.mockResolvedValueOnce({}).mockResolvedValueOnce({ rows: [{ url: key }] });
  enqueueMediaDeletion.mockRejectedValueOnce(new Error("queue unavailable"));
  await expect(deleteTrack(12, 7)).rejects.toThrow("queue unavailable");
  expect(queryToDatabase).toHaveBeenNthCalledWith(2,
    "DELETE FROM tracks WHERE id = $1 AND creator_id = $2 RETURNING *", [12, 7]);
  expect(enqueueMediaDeletion).toHaveBeenCalledWith(key, expect.any(Number), 60_000, undefined, undefined);
});

test("only old unreferenced objects are reconciliation candidates when recovery is clear", () => {
  const old = { Key: "uploads/7/staged.wav", LastModified: new Date(1000) };
  const empty = new Set();
  expect(mediaReviewState(old, empty, false, 2000)).toBe("candidate");
  expect(mediaReviewState(old, empty, true, 2000)).toBe("held");
  expect(mediaReviewState(old, new Set([old.Key]), false, 2000)).toBe("referenced");
  expect(mediaReviewState({ ...old, LastModified: new Date(3000) }, empty, false, 2000)).toBe("recent");
});

test("a newer version with the same timestamp, size and ETag survives a retry", async () => {
  const { run, job, storage } = fixture();
  job.data.identity = { etag: observed.etag, modified: 1000, size: 7, version: "original" };
  storage.getMetadata.mockResolvedValueOnce({ ...observed, versionId: "new" });

  await expect(run()).resolves.toBe("replaced");
  expect(storage.deleteFile).not.toHaveBeenCalled();
});
