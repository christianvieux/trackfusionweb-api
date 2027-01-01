import Joi from "joi";

import { decodeTrackCursor, DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from "../services/trackCollectionService.js";

const trackPaginationSchema = Joi.object({
  limit: Joi.number().integer().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
  page: Joi.number().integer().min(1).max(2147483647).optional(),
  cursor: Joi.string()
    .max(512)
    .custom((value, helpers) => {
      try {
        decodeTrackCursor(value);
        return value;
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
