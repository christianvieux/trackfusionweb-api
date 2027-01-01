import { queryToDatabase, withTransaction } from "./dbService.js";
import { authorizeMediaReference } from "./mediaUrlService.js";
import { deleteDetachedMedia, lockMediaOwner } from "./mediaCleanup.js";

const visibleTrack = "WHERE id = $1 AND (NOT is_private OR creator_id = $2)";

export async function getTrack(trackId, userId) {
  const { rows } = await queryToDatabase(
    `SELECT tracks.*,
            (SELECT COUNT(*) FROM track_interactions
              WHERE track_id = tracks.id AND interaction_type = 'like') AS favorites_count
       FROM tracks
      ${visibleTrack}`,
    [trackId, userId],
  );
  return rows[0];
}

export async function authorizeTrackUrl(trackId, userId) {
  const { rows: [track] } = await queryToDatabase(
    `SELECT url FROM tracks ${visibleTrack}`,
    [trackId, userId],
  );
  // Temporary signing credentials can expire before the URL's requested TTL.
  return authorizeMediaReference(track?.url);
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

function toMetadataArray(value) {
  if (Array.isArray(value)) return value.filter(Boolean);
  return String(value || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

// Retried jobs may still contain comma-separated metadata from older clients.
export async function insertTrack(query, track, metadata, url, imageUrl) {
  const statement = `
    INSERT INTO tracks (name, artist, description, is_private, category, genre, mood, length, bpm, image_url, creator_id, sound_type, url)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
    RETURNING *
  `;
  const { rows } = await query(statement, [
    track.name,
    track.artist || null,
    track.description || null,
    track.is_private ?? false,
    track.category || null,
    toMetadataArray(track.genre),
    toMetadataArray(track.mood),
    metadata.duration,
    track.bpm ?? null,
    imageUrl ?? null,
    track.userId,
    metadata.format,
    url,
  ]);
  return rows[0];
}
