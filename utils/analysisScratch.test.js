import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const moduleUrl = pathToFileURL(join(process.cwd(), "utils/analysisScratch.js")).href;
const program = `
  import { prepareAnalysisScratch } from ${JSON.stringify(moduleUrl)};
  await prepareAnalysisScratch(process.argv[1]);
  console.log("locked");
  if (process.argv[2]) process.stdin.resume();
`;

const testFlock = process.platform === "linux" ? test : test.skip;
testFlock("recovers abandoned job directories only with an exclusive scratch lock", async () => {
  const base = await mkdtemp(join(tmpdir(), "analysis-scratch-test-"));
  const scratch = join(base, "trackfusion-analysis");
  let holder;
  try {
    await mkdir(scratch, { mode: 0o700 });
    await mkdir(join(scratch, "job-A1b2C3"));
    await writeFile(join(scratch, "keep"), "other data");
    holder = spawn(process.execPath, ["--input-type=module", "-e", program, base, "hold"], {
      stdio: ["pipe", "pipe", "inherit"],
    });
    const [message] = await Promise.race([
      once(holder.stdout, "data"),
      once(holder, "exit").then(() => { throw new Error("Scratch lock process exited early"); }),
    ]);
    expect(String(message)).toContain("locked");
    expect(await readdir(scratch)).toEqual([".lock", "keep"]);

    await mkdir(join(scratch, "job-D4e5F6"));
    const contender = spawnSync(process.execPath, ["--input-type=module", "-e", program, base]);
    expect(contender.status).toBe(1);
    expect(await readdir(scratch)).toContain("job-D4e5F6");

    const stopped = once(holder, "exit");
    holder.kill("SIGKILL");
    await stopped;
    const replacement = spawnSync(process.execPath, ["--input-type=module", "-e", program, base]);
    expect(replacement.status).toBe(0);
    expect(await readdir(scratch)).toEqual([".lock", "keep"]);
  } finally {
    holder?.kill();
    await rm(base, { recursive: true, force: true });
  }
});
