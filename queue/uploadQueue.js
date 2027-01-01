// Bull workers that validate staged media and commit its durable references.
import { createQueue } from "./createQueue.js";
import { audioService } from "../services/audioService.js";
import { imageService } from "../services/imageService.js";
import { deleteDetachedMedia, lockMediaOwner } from "../services/mediaCleanup.js";
import { belongsToUserUpload, s3Service } from "../services/s3Service.js";
import { insertTrack } from "../services/trackService.js";
import { queryToDatabase, withTransaction } from "../services/dbService.js";
import { getUserById } from '../services/userService.js';
import { cleanupFiles } from '../utils/cleanup.js';
import { getUploadConstraints } from '../utils/uploadConstraints.js';
import { safeUploadFailure } from '../utils/trackUploadRequest.js';
import { logDiagnostic } from '../utils/apiErrors.js';


const trackUploadQueue = createQueue("file-processing");
const profilePictureUploadQueue = createQueue("profile-picture-processing");


async function downloadUpload(key, userId, media, maxBytes, tempFiles) {
  if (!belongsToUserUpload(key, userId)) throw new Error("Invalid upload key");
  const download = await s3Service.downloadToTemp(key, { maxBytes, media });
  tempFiles.push(download.filePath);
  return download;
}

async function recordFailure(job, error, context) {
  const failure = safeUploadFailure(error.message);
  if (failure.permanent) job.discard();
  await job.update({ ...job.data, failure }).catch(() => {});
  logDiagnostic(error, { code: failure.code, referenceId: job.data.referenceId, context, jobId: job.id });
}

trackUploadQueue.process("track", async (job) => {
  const tempFiles = [];
  let processedCoverPath;
  const { userId, trackUrl, imageUrl } = job.data;

  const finalKey = s3Service.finalUploadKey(trackUrl.key, userId, "TRACK", job.id);
  const findTrack = async (query) => {
    const { rows } = await query(
      "SELECT * FROM tracks WHERE creator_id = $1 AND url = $2",
      [userId, finalKey],
    );
    return rows[0];
  };

  const resultFor = async (track) => ({
    ...track,
    image_url: track.image_url ? await s3Service.generateSecureUrl(track.image_url) : null,
  });

  try {
    const existing = await findTrack(queryToDatabase);
    if (existing) {
      await job.progress("Upload complete!");
      return await resultFor(existing);
    }
    const constraints = getUploadConstraints();
    await job.progress("Downloading track file...");
    const audio = await downloadUpload(trackUrl.key, userId, "Audio", constraints.audio.maxBytes, tempFiles);

    await job.progress("Validating audio...");
    const validation = await audioService.validateAudio(audio.filePath);
    if (!validation.isValid) {
      throw new Error(validation.error);
    }

    if (imageUrl) {
      await job.progress("Downloading artwork...");
      const image = await downloadUpload(imageUrl.key, userId, "Image", constraints.image.maxBytes, tempFiles);
      await job.progress("Validating image...");
      const artwork = await imageService.validateImage(image.filePath);
      if (!artwork.isValid) throw new Error(artwork.error);

      processedCoverPath = image.filePath + ".normalized.webp";
      tempFiles.push(processedCoverPath);
      await imageService.processForTrackArtwork(image.filePath, processedCoverPath);
    }

    await job.progress("Finalizing upload...");
    // Serialize finalization with cleanup even if a worker loses its Bull lock.
    const uploadedTrack = await withTransaction(async (query) => {
      await lockMediaOwner(query, userId);
      const existing = await findTrack(query);
      if (existing) return existing;

      const cover = imageUrl
        ? await s3Service.uploadProcessedCover(processedCoverPath, userId, job.id)
        : null;
      await s3Service.copyValidatedUpload(trackUrl.key, finalKey, audio.etag);
      return insertTrack(query, job.data, validation.metadata, finalKey, cover?.url);
    });

    await job.progress("Upload complete!");
    return await resultFor(uploadedTrack);
  } catch (error) {
    await recordFailure(job, error, "track upload worker");
    throw error;
  } finally {
    // Cleanup temp files
    await cleanupFiles(tempFiles);
  }
});

profilePictureUploadQueue.process("profile-picture", async (job) => {
  const { userId, imageUrl } = job.data;
  const tempFiles = [];

  const finalKey = s3Service.finalUploadKey(imageUrl.key, userId, "PROFILE_PICTURE");
  try {
    const user = await getUserById(userId);
    if (!user) throw new Error("Upload user no longer exists");
    if (user.profile_picture_url === finalKey) {
      await job.progress("Upload complete!");
      return await s3Service.generateSecureUrl(finalKey);
    }
    if (!Object.hasOwn(job.data, "previousProfilePicture")) {
      await job.update({ ...job.data, previousProfilePicture: user.profile_picture_url });
    }
    const previous = job.data.previousProfilePicture;
    if (user.profile_picture_url !== previous) {
      throw new Error("Profile picture was replaced by a newer upload");
    }

    const constraints = getUploadConstraints().image;
    await job.progress("Downloading image file...");
    const { filePath, etag } = await downloadUpload(imageUrl.key, userId, "Image", constraints.maxBytes, tempFiles);

    // Validate and process the image
    await job.progress("Processing image...");
    const { isValid, error } = await imageService.validateImage(filePath);
    if (!isValid) {
      throw new Error(error);
    }
    await job.progress("Finalizing upload...");
    const signedUrl = await withTransaction(async query => {
      await lockMediaOwner(query, userId);
      const updated = await query(
        `UPDATE users SET profile_picture_url = $2
         WHERE id = $1 AND profile_picture_url IS NOT DISTINCT FROM $3`,
        [userId, finalKey, previous],
      );
      if (!updated.rowCount) {
        if ((await getUserById(userId, query))?.profile_picture_url === finalKey) {
          return s3Service.generateSecureUrl(finalKey);
        }
        throw new Error("Profile picture was replaced by a newer upload");
      }
      await s3Service.copyValidatedUpload(imageUrl.key, finalKey, etag);
      if (previous) await deleteDetachedMedia(previous, "profiles", userId);
      return s3Service.generateSecureUrl(finalKey);
    });
    await job.progress("Upload complete!");
    return signedUrl;
  } catch (error) {
    await recordFailure(job, error, "profile image upload worker");
    throw error;
  } finally {
    await cleanupFiles(tempFiles);
  }
});


export { trackUploadQueue, profilePictureUploadQueue };
