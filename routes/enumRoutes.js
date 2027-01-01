import express from "express";
import { trackAttributes } from "../utils/trackAttributes.js";

const router = express.Router();

router.get("/trackAttributes", (_req, res) => res.json(trackAttributes));

router.get("/:type", (req, res) => {
  const { type } = req.params;
  if (!Object.hasOwn(trackAttributes, type)) {
    return res.status(400).json({ error: "Invalid enum type" });
  }
  return res.json(trackAttributes[type].values);
});

export default router;
