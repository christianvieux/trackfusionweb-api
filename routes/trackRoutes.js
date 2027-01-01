import express from "express";
import {
  authorizeTrackUrl,
  deleteTrack,
  favoriteTrack,
  getTrack,
  listTracks,
  unfavoriteTrack,
  updateTrack,
} from "../controllers/trackController.js";
import { authenticateToken } from "../middlewares/authMiddleware.js";
import { databaseId } from "../utils/validationsUtils.js";
import { updateTrackSchema } from "../utils/trackUploadRequest.js";
import { authorizeTrackArtwork } from "../services/mediaUrlService.js";

const router = express.Router();
const missingTrack = { error: "Track not found or access denied" };

router.get("/user", authenticateToken, listTracks("owned"));
router.get("/public", listTracks("public"));
router.get("/favorites", authenticateToken, listTracks("favorites"));

function changeFavorite(action) {
  return async (req, res) => {
    const { error, value } = databaseId.validate(req.body.trackId);
    if (error) return res.status(400).json({ error: "Invalid track ID" });

    try {
      const favorite = await action(req.user.id, value);
      if (!favorite && req.method === "POST") return res.status(404).json(missingTrack);
      return res.json(favorite ?? null);
    } catch (error) {
      console.error("Failed to change favorite", { code: error.code });
      return res.status(500).json({ error: "Internal server error" });
    }
  };
}

router.delete("/favorites", authenticateToken, changeFavorite(unfavoriteTrack));
router.post("/favorites", authenticateToken, changeFavorite(favoriteTrack));

router.param("id", (req, res, next, id) => {
  const { error, value } = databaseId.validate(id);
  if (error) return res.status(400).json({ error: "Invalid track ID" });
  req.params.id = value;
  next();
});

router.get("/:id/authorized-url", async (req, res) => {
  try {
    const track = await getTrack(req.params.id, req.session.user?.id);
    if (!track) return res.status(403).json({ error: "Track does not exist or Unauthorized" });

    const url = await authorizeTrackUrl(track.url);
    res.json({ url, randomId: Math.random().toString(36).substring(7) });
  } catch (error) {
    console.error("Failed to authorize playback", { code: error.code });
    res.status(500).json({ error: "Internal server error" });
  }
});

router.get("/:id", async (req, res) => {
  try {
    const track = await getTrack(req.params.id, req.session.user?.id);
    if (!track) return res.status(404).json(missingTrack);
    res.json(await authorizeTrackArtwork(track));
  } catch (error) {
    console.error("Failed to fetch track", { code: error.code });
    res.status(500).json({ error: "Internal server error" });
  }
});

router.put("/:id", authenticateToken, async (req, res) => {
  const { error, value } = updateTrackSchema.validate(req.body);
  if (error) return res.status(400).json({ error: error.details[0].message });

  try {
    const track = await updateTrack(req.params.id, req.user.id, value);
    if (!track) return res.status(404).json(missingTrack);
    res.json(track);
  } catch (error) {
    console.error("Failed to update track", { code: error.code });
    res.status(500).json({ error: "Internal server error" });
  }
});

router.delete("/:id", authenticateToken, async (req, res) => {
  try {
    const deletedTrack = await deleteTrack(req.params.id, req.user.id);
    if (!deletedTrack) return res.status(404).json(missingTrack);
    res.json({ message: "Track deleted successfully" });
  } catch (error) {
    console.error("Failed to delete track", { code: error.code });
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
