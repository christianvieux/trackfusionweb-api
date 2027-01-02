import Joi from "joi";
import { databaseId } from "./validationsUtils.js";

const DEFAULT_PAGE_SIZE = 24;
const MAX_PAGE_SIZE = 100;

export function encodeTrackCursor(track) {
  if (!track?.created_at || !track?.id) return null;

  const createdAt = track.cursor_timestamp ?? new Date(track.created_at).toISOString();
  return Buffer.from(
    JSON.stringify({ createdAt, id: track.id }),
  ).toString("base64url");
}

export function decodeTrackCursor(cursor) {
  if (!cursor) return null;

  try {
    const { createdAt, id } = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));

    // Date.parse normalizes impossible dates such as February 31. PostgreSQL
    // rejects them, so compare the calendar fields before sending the cursor.
    if (typeof createdAt !== "string" ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}(?:\d{3})?Z$/.test(createdAt) ||
        createdAt.startsWith("0000") ||
        new Date(createdAt).toISOString().slice(0, 19) !== createdAt.slice(0, 19) ||
        databaseId.strict().validate(id).error) {
      throw new Error("Invalid cursor");
    }

    return { createdAt, id };
  } catch {
    throw new Error("Invalid track cursor");
  }
}

const trackPaginationSchema = Joi.object({
  limit: Joi.number().integer().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
  page: Joi.number().integer().min(1).max(2147483647).optional(),
  cursor: Joi.string()
    .max(512)
    .custom((value, helpers) => {
      try {
        return decodeTrackCursor(value);
      } catch {
        return helpers.error("any.invalid");
      }
    })
    .messages({ "any.invalid": "Track cursor is invalid" })
    .optional(),
}).oxor("cursor", "page");

export function validateTrackPagination(query = {}) {
  return trackPaginationSchema.validate({
    limit: query.limit,
    cursor: query.cursor,
    page: query.page,
  });
}
