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
