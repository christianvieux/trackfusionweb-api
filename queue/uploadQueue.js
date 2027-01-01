// Bull workers that validate staged media and commit its durable references.
import path from "path";
import { createQueue } from "./createQueue.js";
import { audioService } from "../services/audioService.js";
import { imageService } from "../services/imageService.js";
import { deleteDetachedMedia, lockMediaOwner } from "../services/mediaCleanup.js";
import { s3Service } from "../services/s3Service.js";
import { uploadTrackToDatabase } from "../controllers/trackController.js";
import { queryToDatabase, withTransaction } from "../services/dbService.js";
import { getUserById } from '../services/userService.js';
import { cleanupFiles } from '../utils/cleanup.js';
import { getUploadConstraints } from '../utils/uploadConstraints.js';
import { safeUploadFailure } from '../utils/trackUploadRequest.js';
import { logDiagnostic } from '../utils/apiErrors.js';


const trackUploadQueue = createQueue("file-processing");
const profilePictureUploadQueue = createQueue("profile-picture-processing");


trackUploadQueue.process("track", async (job) => {
  const tempFiles = [];
  let processedCoverPath;
  const {
    userId,
    trackUrl,
    imageUrl,
    name,
    artist,
    description,
    is_private,
    category,
    genre = [],
    mood = [],
    bpm,
    referenceId,
  } = job.data;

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
    const [trackMetadata, imageMetadata] = await Promise.all([
      s3Service.getMetadata(trackUrl.key),
      imageUrl ? s3Service.getMetadata(imageUrl.key) : null,
    ]);
    if (!trackMetadata.exists) throw new Error('Upload file not found');
    if (!trackMetadata.contentLength) throw new Error('Invalid audio file structure: file is empty');
    if (trackMetadata.contentLength > constraints.audio.maxBytes) {
      throw new Error(`Audio file exceeds the ${constraints.audio.maxBytes / (1024 * 1024)} MiB limit`);
    }
    if (imageUrl && !imageMetadata?.exists) throw new Error('Upload image file not found');
    if (imageMetadata && !imageMetadata.contentLength) throw new Error('Invalid image file: file is empty');
    if (imageMetadata?.contentLength > constraints.image.maxBytes) {
      throw new Error(`Image file exceeds the ${constraints.image.maxBytes / (1024 * 1024)} MiB limit`);
    }

    // Download track file from S3
    await job.progress("Downloading track file...");
    const trackDownloadResult = await s3Service.downloadToTemp(trackUrl.key);
    tempFiles.push(trackDownloadResult.filePath);

    // Check if audio is valid
    await job.progress("Validating audio...");
    const validation = await audioService.validateAudio(trackDownloadResult.filePath);
    if (!validation.isValid) {
      throw new Error(validation.error);
    }

    // Download image file from s3 (if provided)
    await job.progress("Downloading artwork...");
    if (imageUrl) {
      const imageDownloadResult = await s3Service.downloadToTemp(imageUrl.key);
      tempFiles.push(imageDownloadResult.filePath);

      // Check if image is valid
      await job.progress("Validating image...");
      const validation = await imageService.validateImage(imageDownloadResult.filePath);
      if (!validation.isValid) {
        throw new Error(validation.error);
      }

      processedCoverPath = path.join(
        path.dirname(imageDownloadResult.filePath),
        `${path.basename(imageDownloadResult.filePath)}.normalized.webp`,
      );
      tempFiles.push(processedCoverPath);
      await imageService.processForTrackArtwork(
        imageDownloadResult.filePath,
        processedCoverPath,
      );
    }

    const normalizedMetadata = validation.metadata;

    await job.progress("Processing metadata...");

    // Format genre and mood arrays
    const formattedGenre = Array.isArray(genre) ? genre.join(",") : genre;
    const formattedMood = Array.isArray(mood) ? mood.join(",") : mood;

    // Prepare track data according to database schema
    const enrichedTrackData = {
      name,
      artist: artist || null,
      description: description || null,
      is_private: is_private || false,
      category: category || null,
      genre: formattedGenre,
      mood: formattedMood,
      length: normalizedMetadata.duration || 0,
      bpm: bpm || null,
      creator_id: userId,
      sound_type: normalizedMetadata.format || "unknown",
    };

    await job.progress("Finalizing upload...");
    // Serialize finalization with cleanup even if a worker loses its Bull lock.
    const uploadedTrack = await withTransaction(async (query) => {
      await lockMediaOwner(query, userId);
      const existing = await findTrack(query);
      if (existing) return existing;

      const cover = imageUrl
        ? await s3Service.uploadProcessedCover(processedCoverPath, userId, job.id)
        : null;
      await s3Service.finalizeTrackUpload(trackUrl.key, userId, job.id);
      return uploadTrackToDatabase({
        ...enrichedTrackData,
        url: finalKey,
        image_url: cover?.url || null,
      }, query);
    });

    await job.progress("Upload complete!");
    return await resultFor(uploadedTrack);
  } catch (error) {
    const failure = safeUploadFailure(error.message);
    if (failure.permanent) job.discard();
    await job.update({
      ...job.data,
      failure: { code: failure.code, error: failure.error, permanent: failure.permanent || job.data.failure?.permanent },
    }).catch(() => {});
    logDiagnostic(error, {
      code: failure.code,
      referenceId,
      context: 'track upload worker',
      jobId: job.id,
    });
    throw error; // Propagate error to trigger job failure
  } finally {
    // Cleanup temp files
    await cleanupFiles(tempFiles);
  }
});

profilePictureUploadQueue.process("profile-picture", async (job) => {
  const { userId, imageUrl, referenceId } = job.data;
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
      await job.update({ ...job.data, failure: { permanent: true } });
      job.discard();
      throw new Error("Profile picture was replaced by a newer upload");
    }

    const constraints = getUploadConstraints().image;
    const metadata = await s3Service.getMetadata(imageUrl.key);
    if (!metadata.exists) throw new Error('Upload image file not found');
    if (!metadata.contentLength) throw new Error('Invalid image file: file is empty');
    if (metadata.contentLength > constraints.maxBytes) {
      throw new Error(`Image file exceeds the ${constraints.maxBytes / (1024 * 1024)} MiB limit`);
    }

    // Download image file from s3
    await job.progress("Downloading image file...");
    const { filePath } = await s3Service.downloadToTemp(imageUrl.key);
    tempFiles.push(filePath);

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
        await job.update({ ...job.data, failure: { permanent: true } });
        job.discard();
        throw new Error("Profile picture was replaced by a newer upload");
      }
      await s3Service.finalizeProfilePictureUpload(imageUrl.key, userId);
      if (previous) await deleteDetachedMedia(previous, "profiles", userId);
      return s3Service.generateSecureUrl(finalKey);
    });
    await job.progress("Upload complete!");
    return signedUrl;
  } catch (error) {
    const failure = safeUploadFailure(error.message);
    if (failure.permanent) job.discard();
    await job.update({
      ...job.data,
      failure: { code: failure.code, error: failure.error, permanent: failure.permanent || job.data.failure?.permanent },
    }).catch(() => {});
    logDiagnostic(error, {
      code: failure.code,
      referenceId,
      context: 'profile image upload worker',
      jobId: job.id,
    });
    throw error; // Propagate error to trigger job failure
  } finally {
    await cleanupFiles(tempFiles);
  }
});


export { trackUploadQueue, profilePictureUploadQueue };
