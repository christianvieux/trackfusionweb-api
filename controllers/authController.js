import { promisify } from "node:util";
import Joi from "joi";
import jwt from "jsonwebtoken";
import {
  changePassword,
  isResetTokenValid,
  requestPasswordReset,
  resetPasswordWithToken,
} from "../services/passwordService.js";
import { getUserInfo } from "../services/userService.js";
import { comparePassword } from "../utils/passwordUtils.js";
import { clearCookieOptions, tokenCookieOptions } from "../utils/cookieOptions.js";
import { resolveCookieNames } from "../utils/cookieNames.js";

const { session: sessionCookieName, token: tokenCookieName } = resolveCookieNames();

export async function establishUserSession(req, res, { id, username, email }) {
  const token = jwt.sign({ id }, process.env.JWT_SECRET, { expiresIn: "1h" });
  const user = { id, username, email };

  // Rotate the anonymous or previous account's session and wait for Redis
  // before issuing either credential.
  await promisify(req.session.regenerate).call(req.session);
  req.session.user = user;
  try {
    await promisify(req.session.save).call(req.session);
  } catch (error) {
    // Prevent express-session from retrying the write on the error response.
    req.session = null;
    throw error;
  }
  res.cookie(tokenCookieName, token, tokenCookieOptions);
  return user;
}

export async function login(req, res) {
  const schema = Joi.object({
    email: Joi.string().email().required().messages({
      'string.base': 'Email must be a string.',
      'string.empty': 'Email is required.',
      'string.email': 'Please provide a valid email address.',
      'any.required': 'Email is required.',
    }),
    password: Joi.string().required().messages({
      'string.base': 'Password must be a string.',
      'string.empty': 'Password is required.',
      'any.required': 'Password is required.',
    }),
  });

  const { error, value } = schema.validate(req.body);
  if (error) {
    return res.status(400).json({ error: error.details[0].message });
  }

  try {
    const { email, password } = value;
    const user = await getUserInfo(email);

    if (!user) {
      return res.status(401).json({ error: "No account found with the provided email address. Please check your email or sign up if you don’t have an account." });
    }

    const isMatch = await comparePassword(password, user.password_hash);

    if (!isMatch) {
      return res.status(401).json({ error: "The password you entered is incorrect. Please try again or reset your password if you’ve forgotten it." });
    }

    const sessionUser = await establishUserSession(req, res, user);
    return res.status(200).json({ message: "Login successful", user: sessionUser });
  } catch (error) {
    console.error("Unable to log in", { code: error.code });
    return res.status(500).json({ error: "Unable to log in" });
  }
}

export async function logout(req, res) {
  req.session.destroy((err) => {
    if (err) {
      return res.status(500).json({ error: "Logout failed" });
    }
    res.clearCookie(sessionCookieName, clearCookieOptions);
    res.clearCookie(tokenCookieName, clearCookieOptions);
    return res.status(200).json({ message: "Logout successful" });
  });
}

export function checkSession(req, res) {
  if (req.session.user) {
    res.json({ user: req.session.user });
  } else {
    res.json({ user: null });
  }
}

export async function forgotPassword(req, res) {
  const responseMessage = "If an account exists for that email, a reset link has been sent";
  const { error: validationError, value } = Joi.object({
    email: Joi.string().trim().lowercase().email().required().messages({
      "string.empty": "Email is required",
      "string.email": "Enter a valid email address",
      "any.required": "Email is required",
    }),
  }).validate(req.body);
  if (validationError) {
    return res.status(400).json({ error: validationError.details[0].message });
  }

  const exposeDevelopmentToken =
    process.env.NODE_ENV === "development" &&
    process.env.EXPOSE_RESET_TOKEN_IN_DEVELOPMENT === "true";

  // A missing account, a cooldown and a delivery failure all look the same.
  const response = { message: responseMessage };
  try {
    const token = await requestPasswordReset(value.email, { exposeDevelopmentToken });
    if (exposeDevelopmentToken && token) {
      response.resetToken = token;
    }
  } catch (error) {
    console.error("Unable to process password-reset request", {
      code: error.code || "PASSWORD_RESET_REQUEST_FAILED",
    });
  }
  return res.status(200).json(response);
}

export async function resetPassword(req, res) {
  const { token } = req.params;
  const { password } = req.body;

  const { error } = Joi.object({
    password: Joi.string().min(8).required().messages({
      "string.empty": "Password is required",
      "string.min": "Password must be at least 8 characters",
      "any.required": "Password is required",
    }),
  }).validate({ password });
  if (!token || error) {
    return res.status(400).json({
      error: error?.details[0].message || "Token is required",
    });
  }

  try {
    const changed = await resetPasswordWithToken(token, password);
    if (!changed) {
      return res.status(400).json({ error: "Invalid or expired token" });
    }

    return res.status(200).json({ message: "Password reset successful" });
  } catch (error) {
    console.error("Unable to reset password", {
      code: error.code || "PASSWORD_RESET_FAILED",
    });
    return res.status(500).json({ error: "Server error" });
  }
}

export async function verifyResetToken(req, res) {
  const { token } = req.params;

  if (!token) {
    return res.status(400).json({ error: "Token is required" });
  }

  try {
    const valid = await isResetTokenValid(token);
    if (!valid) {
      return res.status(400).json({ error: "Invalid or expired token" });
    }

    return res.status(200).json({ message: "Token is valid" });
  } catch (error) {
    console.error("Unable to verify password-reset token", {
      code: error.code || "PASSWORD_RESET_VERIFICATION_FAILED",
    });
    return res.status(500).json({ error: "Server error" });
  }
}

export async function updatePassword(req, res) {
  const { currentPassword, newPassword } = req.body;
  const userId = req.user.id;

  if (typeof currentPassword !== "string" || !currentPassword || !newPassword) {
    return res.status(400).json({ error: "User ID, current password, and new password are required" });
  }

  const { error } = Joi.string().min(8).required().validate(newPassword);
  if (error) {
    return res.status(400).json({ error: "New password must be at least 8 characters long" });
  }

  try {
    const outcome = await changePassword(userId, currentPassword, newPassword);
    if (outcome === "user-missing") {
      return res.status(404).json({ error: "User not found" });
    }
    if (outcome !== "updated") {
      return res.status(401).json({ error: "Current password is incorrect" });
    }

    return res.status(200).json({ message: "Password updated successfully" });
  } catch (error) {
    console.error("Unable to change password", { code: error.code });
    return res.status(500).json({ error: "Server error" });
  }
}
