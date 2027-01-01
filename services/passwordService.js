import crypto from "node:crypto";
import { queryToDatabase, withTransaction } from "./dbService.js";
import { sendPasswordChangedEmail, sendPasswordResetEmail } from "./emailService.js";
import { normalizeEmail } from "../utils/emailUtils.js";
import { comparePassword, hashPassword } from "../utils/passwordUtils.js";

const PASSWORD_RESET_EXPIRATION_MINUTES = 15;
const PASSWORD_RESET_REQUEST_LIMIT_PER_HOUR = 5;

function hashResetToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function logEmailFailure(message, error) {
  console.error(message, {
    code: error.code || "EMAIL_DELIVERY_FAILED",
    statusCode: error.statusCode,
  });
}

function invalidateResetTokens(query, userId) {
  return query(
    "UPDATE password_reset_tokens SET used = TRUE WHERE user_id = $1 AND used = FALSE",
    [userId],
  );
}

async function issueResetToken(userId, tokenHash) {
  return withTransaction(async (query) => {
    // Two requests could both pass the cooldown before either inserts a token.
    // Lock by user even on the first request, when there is no token row to lock.
    await query(
      "SELECT pg_advisory_xact_lock(hashtext($1))",
      [`password-reset:${userId}`],
    );
    const requestResult = await query(
      `SELECT
         COUNT(*) FILTER (
           WHERE created_at > NOW() - INTERVAL '1 hour'
         )::integer AS request_count,
         COALESCE(
           MAX(created_at) > NOW() - INTERVAL '60 seconds',
           FALSE
         ) AS cooldown_active
       FROM password_reset_tokens
       WHERE user_id = $1`,
      [userId],
    );
    const {
      request_count: requestCount,
      cooldown_active: cooldownActive,
    } = requestResult.rows[0];
    if (cooldownActive || requestCount >= PASSWORD_RESET_REQUEST_LIMIT_PER_HOUR) {
      return false;
    }

    await invalidateResetTokens(query, userId);
    await query(
      `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at)
       VALUES ($1, $2, NOW() + ($3 * INTERVAL '1 minute'))`,
      [userId, tokenHash, PASSWORD_RESET_EXPIRATION_MINUTES],
    );
    return true;
  });
}

export async function requestPasswordReset(email, { exposeDevelopmentToken }) {
  const sendEmail = process.env.EMAIL_DELIVERY_ENABLED === "true";
  if (!sendEmail && !exposeDevelopmentToken) return null;

  const { rows } = await queryToDatabase(
    "SELECT id, email FROM users WHERE LOWER(email) = $1 LIMIT 1",
    [normalizeEmail(email)],
  );
  const user = rows[0];
  if (!user) return null;

  const token = crypto.randomBytes(32).toString("base64url");
  const tokenHash = hashResetToken(token);
  const issued = await issueResetToken(user.id, tokenHash);
  if (!issued) return null;

  if (sendEmail) {
    const resetLink = `${process.env.FRONTEND_URL}/reset-password/${token}`;
    try {
      await sendPasswordResetEmail(user.email, resetLink);
    } catch (error) {
      // A newer request may have succeeded while this email was in flight.
      await queryToDatabase(
        "UPDATE password_reset_tokens SET used = TRUE WHERE token_hash = $1",
        [tokenHash],
      );
      logEmailFailure("Unable to deliver password-reset email", error);
      return null;
    }
  }
  return exposeDevelopmentToken ? token : null;
}

export async function isResetTokenValid(token) {
  const { rows } = await queryToDatabase(
    `SELECT 1 FROM password_reset_tokens
      WHERE token_hash = $1 AND used = FALSE AND expires_at > NOW()`,
    [hashResetToken(token)],
  );
  return rows.length > 0;
}

export async function resetPasswordWithToken(token, password) {
  const tokenHash = hashResetToken(token);
  const hashedPassword = await hashPassword(password);
  const resetUser = await withTransaction(async (query) => {
    // Verification alone cannot reserve the token. Lock it until the password
    // and the used flag commit together so only one submission can succeed.
    const result = await query(
      `SELECT reset_token.id, reset_token.user_id, users.email
         FROM password_reset_tokens AS reset_token
         JOIN users ON users.id = reset_token.user_id
        WHERE reset_token.token_hash = $1
          AND reset_token.used = FALSE
          AND reset_token.expires_at > NOW()
        FOR UPDATE OF reset_token`,
      [tokenHash],
    );
    if (result.rows.length === 0) return null;

    const resetToken = result.rows[0];
    await query(
      "UPDATE users SET password_hash = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2",
      [hashedPassword, resetToken.user_id],
    );
    await invalidateResetTokens(query, resetToken.user_id);
    return { email: resetToken.email };
  });

  if (!resetUser) return false;

  try {
    await sendPasswordChangedEmail(resetUser.email);
  } catch (error) {
    logEmailFailure("Unable to deliver password-change confirmation", error);
  }
  return true;
}

export async function changePassword(userId, currentPassword, newPassword) {
  const { rows } = await queryToDatabase(
    "SELECT password_hash FROM users WHERE id = $1",
    [userId],
  );
  const user = rows[0];
  if (!user) return "user-missing";

  const matches = await comparePassword(currentPassword, user.password_hash);
  if (!matches) return "incorrect-password";

  // A reset or another password change can finish while bcrypt runs.
  const hashedPassword = await hashPassword(newPassword);
  const { rowCount } = await queryToDatabase(
    `UPDATE users SET password_hash = $2, updated_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND password_hash = $3`,
    [userId, hashedPassword, user.password_hash],
  );
  return rowCount ? "updated" : "incorrect-password";
}
