import { encodeTrackCursor, validateTrackPagination } from "./trackPagination.js";

test("applies a conservative default page size", () => {
  expect(validateTrackPagination({}).value).toEqual({ limit: 24 });
});

test("accepts a valid stable cursor and bounded limit", () => {
  const cursor = encodeTrackCursor({
    id: 7,
    created_at: "2026-01-01T00:00:00.000Z",
  });

  expect(validateTrackPagination({ cursor, limit: "50" })).toEqual({
    value: { cursor: { id: 7, createdAt: "2026-01-01T00:00:00.000Z" }, limit: 50 },
  });
});

test("accepts a positive numbered page", () => {
  expect(validateTrackPagination({ page: "3", limit: "6" })).toEqual({
    value: { page: 3, limit: 6 },
  });
});

test.each([
  { limit: 0 },
  { limit: 101 },
  { page: 0 },
  { page: 2 ** 53 - 1 },
  { cursor: encodeTrackCursor({ id: 2 ** 32, created_at: new Date() }) },
  { cursor: "invalid" },
  {
    page: 2,
    cursor: encodeTrackCursor({
      id: 7,
      created_at: "2026-01-01T00:00:00.000Z",
    }),
  },
])("rejects invalid pagination input %#", (query) => {
  expect(validateTrackPagination(query).error).toBeDefined();
});

test.each([
  "2026-02-31T00:00:00.000000Z",
  "2025-02-29T00:00:00.000Z",
  "0000-01-01T00:00:00.000Z",
])("rejects a timestamp PostgreSQL cannot use in a cursor (%s)", createdAt => {
  const cursor = Buffer.from(JSON.stringify({ createdAt, id: 1 })).toString("base64url");
  expect(validateTrackPagination({ cursor }).error).toBeDefined();
});
