// routes/userRoutes.js
import express from "express";
import {
  getPublicUserInfoFromId,
  updateCurrentUserAvatar,
} from "../controllers/userController.js";
import { isEmailRegistered } from "../services/userService.js";
import { register } from "../controllers/registrationController.js";
import { otpLimiter } from "../middlewares/limiterConfig.js";
import { databaseId, emailRequestSchema } from "../utils/validationsUtils.js";
import { formatRegistrationError, registerSchema } from "../utils/registrationRequest.js";
import { authenticateToken } from "../middlewares/authMiddleware.js";

const router = express.Router();

router.put("/avatar", authenticateToken, updateCurrentUserAvatar);

router.post("/register",
  otpLimiter,
  async (req, res) => {
    const { error, value } = registerSchema.validate(req.body);

    if (error) {
      return res.status(400).json({ error: formatRegistrationError(error) });
    }

    req.body = value;
    return register(req, res);
  }
);

router.post("/check-email", async (req, res) => {
  const { error: validationError, value } = emailRequestSchema.validate(req.body);
  if (validationError) {
    return res.status(400).json({ error: validationError.details[0].message });
  }

  try {
    const userExists = await isEmailRegistered(value.email);
    if (userExists) {
      res.status(200).json({ message: "Email is already registered", exists: true });
    } else {
      res.status(200).json({ message: "Email is available", exists: false });
    }
  } catch (error) {
    res.status(500).json({ error: "Internal server error" });
  }
});

router.get("/info/:userId", async (req, res) => {
  const { error, value: userId } = databaseId.validate(req.params.userId);

  if (error) {
    return res.status(400).json({ error: error.details[0].message });
  }

  try {
    const userInfo = await getPublicUserInfoFromId(userId);

    if (!userInfo) {
      return res.status(404).json({ error: "User not found" });
    }

    res.status(200).json(userInfo);
  } catch (error) {
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
