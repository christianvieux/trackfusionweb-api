import { errorHandler } from "./errorHandler.js";

afterEach(() => jest.restoreAllMocks());

test("neither logs nor echoes malformed input or the reset token in the URL", () => {
  const log = jest.spyOn(console, "error").mockImplementation(() => {});
  const req = { referenceId: "req_1", method: "POST", path: "/reset-password/private-token" };
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  errorHandler({ status: 400, type: "entity.parse.failed", message: "Unexpected private-input" }, req, res);

  expect(res.status).toHaveBeenCalledWith(400);
  expect(res.json).toHaveBeenCalledWith({
    referenceId: "req_1",
    error: { code: "REQUEST_FAILED", referenceId: "req_1", message: "Invalid request body." },
  });
  expect(JSON.stringify(log.mock.calls)).not.toContain("private");
});

test("delegates errors after a response has started", () => {
  const next = jest.fn();
  const error = new Error("write failed");
  errorHandler(error, {}, { headersSent: true }, next);
  expect(next).toHaveBeenCalledWith(error);
});
