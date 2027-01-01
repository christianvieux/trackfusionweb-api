// middlewares/authMiddleware.js
import jwt from 'jsonwebtoken';
import dotenv from 'dotenv'; dotenv.config();  // Load environment variables from .env file
import { resolveCookieNames } from "../utils/cookieNames.js";
import { getUserById } from '../services/userService.js';

async function attachAuthenticatedUser(req, res, next, userId) {
  const user = await getUserById(userId);

  if (!user) {
    return res.status(404).json({ error: "User not found" });
  }

  // Never make password hashes available to downstream route handlers.
  const safeUser = { ...user };
  delete safeUser.password_hash;
  req.user = safeUser;
  return next();
}

const { token: tokenCookieName } = resolveCookieNames();

export async function authenticateToken(req, res, next) {
  let userId = req.session?.user?.id;
  if (!userId) {
    const token = req.cookies?.[tokenCookieName];
    if (!token) return res.status(401).json({ error: 'Access denied: No token provided' });

    try {
      userId = jwt.verify(token, process.env.JWT_SECRET).id;
    } catch (error) {
      if (error instanceof jwt.TokenExpiredError) {
        return res.status(401).json({ error: 'Token expired. Please log in again.' });
      }
      return res.status(403).json({ error: 'Invalid token. Please log in again to authenticate.' });
    }
  }

  try {
    return await attachAuthenticatedUser(req, res, next, userId);
  } catch (error) {
    console.error("Unable to verify session", { code: error.code });
    return res.status(500).json({ error: 'Unable to verify the current session' });
  }
}
