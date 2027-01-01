import { hasMediaRecovery } from "./mediaCleanupQueue.js";
import { ACTIVE_JOB_RETENTION } from "./jobRetention.js";

const key = "uploads/7/song.wav";
const upload = { userId: 7, trackUrl: { key } };
const permanent = { ...upload, failure: { permanent: true } };

function fixture(failed, active = []) {
  const snapshot = {
    lrange: jest.fn(),
    zrange: jest.fn(),
    exec: async () => [[], active, [], [], failed].map(ids => [null, ids]),
  };
  const pipeline = jest.fn(() => {
    const responses = [];
    return {
      hget: id => responses.push([null, JSON.stringify(id)]),
      exec: async () => responses,
    };
  });
  const queue = { name: "file-processing", client: { multi: () => snapshot, pipeline }, toKey: name => name };
  return { check: () => hasMediaRecovery([queue], {}, "7", key), pipeline, queue };
}

test("retained permanent failures do not block unrelated cleanup", async () => {
  const { check, pipeline } = fixture(Array(101).fill(permanent));
  await expect(check()).resolves.toBe(false);
  expect(pipeline).toHaveBeenCalledTimes(2);
});

test("a recoverable job beyond the first batch still protects staging", async () => {
  const { check } = fixture([...Array(100).fill(permanent), upload]);
  await expect(check()).resolves.toBe(true);
});

test("active work remains protected even with a previous failure on record", async () => {
  await expect(fixture([], [permanent]).check()).resolves.toBe(true);
});

test("missing job data and oversized snapshots defer deletion", async () => {
  await expect(fixture([undefined]).check()).rejects.toThrow(/unavailable/);
  await expect(fixture(Array(ACTIVE_JOB_RETENTION.removeOnFail.count + 1).fill(permanent)).check())
    .rejects.toThrow(/budget/);
});

test("a track awaiting recovery protects its normalized cover", async () => {
  const { queue } = fixture(["job-42"]);
  queue.client.pipeline.mockReturnValue({
    hget: jest.fn(),
    exec: async () => [[null, JSON.stringify(upload)]],
  });
  const storage = { finalUploadKey: () => "tracks/7/song.wav" };

  await expect(hasMediaRecovery([queue], storage, "7", "covers/7/job-42-cover.webp"))
    .resolves.toBe(true);
  await expect(hasMediaRecovery([queue], storage, "7", "covers/7/other-cover.webp"))
    .resolves.toBe(false);
});
