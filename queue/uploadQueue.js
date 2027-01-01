// Bull workers that validate staged media and commit its durable references.
import { createQueue } from "./createQueue.js";
import { audioService } from "../services/audioService.js";
import { imageService } from "../services/imageService.js";
import {
  finalizeProfilePicture,
  finalizeTrackUpload,
  findUploadedTrack,
} from "../services/uploadFinalization.js";
import { authorizeTrackArtwork } from "../services/mediaUrlService.js";
import { belongsToUserUpload, s3Service } from "../services/s3Service.js";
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

async function prepareCover(job, maxBytes, tempFiles) {
  const { imageUrl, userId } = job.data;
  if (!imageUrl) return null;

  await job.progress("Downloading artwork...");
  const image = await downloadUpload(imageUrl.key, userId, "Image", maxBytes, tempFiles);
  await job.progress("Validating image...");
  const artwork = await imageService.validateImage(image.filePath);
  if (!artwork.isValid) throw new Error(artwork.error);

  const coverPath = image.filePath + ".normalized.webp";
  tempFiles.push(coverPath);
  await imageService.processForTrackArtwork(image.filePath, coverPath);
  return coverPath;
}

trackUploadQueue.process("track", async (job) => {
  const tempFiles = [];
  const { userId, trackUrl } = job.data;
  const finalKey = s3Service.finalUploadKey(trackUrl.key, userId, "TRACK", job.id);

  try {
    // A retry may start after the staging object has already expired.
    let track = await findUploadedTrack(userId, finalKey);
    if (!track) {
      const constraints = getUploadConstraints();
      await job.progress("Downloading track file...");
      const audio = await downloadUpload(
        trackUrl.key, userId, "Audio", constraints.audio.maxBytes, tempFiles,
      );

      await job.progress("Validating audio...");
      const validation = await audioService.validateAudio(audio.filePath);
      if (!validation.isValid) {
        throw new Error(validation.error);
      }

      const coverPath = await prepareCover(job, constraints.image.maxBytes, tempFiles);

      await job.progress("Finalizing upload...");
      track = await finalizeTrackUpload({
        track: job.data,
        jobId: job.id,
        finalKey,
        etag: audio.etag,
        metadata: validation.metadata,
        coverPath,
      });
    }

    await job.progress("Upload complete!");
    return await authorizeTrackArtwork({ ...track, image_url: track.image_url || null });
  } catch (error) {
    await recordFailure(job, error, "track upload worker");
    throw error;
  } finally {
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
    // Remember the original value across retries, including a missing picture.
    if (!Object.hasOwn(job.data, "previousProfilePicture")) {
      await job.update({ ...job.data, previousProfilePicture: user.profile_picture_url });
    }
    const previous = job.data.previousProfilePicture;
    if (user.profile_picture_url !== previous) {
      throw new Error("Profile picture was replaced by a newer upload");
    }

    const constraints = getUploadConstraints().image;
    await job.progress("Downloading image file...");
    const { filePath, etag } = await downloadUpload(
      imageUrl.key, userId, "Image", constraints.maxBytes, tempFiles,
    );

    await job.progress("Processing image...");
    const { isValid, error } = await imageService.validateImage(filePath);
    if (!isValid) {
      throw new Error(error);
    }
    await job.progress("Finalizing upload...");
    const signedUrl = await finalizeProfilePicture({
      userId,
      sourceKey: imageUrl.key,
      finalKey,
      etag,
      previous,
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
