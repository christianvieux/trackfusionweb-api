import Queue from "bull";

export function createQueue(name) {
  const url = process.env.REDIS_URL;
  // Bull's URL parser ignores the rediss scheme. Set TLS explicitly for all
  // three Bull connections and keep certificate and hostname verification.
  const redis = /^rediss:/i.test(url)
    ? { tls: { servername: new URL(url).hostname, rejectUnauthorized: true } }
    : undefined;
  const queue = new Queue(name, url, { redis });
  queue.on("error", () => console.error(`Redis connection error for queue ${name}`));
  return queue;
}
