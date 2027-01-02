import { avatarJsonSql } from "./avatarService.js";
import { queryToDatabase } from "./dbService.js";
import { authorizeTrackArtworkList } from "./mediaUrlService.js";
import { encodeTrackCursor, validateTrackPagination } from "../utils/trackPagination.js";

function isFavoritesScope(scope) {
  return scope === "favorites" || scope === "public-favorites";
}

function buildScope(scope, userId, values) {
  if (scope === "public") return "NOT tracks.is_private";

  if (!Number.isInteger(Number(userId)) || Number(userId) < 1) {
    throw new Error("A valid user ID is required");
  }

  values.push(Number(userId));
  const userParameter = `$${values.length}`;

  if (scope === "owned") return `tracks.creator_id = ${userParameter}`;
  if (scope === "public-owned") {
    return `tracks.creator_id = ${userParameter} AND NOT tracks.is_private`;
  }
  if (isFavoritesScope(scope)) {
    const visible = scope === "favorites"
      ? `(NOT tracks.is_private OR tracks.creator_id = ${userParameter})`
      : "NOT tracks.is_private";
    return `${visible} AND EXISTS (
      SELECT 1
        FROM track_interactions favorite
       WHERE favorite.track_id = tracks.id
         AND favorite.user_id = ${userParameter}
         AND favorite.interaction_type = 'like'
    )`;
  }

  throw new Error("Unsupported track collection scope");
}

// Preserve the original array response for callers that do not request a page.
export async function getTrackCollection(scope, userId) {
  const values = [];
  const condition = buildScope(scope, userId, values);
  const { rows } = await queryToDatabase(
    `SELECT tracks.*,
            (SELECT COUNT(*) FROM track_interactions
              WHERE track_id = tracks.id AND interaction_type = 'like') AS favorites_count
       FROM tracks
      WHERE ${condition}`,
    values,
  );
  return authorizeTrackArtworkList(rows);
}

export async function getTrackCollectionPage({ scope, userId, ...pagination }) {
  const { value: pageOptions, error } = validateTrackPagination(pagination);
  if (error) throw error;
  const { limit: pageSize, page: pageNumber } = pageOptions;

  const { rows, totalCount } = await fetchPageRows(scope, userId, pageOptions);
  const hasNextPage = rows.length > pageSize;
  const pageRows = rows.slice(0, pageSize);
  // The pg Date parser truncates microseconds. Keep the exact database
  // boundary in the opaque cursor without adding fields to the response.
  const tracks = await authorizeTrackArtworkList(
    pageRows.map(({ cursor_timestamp, total_count, ...track }) => track),
  );

  const pageInfo = {
    limit: pageSize,
    hasNextPage,
    nextCursor: hasNextPage ? encodeTrackCursor(pageRows.at(-1)) : null,
  };

  if (pageNumber) {
    pageInfo.page = pageNumber;
    pageInfo.totalCount = totalCount;
    pageInfo.totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  }

  return {
    tracks,
    pageInfo,
  };
}

async function fetchPageRows(scope, userId, pagination) {
  const { limit: pageSize, cursor: decodedCursor, page: pageNumber } = pagination;
  const values = [];
  const conditions = [buildScope(scope, userId, values)];
  if (decodedCursor) {
    values.push(decodedCursor.createdAt, decodedCursor.id);
    const createdAtParameter = `$${values.length - 1}`;
    const idParameter = `$${values.length}`;
    // Match the index order so PostgreSQL can seek straight to the cursor,
    // including the ID boundary for tracks created at the same instant.
    conditions.push(`(tracks.created_at, tracks.id) < (${createdAtParameter}, ${idParameter})`);
  }

  // The extra row tells clients whether another page exists.
  values.push(pageSize + 1);
  const limitParameter = `$${values.length}`;
  let offsetClause = "";
  if (pageNumber > 1) {
    values.push((pageNumber - 1) * pageSize);
    offsetClause = `OFFSET $${values.length}`;
  }

  // Numbered favorites reuse the same visibility and interaction checks
  // for the count and the page. Keep only the sort keys in that result.
  // Other scopes can use separate index scans for the count and the page.
  const shareFavorites = pageNumber && isFavoritesScope(scope);
  // The public index also covers both sort keys, so deep offsets can
  // skip earlier public tracks without reading their full rows.
  const pageById = shareFavorites || (scope === "public" && pageNumber > 1);
  const pageSource = pageById
    ? "page_window JOIN tracks AS page ON page.id = page_window.id"
    : "page_window AS page";

  // Keep the exact count in the same snapshot, even when the requested
  // page is empty. Cursor requests never need to count the collection.
  const totalsJoin = pageNumber
    ? "RIGHT JOIN (SELECT COUNT(*) AS total_count FROM matching) totals ON TRUE"
    : "";

  // Materialize the page first so PostgreSQL only looks up creators and
  // counts favorites for this window, even on a large collection.
  const { rows } = await queryToDatabase(
    `WITH matching AS ${shareFavorites ? "MATERIALIZED" : "NOT MATERIALIZED"} (
       SELECT ${pageById ? "tracks.id, tracks.created_at" : "tracks.*"}
         FROM tracks
        WHERE ${conditions.join(" AND ")}
     ), page_window AS MATERIALIZED (
       SELECT * FROM matching
        ORDER BY created_at DESC, id DESC
        LIMIT ${limitParameter}
        ${offsetClause}
     )
     SELECT page.*,
            ${pageNumber ? "totals.total_count," : ""}
            to_char(page.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_timestamp,
            favorite_counts.favorites_count,
            json_build_object(
              'id', creators.id,
              'username', creators.username,
              'avatar', ${avatarJsonSql}
            ) AS creator
       FROM ${pageSource}
       JOIN users creators ON creators.id = page.creator_id
       LEFT JOIN user_avatars
         ON user_avatars.user_id = creators.id
       LEFT JOIN LATERAL (
         SELECT COUNT(*) AS favorites_count
           FROM track_interactions interaction
          WHERE interaction.track_id = page.id
            AND interaction.interaction_type = 'like'
       ) favorite_counts ON TRUE
       ${totalsJoin}
      ORDER BY page.created_at DESC, page.id DESC`,
    values,
  );
  if (!pageNumber) return { rows };
  // Only the totals side of the join matched for an out-of-range page.
  return {
    rows: rows[0].id === null ? [] : rows,
    totalCount: Number(rows[0].total_count),
  };
}
