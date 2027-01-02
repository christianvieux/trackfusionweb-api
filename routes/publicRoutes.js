import express from "express";
import { listTracks } from "../controllers/trackController.js";

const router = express.Router();

router.get("/favorite-tracks/:userId", listTracks("public-favorites"));
router.get("/tracks/:userId", listTracks("public-owned"));

export default router;
