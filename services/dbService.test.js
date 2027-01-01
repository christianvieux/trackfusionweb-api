import pool, { withTransaction } from "./dbService.js";

jest.mock("pg", () => ({
  Pool: jest.fn(() => ({ on: jest.fn(), connect: jest.fn() })),
}));

test.each(["commit", "rollback", "rollback failure"])("releases the transaction client once after %s", async outcome => {
  const failure = new Error("original error");
  const rollbackError = new Error("connection lost");
  const client = {
    query: jest.fn(async text => {
      if (text === "ROLLBACK" && outcome === "rollback failure") throw rollbackError;
    }),
    release: jest.fn(),
  };
  pool.connect.mockResolvedValueOnce(client);
  const result = withTransaction(async query => {
    await query("SELECT $1", [42]);
    if (outcome !== "commit") throw failure;
    return 42;
  });

  if (outcome === "commit") await expect(result).resolves.toBe(42);
  else await expect(result).rejects.toBe(failure);
  expect(client.query.mock.calls).toEqual([
    ["BEGIN"], ["SELECT $1", [42]], [outcome === "commit" ? "COMMIT" : "ROLLBACK"],
  ]);
  expect(client.release).toHaveBeenCalledTimes(1);
  expect(client.release).toHaveBeenCalledWith(outcome === "rollback failure" ? rollbackError : undefined);
});
