#!/usr/local/bin/node
import { request } from "node:http";
import { join } from "node:path";
import { tmpdir } from "node:os";

const port = process.env.PORT || "8081";
const check = request({
  socketPath: join(tmpdir(), `trackfusionweb-${port}.sock`),
  signal: AbortSignal.timeout(3000),
}, (response) => {
  response.resume();
  process.exitCode = response.statusCode === 200 ? 0 : response.statusCode === 409 ? 10 : 1;
});
check.on("error", () => { process.exitCode = 1; });
check.end();
