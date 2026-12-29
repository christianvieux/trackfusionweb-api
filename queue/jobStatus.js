export function userOwnsJob(job, userId) {
  return job && String(job.data.userId) === String(userId);
}

export async function getOwnedJobStatus(queue, jobId, userId) {
  let job = await queue.getJob(jobId);
  if (!userOwnsJob(job, userId)) return null;

  const state = await job.getState();
  if (state === "completed" || state === "failed") {
    // Bull reads state and job data separately. The first job snapshot may
    // predate a terminal transition, so read its result or failure again.
    job = await queue.getJob(jobId);
    if (!userOwnsJob(job, userId)) return null;
  }
  return { job, state };
}
