import { request } from "node:http";
import { once } from "node:events";
import { drainApplication, listenForShutdownChecks, shutdownSocketPath } from "./lifecycle.js";

test("drains HTTP and all active queues before closing queue clients and shared dependencies", async () => {
  const events = [];
  let finishHttp;
  let finishWorker;
  const server = {
    listening: true,
    close(callback) {
      events.push("http");
      finishHttp = callback;
    },
  };
  const queue = {
    pause(local) {
      expect(local).toBe(true);
      events.push("pause");
      return new Promise((resolve) => { finishWorker = resolve; });
    },
    close() { events.push("queue"); },
  };
  const drained = drainApplication({
    server,
    queues: [queue],
    redisClient: { quit: () => events.push("redis") },
    databasePool: { end: () => events.push("postgres") },
  });
  expect(events).toEqual(["http", "pause"]);
  finishHttp();
  await Promise.resolve();
  expect(events).toEqual(["http", "pause"]);
  finishWorker();
  await drained;
  expect(events).toEqual(["http", "pause", "queue", "redis", "postgres"]);
});

test("reports idle, busy and unknown via the private socket", async () => {
  const responses = jest.fn()
    .mockResolvedValueOnce([[null, 0], [null, 0], [null, 0], [null, 0]])
    .mockResolvedValueOnce([[null, 0], [null, 0], [null, 0], [null, 1]])
    .mockResolvedValueOnce([[new Error("Redis command failed"), null]]);
  const multi = {
    llen: () => multi,
    zcard: () => multi,
    exec: responses,
  };
  const instance = `test-${process.pid}`;
  const queue = { client: { multi: () => multi }, toKey: (name) => name };
  const server = await listenForShutdownChecks(instance, [queue], () => false);
  function status() {
    return new Promise((resolve, reject) => {
      const req = request({ socketPath: shutdownSocketPath(instance) }, (res) => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on("error", reject).end();
    });
  }

  try {
    await expect(status()).resolves.toBe(200);
    await expect(status()).resolves.toBe(409);
    await expect(status()).resolves.toBe(503);
  } finally {
    server.close();
    await once(server, "close");
  }
});
