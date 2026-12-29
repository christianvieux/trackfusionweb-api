import { spawnSync } from "node:child_process";
import { constants } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readdir, rm, statfs } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

let directory;
let lock;

export async function prepareAnalysisScratch(base) {
  if (!base) return;
  directory = join(base, "trackfusion-analysis");
  await mkdir(directory, { mode: 0o700, recursive: true });
  const info = await lstat(directory);
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077)) {
    throw new Error("Analysis scratch must be a private directory owned by the API user");
  }

  // flock locks the inherited open file description. The lock survives the
  // helper's exit and is released when the API and any analyzer have exited.
  lock = await open(join(directory, ".lock"), constants.O_CREAT | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
  const result = spawnSync("flock", ["-n", "3"], { stdio: ["ignore", "ignore", "ignore", lock.fd] });
  if (result.status !== 0) {
    await lock.close();
    lock = undefined;
    throw new Error("Analysis scratch requires flock and exclusive access");
  }

  for (const name of await readdir(directory)) {
    if (/^job-[A-Za-z0-9]{6}$/.test(name)) {
      await rm(join(directory, name), { recursive: true, force: true });
    }
  }
}

export function createAnalysisWorkspace() {
  return mkdtemp(join(directory ?? tmpdir(), "job-"));
}

export function analysisScratchLockFd() {
  return lock?.fd;
}

export async function requireScratchSpace(workspace, bytes) {
  const { bavail, bsize } = await statfs(workspace);
  if (bavail * bsize < bytes) {
    throw Object.assign(new Error("Analysis workspace is full"), { code: "ENOSPC" });
  }
}
