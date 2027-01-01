import Joi from "joi";
import { databaseId } from "../utils/validationsUtils.js";
import { getTrackCollection, getTrackCollectionPage } from '../services/trackCollectionService.js';

export function listTracks(scope) {
  return async (req, res) => {
    let userId = req.user?.id;
    if (req.params.userId !== undefined) {
      const { value, error } = databaseId.validate(req.params.userId);
      if (error) return res.status(400).json({ error: "Invalid user ID" });
      userId = value;
    }

    try {
      if (req.query.paginated !== "true") {
        return res.json(await getTrackCollection(scope, userId));
      }
      const { limit, cursor, page } = req.query;
      return res.json(await getTrackCollectionPage({ scope, userId, limit, cursor, page }));
    } catch (error) {
      if (Joi.isError(error)) return res.status(400).json({ error: error.details[0].message });
      console.error("Failed to list tracks", { scope, code: error.code });
      return res.status(500).json({ error: "Internal server error" });
    }
  };
}
