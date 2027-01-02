import { getOwnedJobStatus } from "./jobStatus.js";

test.each([
  ["completed", { returnvalue: { id: 12 } }],
  ["failed", { failedReason: "Invalid audio file structure", attemptsMade: 1 }],
])("reads fresh job data when the job became %s after the first read", async (state, terminalFields) => {
  const snapshot = { data: { userId: 7 }, getState: async () => state };
  const finalJob = { ...snapshot, ...terminalFields };
  const queue = { getJob: jest.fn().mockResolvedValueOnce(snapshot).mockResolvedValueOnce(finalJob) };

  await expect(getOwnedJobStatus(queue, "upload-12", 7)).resolves.toEqual({ state, job: finalJob });
  expect(queue.getJob).toHaveBeenCalledTimes(2);
});

test("ignores a job removed before the terminal read", async () => {
  const snapshot = { data: { userId: 7 }, getState: async () => "completed" };
  const queue = { getJob: jest.fn().mockResolvedValueOnce(snapshot).mockResolvedValueOnce(null) };

  await expect(getOwnedJobStatus(queue, "upload-12", 7)).resolves.toBeNull();
});

test("does not expose another user's job", async () => {
  const snapshot = { data: { userId: 8 }, getState: jest.fn() };
  const queue = { getJob: jest.fn().mockResolvedValue(snapshot) };

  await expect(getOwnedJobStatus(queue, "upload-12", 7)).resolves.toBeNull();
  expect(snapshot.getState).not.toHaveBeenCalled();
});
