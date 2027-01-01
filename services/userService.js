import { queryToDatabase } from "./dbService.js";
import { normalizeEmail } from "../utils/emailUtils.js";

export async function getUserInfo(email) {
  const { rows } = await queryToDatabase(
    "SELECT id, username, email, password_hash FROM users WHERE LOWER(email) = $1 LIMIT 1",
    [normalizeEmail(email)],
  );
  return rows[0] ?? null;
}

export async function isEmailRegistered(email, query = queryToDatabase) {
  const { rows } = await query(
    "SELECT 1 FROM users WHERE LOWER(email) = $1 LIMIT 1",
    [normalizeEmail(email)],
  );
  return rows.length > 0;
}

export async function getUserById(userId, query = queryToDatabase) {
  const { rows } = await query(
    "SELECT id, username, email, profile_picture_url FROM users WHERE id = $1",
    [userId],
  );
  return rows[0];
}
