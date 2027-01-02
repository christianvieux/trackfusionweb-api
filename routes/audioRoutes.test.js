import express from "express";
import { once } from "node:events";
import audioRoutes from "./audioRoutes.js";
import { audioConversionQueue } from "../queue/audioConversionQueue.js";
import { audioAnalysisQueue } from "../queue/audioAnalysisQueue.js";

jest.mock("../queue/audioConversionQueue.js", () => ({
  audioConversionQueue: { getJob: jest.fn() },
}));
jest.mock("../queue/audioAnalysisQueue.js", () => ({
  audioAnalysisQueue: { getJob: jest.fn() },
}));
jest.mock("../middlewares/authMiddleware.js", () => ({
  authenticateToken: (req, res, next) => {
    req.user = { id: 7 };
    next();
  },
}));

let server;
let base;
beforeAll(async () => {
  server = express().use(audioRoutes).listen(0, "127.0.0.1");
  await once(server, "listening");
  base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => new Promise(resolve => server.close(resolve)));

test.each(["result", "download"])("%s handles queue failures and rejects another user's job", async route => {
  audioConversionQueue.getJob.mockRejectedValueOnce(new Error("Redis failure"))
    .mockResolvedValueOnce({ data: { userId: 8 } });
  const url = base + "/" + route + "/123";
  expect((await fetch(url)).status).toBe(503);
  expect((await fetch(url)).status).toBe(404);
});

test.each(["failed", "completed"])("a %s analysis never returns internal retry errors", async state => {
  const job = {
    id: "123", data: { userId: 7 }, failedReason: "private storage path",
    getState: async () => state,
    returnvalue: state === "completed" ? { bpm: 120, key: "C major" } : null,
  };
  audioAnalysisQueue.getJob.mockResolvedValue(job);
  const response = await fetch(base + "/analysis-status/123");
  const body = await response.json();
  expect(body.state).toBe(state);
  expect(body.result).toEqual(job.returnvalue);
  expect(JSON.stringify(body)).not.toContain("private");
  expect(Boolean(body.error)).toBe(state === "failed");
});
