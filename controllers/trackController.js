import { queryToDatabase, withTransaction } from '../services/dbService.js';
import NodeCache from 'node-cache';
import { s3Service } from '../services/s3Service.js';
import { deleteDetachedMedia, lockMediaOwner } from "../services/mediaCleanup.js";
import { validateTrackPagination } from "../utils/trackPagination.js";
import { databaseId } from "../utils/validationsUtils.js";
import { getTrackCollection, getTrackCollectionPage } from '../services/trackCollectionService.js';
const tokenCache = new NodeCache({ stdTTL: 300 }); // Cache for 5 minutes

function toMetadataArray(value) {
  if (Array.isArray(value)) return value.filter(Boolean);
  return String(value || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}


// Create a new track
export async function uploadTrackToDatabase(trackData, query = queryToDatabase) {
  const statement = `
    INSERT INTO tracks (name, artist, description, is_private, category, genre, mood, length, bpm, image_url, creator_id, sound_type, url)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
    RETURNING *
  `;
  const values = [
    trackData.name,
    trackData.artist,
    trackData.description,
    trackData.is_private,
    trackData.category,
    toMetadataArray(trackData.genre),
    toMetadataArray(trackData.mood),
    trackData["length"],
    trackData.bpm,
    trackData.image_url,
    trackData.creator_id,
    trackData.sound_type,
    trackData.url,
  ];
  const result = await query(statement, values);
  return result.rows[0];
}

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
      const { value, error } = validateTrackPagination(req.query);
      if (error) return res.status(400).json({ error: error.details[0].message });
      return res.json(await getTrackCollectionPage({ scope, userId, ...value }));
    } catch (error) {
      console.error("Failed to list tracks", { scope, code: error.code });
      return res.status(500).json({ error: "Internal server error" });
    }
  };
}

export async function getTrack(trackId, userId) {
  const { rows } = await queryToDatabase(
    `SELECT tracks.*,
            (SELECT COUNT(*) FROM track_interactions
              WHERE track_id = tracks.id AND interaction_type = 'like') AS favorites_count
       FROM tracks
      WHERE id = $1 AND (NOT is_private OR creator_id = $2)`,
    [trackId, userId],
  );
  return rows[0];
}

// authorize the track for playback
export async function authorizeTrackUrl(trackUrl) {
  try {
    const cacheKey = `track-${trackUrl}`;
    let authorizedUrl = tokenCache.get(cacheKey);

    if (!authorizedUrl) {
      // Extract the key from the S3 URL
      // Example URL format: https://bucket-name.s3.amazonaws.com/tracks/user-id/filename
      const key = s3Service.getKeyFromPublicUrl(trackUrl);
      
      // Generate a signed URL using the S3 service
      authorizedUrl = await s3Service.getTrackPlaybackUrl(key, 3600); // 1 hour expiration
      
      // Cache the authorized URL
      tokenCache.set(cacheKey, authorizedUrl, 3300); // Cache for 55 minutes
    }

    return authorizedUrl;
  } catch (error) {
    console.error('Error authorizing track URL:', error);
    throw new Error(`Failed to authorize track URL: ${error.message}`);
  }
}

export async function updateTrack(trackId, userId, { name, description, is_private }) {
  const { rows } = await queryToDatabase(
    `UPDATE tracks
        SET name = $3, description = $4, is_private = $5, updated_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND creator_id = $2
      RETURNING *`,
    [trackId, userId, name, description, is_private],
  );
  return rows[0];
}

export async function deleteTrack(trackId, userId) {
  return withTransaction(async query => {
    await lockMediaOwner(query, userId);
    const { rows: [track] } = await query(
      "DELETE FROM tracks WHERE id = $1 AND creator_id = $2 RETURNING *",
      [trackId, userId],
    );
    if (!track) return undefined;
    // Register cleanup before commit. A rolled-back deletion keeps a live
    // reference, so an already enqueued job will safely skip it.
    await deleteDetachedMedia(track.url, "tracks", userId);
    await deleteDetachedMedia(track.image_url, "covers", userId);
    return track;
  });
}

export async function favoriteTrack(userId, trackId) {
  const { rows } = await queryToDatabase(
    `INSERT INTO track_interactions (user_id, track_id, interaction_type)
     SELECT $1, id, 'like' FROM tracks
      WHERE id = $2 AND (NOT is_private OR creator_id = $1)
     ON CONFLICT (track_id, user_id) DO UPDATE SET interaction_type = EXCLUDED.interaction_type
     RETURNING *`,
    [userId, trackId],
  );
  return rows[0];
}

export async function unfavoriteTrack(userId, trackId) {
  const { rows } = await queryToDatabase(
    `DELETE FROM track_interactions
      WHERE user_id = $1 AND track_id = $2 AND interaction_type = 'like'
      RETURNING *`,
    [userId, trackId],
  );
  return rows[0];
}
