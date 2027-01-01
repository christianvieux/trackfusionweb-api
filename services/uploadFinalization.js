import { queryToDatabase, withTransaction } from "./dbService.js";
import { deleteDetachedMedia, lockMediaOwner } from "./mediaCleanup.js";
import { s3Service } from "./s3Service.js";
import { insertTrack } from "./trackService.js";
import { getUserById } from "./userService.js";

export async function findUploadedTrack(userId, finalKey, query = queryToDatabase) {
  const { rows } = await query(
    "SELECT * FROM tracks WHERE creator_id = $1 AND url = $2",
    [userId, finalKey],
  );
  return rows[0];
}

// A stalled worker can resume after a retry has committed the same upload.
// Check again under the owner lock before writing any permanent objects.
export function finalizeTrackUpload({ track, jobId, finalKey, etag, metadata, coverPath }) {
  const { userId, trackUrl } = track;
  return withTransaction(async (query) => {
    await lockMediaOwner(query, userId);
    const existing = await findUploadedTrack(userId, finalKey, query);
    if (existing) return existing;

    const cover = coverPath
      ? await s3Service.uploadProcessedCover(coverPath, userId, jobId)
      : null;
    await s3Service.copyValidatedUpload(trackUrl.key, finalKey, etag);
    return insertTrack(query, track, metadata, finalKey, cover?.url);
  });
}

export function finalizeProfilePicture({ userId, sourceKey, finalKey, etag, previous }) {
  return withTransaction(async (query) => {
    await lockMediaOwner(query, userId);
    // The first picture replaces NULL. IS NOT DISTINCT FROM also matches
    // two NULL values while rejecting a newer picture from another upload.
    const updated = await query(
      `UPDATE users SET profile_picture_url = $2
       WHERE id = $1 AND profile_picture_url IS NOT DISTINCT FROM $3`,
      [userId, finalKey, previous],
    );
    if (!updated.rowCount) {
      const currentUser = await getUserById(userId, query);
      if (currentUser?.profile_picture_url === finalKey) {
        return s3Service.generateSecureUrl(finalKey);
      }
      throw new Error("Profile picture was replaced by a newer upload");
    }
    await s3Service.copyValidatedUpload(sourceKey, finalKey, etag);
    if (previous) await deleteDetachedMedia(previous, "profiles", userId);
    return s3Service.generateSecureUrl(finalKey);
  });
}
