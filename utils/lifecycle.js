import { createServer } from "node:http";
import { chmod, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

export function createReadinessCheck(probe) {
  let result;
  let checkedAt = 0;
  let checking = false;

  return () => {
    const now = Date.now();
    if (!checking && (!result || now - checkedAt >= 1000)) {
      checkedAt = now;
      checking = true;
      result = new Promise((resolve) => {
        // Redis can leave a command pending on a stalled socket. Bound the
        // HTTP response and share the pending probe until the socket recovers.
        const deadline = setTimeout(() => resolve(false), 1500);
        probe()
          .then(resolve, () => resolve(false))
          .finally(() => {
            clearTimeout(deadline);
            checking = false;
          });
      });
    }
    return result;
  };
}

// The hook uses a local socket so reconciliation checks have no public route
// and can use the live worker connections without starting a second worker.
export function shutdownSocketPath(port) {
  return join(tmpdir(), `trackfusionweb-${port}.sock`);
}

export async function listenForShutdownChecks(port, queues, isStopping) {
  const pathname = shutdownSocketPath(port);
  const server = createServer(async (_req, res) => {
    try {
      const snapshots = await Promise.all(queues.map((queue) =>
        queue.client.multi()
          .llen(queue.toKey("active"))
          .llen(queue.toKey("wait"))
          .llen(queue.toKey("paused"))
          .zcard(queue.toKey("delayed"))
          .exec(),
      ));
      const counts = snapshots.flat();
      if (counts.some(([error, count]) => error || !Number.isSafeInteger(count))) {
        return res.writeHead(503).end();
      }
      const busy = isStopping() || counts.some(([, count]) => count > 0);
      res.writeHead(busy ? 409 : 200).end();
    } catch {
      res.writeHead(503).end();
    }
  });

  // This endpoint is opt-in and uses a per-instance scratch directory.
  await rm(pathname, { force: true });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(pathname, resolve);
  });
  await chmod(pathname, 0o600);
  return server;
}

export async function drainApplication({ server, checkServer, queues, redisClient, databasePool }) {
  function closeServer(listener) {
    if (!listener?.listening) return;
    return new Promise((resolve, reject) => {
      listener.close((error) => error ? reject(error) : resolve());
    });
  }

  // Local pause prevents further claims while keeping queue producers alive.
  // In-flight requests and workers can still enqueue work for the next start.
  const drained = await Promise.allSettled([
    closeServer(server),
    closeServer(checkServer),
    ...queues.map((queue) => queue.pause(true)),
  ]);
  if (drained.some(({ status }) => status === "rejected")) {
    throw new Error("A resource failed to drain");
  }
  const closed = await Promise.allSettled(queues.map((queue) => queue.close()));
  const disconnected = await Promise.allSettled([redisClient.quit(), databasePool.end()]);
  if ([...closed, ...disconnected].some(({ status }) => status === "rejected")) {
    throw new Error("A resource failed to close");
  }
}
