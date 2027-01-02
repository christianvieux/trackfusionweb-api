const mockQueryToDatabase = jest.fn();
const mockAuthorizeTrackArtworkList = jest.fn(async (tracks) => tracks);

jest.mock("./dbService.js", () => ({
  queryToDatabase: (...args) => mockQueryToDatabase(...args),
}));
jest.mock("./mediaUrlService.js", () => ({
  authorizeTrackArtworkList: (...args) => mockAuthorizeTrackArtworkList(...args),
}));

import { decodeTrackCursor, encodeTrackCursor } from "../utils/trackPagination.js";
import {
  getTrackCollection,
  getTrackCollectionPage,
} from "./trackCollectionService.js";

beforeEach(() => {
  jest.clearAllMocks();
});

test("returns a bounded public page with creator data and a stable cursor", async () => {
  const rows = [
    {
      id: 3,
      created_at: new Date("2026-01-03T00:00:00.000Z"),
      creator: { id: 7, username: "creator", avatar: null },
    },
    {
      id: 2,
      created_at: new Date("2026-01-02T00:00:00.000Z"),
      creator: { id: 7, username: "creator", avatar: null },
    },
    {
      id: 1,
      created_at: new Date("2026-01-01T00:00:00.000Z"),
      creator: { id: 8, username: "second", avatar: { shape: "circle" } },
    },
  ];
  mockQueryToDatabase.mockResolvedValue({ rows });

  const page = await getTrackCollectionPage({ scope: "public", limit: 2 });

  expect(page.tracks).toEqual(rows.slice(0, 2));
  expect(page.pageInfo).toEqual({
    limit: 2,
    hasNextPage: true,
    nextCursor: expect.any(String),
  });
  expect(decodeTrackCursor(page.pageInfo.nextCursor)).toEqual({
    createdAt: "2026-01-02T00:00:00.000Z",
    id: 2,
  });
  expect(mockQueryToDatabase.mock.calls[0][0]).toContain("NOT tracks.is_private");
  expect(mockQueryToDatabase.mock.calls[0][0]).toContain("json_build_object");
  expect(mockQueryToDatabase.mock.calls[0][0]).not.toContain("total_count");
  expect(mockQueryToDatabase.mock.calls[0][1]).toEqual([3]);
});

test("uses the cursor boundary and authenticated owner for later pages", async () => {
  mockQueryToDatabase.mockResolvedValue({ rows: [] });
  const cursor = encodeTrackCursor({
    id: 42,
    created_at: "2026-01-02T00:00:00.000Z",
  });

  const page = await getTrackCollectionPage({
    scope: "owned",
    userId: 9,
    limit: 24,
    cursor,
  });

  expect(page).toEqual({
    tracks: [],
    pageInfo: { limit: 24, hasNextPage: false, nextCursor: null },
  });
  expect(mockQueryToDatabase.mock.calls[0][0]).toContain("tracks.creator_id = $1");
  expect(mockQueryToDatabase.mock.calls[0][0]).toContain("(tracks.created_at, tracks.id) < ($2, $3)");
  expect(mockQueryToDatabase.mock.calls[0][1]).toEqual([
    9,
    "2026-01-02T00:00:00.000Z",
    42,
    25,
  ]);
});

test("scopes favorite pages to the authenticated user", async () => {
  mockQueryToDatabase.mockResolvedValue({ rows: [] });

  await getTrackCollectionPage({ scope: "favorites", userId: 12, limit: 10 });

  expect(mockQueryToDatabase.mock.calls[0][0]).toContain("favorite.user_id = $1");
  expect(mockQueryToDatabase.mock.calls[0][1]).toEqual([12, 11]);
});

test("reads a numbered page and its totals together without exposing count fields on tracks", async () => {
  const rows = [
    {
      id: 8,
      created_at: new Date("2026-01-08T00:00:00.000Z"),
      creator: { id: 4, username: "creator", avatar: null },
    },
  ];
  mockQueryToDatabase.mockResolvedValueOnce({ rows: [{ ...rows[0], total_count: "13" }] });

  const result = await getTrackCollectionPage({
    scope: "public",
    limit: 6,
    page: 3,
  });

  expect(result).toEqual({
    tracks: rows,
    pageInfo: {
      limit: 6,
      hasNextPage: false,
      nextCursor: null,
      page: 3,
      totalCount: 13,
      totalPages: 3,
    },
  });
  expect(mockQueryToDatabase).toHaveBeenCalledTimes(1);
  const [sql, values] = mockQueryToDatabase.mock.calls[0];
  expect(sql).toContain("COUNT(*) AS total_count FROM matching");
  expect(sql).toContain("OFFSET $2");
  expect(values).toEqual([7, 12]);
});

test.each([
  { page: 1, totalCount: 0, totalPages: 1 },
  { page: 4, totalCount: 13, totalPages: 3 },
])("keeps totals without returning a placeholder on empty page $page", async (expected) => {
  mockQueryToDatabase.mockResolvedValueOnce({
    rows: [{ id: null, total_count: String(expected.totalCount) }],
  });

  const result = await getTrackCollectionPage({
    scope: "public-favorites",
    userId: 12,
    limit: 6,
    page: expected.page,
  });

  expect(result).toEqual({
    tracks: [],
    pageInfo: { ...expected, limit: 6, hasNextPage: false, nextCursor: null },
  });
  expect(mockAuthorizeTrackArtworkList).toHaveBeenCalledWith([]);
  expect(mockQueryToDatabase).toHaveBeenCalledTimes(1);
  const [sql] = mockQueryToDatabase.mock.calls[0];
  expect(sql).toContain("favorite.user_id = $1");
  expect(sql).toContain("NOT tracks.is_private");
  expect(sql).not.toContain("OR tracks.creator_id");
});

test.each([
  { limit: 0, cursor: null },
  { limit: 101, cursor: null },
  { limit: 10, page: 0 },
  { limit: 10, cursor: "not-a-cursor" },
])("rejects invalid page boundaries %#", async (options) => {
  await expect(
    getTrackCollectionPage({ scope: "public", ...options }),
  ).rejects.toThrow();
  expect(mockQueryToDatabase).not.toHaveBeenCalled();
});

test("a cursor preserves the database timestamp without exposing an extra track field", async () => {
  const cursor_timestamp = "2026-01-01T00:00:00.123456Z";
  const track = { id: 4, created_at: new Date(cursor_timestamp) };
  mockQueryToDatabase.mockResolvedValue({ rows: [{ ...track, cursor_timestamp }, { id: 3 }] });

  const page = await getTrackCollectionPage({ scope: "public", limit: 1 });

  expect(page.tracks).toEqual([track]);
  expect(decodeTrackCursor(page.pageInfo.nextCursor)).toEqual({ createdAt: cursor_timestamp, id: 4 });
});

test.each(["favorites", "public-favorites"])("applies the same visibility to %s lists and pages", async scope => {
  mockQueryToDatabase.mockResolvedValue({ rows: [] });
  await getTrackCollection(scope, 42);
  await getTrackCollectionPage({ scope, userId: 42 });
  for (const [sql, values] of mockQueryToDatabase.mock.calls) {
    expect(sql).toContain("NOT tracks.is_private");
    expect(sql.includes("OR tracks.creator_id = $1")).toBe(scope === "favorites");
    expect(values[0]).toBe(42);
  }
});
