import assert from "node:assert/strict";
import sharp from "sharp";
import dotenv from "dotenv";
import { execFileSync } from "child_process";
import http from "node:http";
import https from "node:https";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import os from "os";
import path from "path";
import { s3Service } from "../services/s3Service.js";
import { getUploadConstraints } from "../utils/uploadConstraints.js";

dotenv.config();

const apiBaseUrl =
  process.env.API_BASE_URL ||
  `http://127.0.0.1:${process.env.LOCAL_API_PORT || 8081}`;
const apiBasePath = process.env.API_BASE_PATH || "";
const browserOrigin = process.env.API_BROWSER_ORIGIN;
const mailpitBaseUrl =
  process.env.MAILPIT_BASE_URL ||
  `http://127.0.0.1:${process.env.LOCAL_MAILPIT_UI_PORT || 8025}`;
const uniqueSuffix = Date.now().toString(36);
const email = `registration-${uniqueSuffix}@example.com`;
const username = `e2e_${uniqueSuffix}`.slice(0, 20);
const initialPassword = `Local-${uniqueSuffix}-password`;
const resetPassword = `Reset-${uniqueSuffix}-password`;
const cookies = new Map();

function updateCookies(response) {
  for (const header of response.headers.getSetCookie()) {
    const pair = header.split(";", 1)[0];
    const separator = pair.indexOf("=");
    cookies.set(pair.slice(0, separator), pair.slice(separator + 1));
  }
}

function cookieHeader() {
  return [...cookies].map(([name, value]) => `${name}=${value}`).join("; ");
}

async function rawApiRequest(
  path,
  { method = "GET", body, useCookies = true, captureCookies = useCookies, cookie = cookieHeader() } = {},
) {
  const response = await fetch(`${apiBaseUrl}${apiBasePath}${path}`, {
    method,
    headers: {
      Accept: "application/json",
      ...(browserOrigin && { Origin: browserOrigin }),
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(useCookies && cookie ? { Cookie: cookie } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (captureCookies) updateCookies(response);
  const payload = await response.json();
  return { response, payload };
}

async function apiRequest(path, options) {
  const { response, payload } = await rawApiRequest(path, options);
  if (!response.ok) {
    throw new Error(
      `${options?.method || "GET"} ${path} failed with HTTP ${response.status}: ${payload.error}`,
    );
  }
  return { response, payload };
}

async function findCapturedMessage(subject, afterTime, recipient = email) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const response = await fetch(`${mailpitBaseUrl}/api/v1/messages`);
    if (!response.ok) throw new Error(`Mailpit API failed with HTTP ${response.status}`);
    const inbox = await response.json();
    const summary = inbox.messages.find(
      (message) =>
        message.Subject === subject &&
        JSON.stringify(message.To).includes(recipient) &&
        new Date(message.Created).getTime() >= afterTime,
    );
    if (summary) {
      const detailResponse = await fetch(
        `${mailpitBaseUrl}/api/v1/message/${summary.ID}`,
      );
      if (!detailResponse.ok) {
        throw new Error(`Mailpit message lookup failed with HTTP ${detailResponse.status}`);
      }
      return detailResponse.json();
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Mailpit did not capture: ${subject}`);
}

async function createUpload(fileName, contentType, body, claimedSize = body.byteLength) {
  const { payload: upload } = await apiRequest("/aws/presigned-url", {
    method: "POST",
    body: { fileName, contentType, size: claimedSize },
  });
  const uploadResponse = await fetch(upload.uploadUrl, {
    method: "PUT",
    headers: { "Content-Type": contentType },
    body,
  });
  if (!uploadResponse.ok) {
    throw new Error(`Browser upload failed with HTTP ${uploadResponse.status}`);
  }
  return upload;
}

async function waitForUpload(path, expectedState = "completed") {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const { payload } = await apiRequest(path);
    if (payload.state === expectedState) {
      return expectedState === "completed" ? payload.result : payload;
    }
    if (payload.state === "completed") {
      throw new Error("Invalid media unexpectedly completed processing");
    }
    if (payload.state === "failed") {
      throw new Error(`Media worker failed: ${payload.error}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (expectedState === "failed") throw new Error("Failed-media verification timed out");
  throw new Error("Media worker verification timed out");
}

function createWavBuffer() {
  const sampleRate = 44_100;
  const sampleCount = sampleRate;
  const dataSize = sampleCount * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVEfmt ", 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(dataSize, 40);
  for (let sample = 0; sample < sampleCount; sample += 1) {
    const value = Math.sin((2 * Math.PI * 440 * sample) / sampleRate);
    buffer.writeInt16LE(Math.round(value * 8_000), 44 + sample * 2);
  }
  return buffer;
}

function createM4aBuffer() {
  const directory = mkdtempSync(path.join(os.tmpdir(), "trackfusion-m4a-"));
  const wavPath = path.join(directory, "source.wav");
  const m4aPath = path.join(directory, "verification.m4a");

  try {
    writeFileSync(wavPath, createWavBuffer());
    execFileSync("ffmpeg", [
      "-loglevel",
      "error",
      "-y",
      "-i",
      wavPath,
      "-c:a",
      "aac",
      m4aPath,
    ]);
    return readFileSync(m4aPath);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

async function requestRegistrationCode(recipient, { checkCooldown = false } = {}) {
  const requestedAt = Date.now() - 1_000;
  const request = { method: "POST", body: { email: recipient, purpose: "registration" } };
  await apiRequest("/otp/generate", request);
  if (checkCooldown) {
    const cooldown = await rawApiRequest("/otp/generate", request);
    if (cooldown.response.status !== 429) {
      throw new Error("Registration resend cooldown was not enforced");
    }
  }

  const message = await findCapturedMessage("Verify your TrackFusionWeb email", requestedAt, recipient);
  const code = message.Text.match(/\b\d{6}\b/)?.[0];
  if (!code) throw new Error("Registration email did not contain a verification code");
  return code;
}

async function verifyRegistrationCode(recipient, code) {
  const { payload } = await apiRequest("/otp/verify", {
    method: "POST",
    body: { email: recipient, otp_code: code, purpose: "registration" },
  });
  if (!payload.registrationGrant) {
    throw new Error("OTP verification did not return a registration grant");
  }
  return payload.registrationGrant;
}

async function verifyRegistrationSession() {
  const otpCode = await requestRegistrationCode(email);
  await verifyRegistrationCode(email, otpCode);

  // Exercise the legacy client that relies on the session for its grant.
  const registration = await apiRequest("/users/register", {
    method: "POST",
    body: { email, username, password: initialPassword, otp_code: otpCode },
  });
  if (registration.response.status !== 201 || registration.payload.user?.email !== email) {
    throw new Error("Registration did not create an authenticated user");
  }

  const session = await apiRequest("/auth/session");
  if (session.payload.user?.email !== email) {
    throw new Error("Registration session was not authenticated");
  }

  await apiRequest("/auth/logout", { method: "POST" });
  cookies.clear();
  await apiRequest("/auth/login", {
    method: "POST",
    body: { email, password: initialPassword },
  });
}

async function verifyPasswordReset() {
  const resetRequestedAt = Date.now() - 1_000;
  await apiRequest("/auth/forgot-password", {
    method: "POST",
    body: { email },
  });
  const resetMessage = await findCapturedMessage(
    "Reset your TrackFusionWeb password",
    resetRequestedAt,
  );
  const resetToken = resetMessage.Text.match(/\/reset-password\/([A-Za-z0-9_-]+)/)?.[1];
  if (!resetToken) throw new Error("Password-reset email did not contain a reset token");

  await apiRequest(`/auth/verify-reset-token/${resetToken}`);
  await apiRequest(`/auth/reset-password/${resetToken}`, {
    method: "POST",
    body: { password: resetPassword },
  });
  await apiRequest("/auth/logout", { method: "POST" });
  cookies.clear();
  const finalLogin = await apiRequest("/auth/login", {
    method: "POST",
    body: { email, password: resetPassword },
  });
  return finalLogin.payload.user.id;
}

async function verifyProfileUpload() {
  const profileImage = await sharp({
    create: {
      width: 256,
      height: 256,
      channels: 3,
      background: { r: 65, g: 38, b: 120 },
    },
  }).png().toBuffer();
  const imageUpload = await createUpload("profile.png", "image/png", profileImage);
  const profileJob = await apiRequest("/upload/profile-picture", {
    method: "POST",
    body: { imageUrl: imageUpload },
  });
  const profileUrl = await waitForUpload(
    `/upload/profile-picture-status/${profileJob.payload.jobId}`,
  );
  const profileResponse = await fetch(profileUrl);
  if (!profileResponse.ok || (await profileResponse.arrayBuffer()).byteLength === 0) {
    throw new Error("Processed profile picture was not browser-accessible");
  }
}

async function verifyInterruptedUpload() {
  const interruptedAudio = createWavBuffer();
  const interruptedUpload = await apiRequest("/aws/presigned-url", {
    method: "POST",
    body: {
      fileName: "interrupted.wav",
      type: "track",
      contentType: "audio/wav",
      size: interruptedAudio.length,
    },
  });
  const interruptedUrl = new URL(interruptedUpload.payload.uploadUrl);
  const transport = interruptedUrl.protocol === "https:" ? https : http;
  await new Promise((resolve, reject) => {
    const aborted = new Error("Fixture interrupted the PUT");
    const put = transport.request(interruptedUrl, {
      method: "PUT",
      headers: { "content-type": "audio/wav", "content-length": interruptedAudio.length },
    }, (response) => {
      response.resume();
      reject(new Error("Storage responded before the interrupted PUT was aborted"));
    });
    put.on("error", (error) => error === aborted ? resolve() : reject(error));
    put.write(interruptedAudio.subarray(0, 44), () => put.destroy(aborted));
  });
  const interrupted = await rawApiRequest("/upload/track", {
    method: "POST",
    body: { name: "Interrupted PUT", trackUrl: { key: interruptedUpload.payload.key } },
  });
  if (interrupted.response.status !== 400 || interrupted.payload.error?.code !== "UPLOAD_EXPIRED") {
    throw new Error("Interrupted direct upload was accepted for finalization");
  }
}

async function verifyTrackUpload(constraints) {
  const boundaryArtwork = await sharp({
    create: {
      width: constraints.image.minWidth,
      height: constraints.image.minHeight,
      channels: 3,
      background: { r: 25, g: 110, b: 70 },
    },
  }).png().toBuffer();
  const artworkUpload = await createUpload(
    "cover boundary.png",
    "image/png",
    boundaryArtwork,
  );
  await verifyInterruptedUpload();

  const wavUpload = await createUpload(
    "vérification space.wav",
    "audio/wav",
    createWavBuffer(),
  );
  const trackJob = await apiRequest("/upload/track", {
    method: "POST",
    body: {
      trackUrl: wavUpload,
      imageUrl: artworkUpload,
      name: "Été — local portability verification 🎵",
      artist: "TrackFusionWeb",
      description: "Local-only integration check",
      is_private: false,
      bpm: 120,
    },
  });
  const track = await waitForUpload(`/upload/track-status/${trackJob.payload.jobId}`);
  const duplicate = await apiRequest("/upload/track", {
    method: "POST",
    body: { trackUrl: wavUpload, name: "Duplicate upload" },
  });
  if (duplicate.response.status !== 202 || duplicate.payload.jobId !== trackJob.payload.jobId) {
    throw new Error("Resubmission after finalization did not return the existing job");
  }
  const playback = await apiRequest(`/tracks/${track.id}/authorized-url`);
  const audioResponse = await fetch(playback.payload.url);
  const audioBytes = Buffer.from(await audioResponse.arrayBuffer());
  if (!audioResponse.ok || audioBytes.length < 44) {
    throw new Error("Processed audio track was not browser-accessible");
  }
  const range = await fetch(playback.payload.url, { headers: { Range: "bytes=0-43" } });
  assert.equal(range.status, 206, "Signed playback must support seeking");
  assert.deepEqual(Buffer.from(await range.arrayBuffer()), audioBytes.subarray(0, 44));
  if (!track.image_url) throw new Error("Boundary artwork was not persisted");
  const artworkResponse = await fetch(track.image_url);
  if (!artworkResponse.ok || (await artworkResponse.arrayBuffer()).byteLength === 0) {
    throw new Error("Processed boundary artwork was not browser-accessible");
  }
  return track;
}

async function verifyRejectedMedia(constraints) {
  const corruptUpload = await createUpload(
    "corrupt.wav",
    "audio/wav",
    Buffer.from("not audio"),
  );
  const corruptJob = await apiRequest("/upload/track", {
    method: "POST",
    body: { trackUrl: corruptUpload, name: "Corrupt media check" },
  });
  const corruptFailure = await waitForUpload(
    `/upload/track-status/${corruptJob.payload.jobId}`,
    "failed",
  );
  if (corruptFailure.code !== "INVALID_AUDIO" || corruptFailure.attemptsMade !== 1) {
    throw new Error("Corrupt audio was not reported as a single-attempt permanent failure");
  }

  const oversizedTrack = await createUpload(
    "oversized-artwork-check.wav",
    "audio/wav",
    createWavBuffer(),
  );
  const oversizedArtwork = await createUpload(
    "oversized.png",
    "image/png",
    Buffer.alloc(constraints.image.maxBytes + 1),
    1,
  );
  const oversizedResponse = await rawApiRequest("/upload/track", {
    method: "POST",
    body: {
      trackUrl: oversizedTrack,
      imageUrl: oversizedArtwork,
      name: "Oversized artwork check",
    },
  });
  if (
    oversizedResponse.response.status !== 400 ||
    oversizedResponse.payload.error?.code !== "IMAGE_TOO_LARGE"
  ) {
    throw new Error("Trusted object-size verification did not reject oversized artwork");
  }
  const [rejectedTrackObject, rejectedArtworkObject] = await Promise.all([
    s3Service.getMetadata(oversizedTrack.key),
    s3Service.getMetadata(oversizedArtwork.key),
  ]);
  if (!rejectedTrackObject.exists || !rejectedArtworkObject.exists) {
    throw new Error("Rejected upload staging was removed before its cleanup grace period");
  }
}

async function verifyFeedbackLimits() {
  const feedback = await apiRequest("/feedback", {
    method: "POST",
    body: {
      category: "feedback",
      source: "general",
      description: "Local feedback persistence verification.",
      pagePath: "/upload",
    },
  });
  if (!feedback.payload.reportId) {
    throw new Error("Feedback persistence did not return a saved report ID");
  }
  for (let reportIndex = 0; reportIndex < 4; reportIndex += 1) {
    await apiRequest("/feedback", {
      method: "POST",
      body: {
        category: reportIndex === 0 ? "bug" : "feature",
        source: reportIndex === 0 ? "error" : "general",
        description: `Local feedback rate-limit verification ${reportIndex}.`,
        ...(reportIndex === 0
          ? {
              errorCode: "PROCESSING_FAILED",
              referenceId: "req_123e4567-e89b-42d3-a456-426614174000",
            }
          : {}),
        pagePath: "/upload",
      },
    });
  }
  const rateLimitedFeedback = await rawApiRequest("/feedback", {
    method: "POST",
    body: {
      category: "feedback",
      description: "This sixth report should be rate limited.",
    },
  });
  if (rateLimitedFeedback.response.status !== 429) {
    throw new Error("Feedback rate limiting did not reject the sixth report");
  }
}

async function verifyTrackEditsAndFavorites(track) {
  const ownedTracks = await apiRequest("/tracks/user?paginated=true&page=1&limit=100");
  if (!ownedTracks.payload.tracks.some((ownedTrack) => ownedTrack.id === track.id)) {
    throw new Error("Completed upload did not appear in the owner's track list");
  }

  const likes = await Promise.all([1, 2].map(() => apiRequest("/tracks/favorites", {
    method: "POST",
    body: { trackId: track.id },
  })));
  if (!likes[0].payload.id || likes[0].payload.id !== likes[1].payload.id) {
    throw new Error("Concurrent favorites did not return the same interaction");
  }
  const favorites = await apiRequest("/tracks/favorites");
  if (!favorites.payload.some((favorite) => favorite.id === track.id)) {
    throw new Error("Favorited track did not appear in the user's favorites");
  }
  const firstPage = await apiRequest("/tracks/favorites?paginated=true&page=1&limit=1");
  assert.equal(firstPage.payload.pageInfo.totalCount, 1);
  assert.deepEqual(firstPage.payload.tracks.map(item => item.id), [track.id]);
  assert.equal("total_count" in firstPage.payload.tracks[0], false);

  const pastEnd = await apiRequest("/tracks/favorites?paginated=true&page=2&limit=1");
  assert.equal(pastEnd.payload.pageInfo.totalCount, 1);
  assert.deepEqual(pastEnd.payload.tracks, []);

  await apiRequest("/tracks/favorites", {
    method: "DELETE",
    body: { trackId: track.id },
  });
  const favoritesAfterRemoval = await apiRequest("/tracks/favorites");
  if (favoritesAfterRemoval.payload.some((favorite) => favorite.id === track.id)) {
    throw new Error("Unfavorited track remained in the user's favorites");
  }

  const updatedTrack = await apiRequest(`/tracks/${track.id}`, {
    method: "PUT",
    body: {
      name: "Updated local portability verification",
      description: "",
      is_private: false,
    },
  });
  if (
    updatedTrack.payload.name !== "Updated local portability verification" ||
    updatedTrack.payload.description !== ""
  ) {
    throw new Error("Owned-track metadata update was not persisted");
  }
}

async function verifyM4aPlayback() {
  const m4aUpload = await createUpload(
    "verification.m4a",
    "audio/mp4",
    createM4aBuffer(),
  );
  const m4aJob = await apiRequest("/upload/track", {
    method: "POST",
    body: {
      trackUrl: m4aUpload,
      name: "M4A upload regression verification",
      artist: "TrackFusionWeb",
      description: "Local-only M4A integration check",
      is_private: true,
      category: "Music",
      genre: "Electronic",
      mood: "Energetic",
      bpm: 120,
    },
  });
  const m4aTrack = await waitForUpload(
    `/upload/track-status/${m4aJob.payload.jobId}`,
  );
  const m4aPlayback = await apiRequest(
    `/tracks/${m4aTrack.id}/authorized-url`,
  );
  const m4aResponse = await fetch(m4aPlayback.payload.url);
  if (!m4aResponse.ok || (await m4aResponse.arrayBuffer()).byteLength === 0) {
    throw new Error("Processed M4A track was not browser-accessible");
  }
}

async function verifyPublicProfile(userId) {
  const publicProfile = await apiRequest(
    `/users/info/${userId}`,
  );
  if (!publicProfile.payload.profile_picture_url) {
    throw new Error("Profile picture reference was not persisted");
  }
}

async function verifySingleUseRegistration() {
  const invalidEmail = await rawApiRequest("/otp/generate", {
    method: "POST",
    body: { email: "not-an-email", purpose: "registration" },
  });
  if (invalidEmail.response.status !== 400) {
    throw new Error("Invalid registration email was not rejected");
  }

  const concurrentEmail = `concurrent-${uniqueSuffix}@example.com`;
  const concurrentCode = await requestRegistrationCode(concurrentEmail, { checkCooldown: true });
  const grant = await verifyRegistrationCode(concurrentEmail, concurrentCode);
  const replay = await rawApiRequest("/otp/verify", {
    method: "POST",
    body: {
      email: concurrentEmail,
      otp_code: concurrentCode,
      purpose: "registration",
    },
  });
  if (replay.response.status !== 400) {
    throw new Error("Consumed verification code was reusable");
  }

  const concurrentBody = {
    email: concurrentEmail,
    username: `race_${uniqueSuffix}`.slice(0, 20),
    password: initialPassword,
    registration_grant: grant,
  };
  const concurrentResults = await Promise.all([
    rawApiRequest("/users/register", {
      method: "POST",
      body: concurrentBody,
      useCookies: false,
    }),
    rawApiRequest("/users/register", {
      method: "POST",
      body: concurrentBody,
      useCookies: false,
    }),
  ]);
  const concurrentStatuses = concurrentResults
    .map(({ response }) => response.status)
    .sort((left, right) => left - right);
  if (concurrentStatuses.join(",") !== "201,400") {
    throw new Error(`Concurrent registration was not single-use: ${concurrentStatuses}`);
  }
  return concurrentEmail;
}

async function verifyRegistrationRollback() {
  const duplicateEmail = `duplicate-${uniqueSuffix}@example.com`;
  const duplicateCode = await requestRegistrationCode(duplicateEmail);
  const grant = await verifyRegistrationCode(duplicateEmail, duplicateCode);
  const duplicateUsername = await rawApiRequest("/users/register", {
    method: "POST",
    body: {
      email: duplicateEmail,
      username,
      password: initialPassword,
      registration_grant: grant,
    },
    useCookies: false,
  });
  if (duplicateUsername.response.status !== 409) {
    throw new Error("Duplicate username was not rejected by the database");
  }
  const retryAfterConflict = await rawApiRequest("/users/register", {
    method: "POST",
    body: {
      email: duplicateEmail,
      username: `retry_${uniqueSuffix}`.slice(0, 20),
      password: initialPassword,
      registration_grant: grant,
    },
    useCookies: false,
  });
  if (retryAfterConflict.response.status !== 201) {
    throw new Error("Failed registration consumed its registration grant");
  }
}

async function verifySessionRotationAndPrivacy(track, listenerEmail) {
  // Switching accounts must invalidate the previous Redis session.
  const previousCookies = cookieHeader();
  await apiRequest("/auth/login", { method: "POST", body: { email: listenerEmail, password: initialPassword } });
  const previousSession = await apiRequest("/auth/session", { cookie: previousCookies, captureCookies: false });
  assert.equal(previousSession.payload.user, null, "The previous session remained authenticated");

  // A later privacy change must also hide the track from previous listeners.
  await apiRequest("/tracks/favorites", { method: "POST", body: { trackId: track.id } });
  await apiRequest("/auth/login", { method: "POST", body: { email, password: resetPassword } });
  await apiRequest(`/tracks/${track.id}`, {
    method: "PUT",
    body: { name: "Private verification track", description: "", is_private: true },
  });
  await apiRequest("/auth/login", { method: "POST", body: { email: listenerEmail, password: initialPassword } });
  const privateLike = await rawApiRequest("/tracks/favorites", { method: "POST", body: { trackId: track.id } });
  const privatePlayback = await rawApiRequest(`/tracks/${track.id}/authorized-url`);
  const visibleFavorites = await apiRequest("/tracks/favorites");
  const favoritePage = await apiRequest("/tracks/favorites?paginated=true&page=1");
  if (privateLike.response.status !== 404 || privatePlayback.response.status !== 403 ||
      visibleFavorites.payload.length || favoritePage.payload.pageInfo.totalCount !== 0) {
    throw new Error("A listener retained access to another user's private track");
  }
}

async function verifyAttemptLimit() {
  const attemptEmail = `attempts-${uniqueSuffix}@example.com`;
  const attemptCode = await requestRegistrationCode(attemptEmail);
  const invalidAttemptCode = attemptCode === "000000" ? "000001" : "000000";
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const invalidAttempt = await rawApiRequest("/otp/verify", {
      method: "POST",
      body: {
        email: attemptEmail,
        otp_code: invalidAttemptCode,
        purpose: "registration",
      },
    });
    if (invalidAttempt.response.status !== 400) {
      throw new Error("Invalid verification code attempt was not rejected");
    }
  }
  const limitedOtp = await rawApiRequest("/otp/verify", {
    method: "POST",
    body: { email: attemptEmail, otp_code: attemptCode, purpose: "registration" },
  });
  if (limitedOtp.response.status !== 400) {
    throw new Error("Verification code remained usable after the attempt limit");
  }
}

// These checks share the browser cookie jar. Finish the owner's checks
// before logging in as the listener to test the privacy change.
await verifyRegistrationSession();
const ownerId = await verifyPasswordReset();
const { payload: constraints } = await apiRequest("/upload/constraints");
assert.deepEqual(constraints, getUploadConstraints(), "Upload policy differs from the local configuration");

await verifyProfileUpload();
const track = await verifyTrackUpload(constraints);
await verifyRejectedMedia(constraints);
await verifyFeedbackLimits();
await verifyTrackEditsAndFavorites(track);
await verifyM4aPlayback();
await verifyPublicProfile(ownerId);

const listenerEmail = await verifySingleUseRegistration();
await verifyRegistrationRollback();
await verifySessionRotationAndPrivacy(track, listenerEmail);
await verifyAttemptLimit();

console.log(JSON.stringify({
  registration: true,
  authenticatedSession: true,
  logoutAndLogin: true,
  localEmailCapture: true,
  passwordReset: true,
  profileUpload: true,
  uploadConstraints: true,
  boundaryArtwork: true,
  optionalArtwork: true,
  optionalMetadata: true,
  unicodeFilenameAndTitle: true,
  oversizedArtworkRejectedAndRetainedForCleanup: true,
  permanentMediaFailureSingleAttempt: true,
  audioUpload: true,
  m4aUpload: true,
  workerProcessing: true,
  signedMediaRetrieval: true,
  signedRangeRequest: true,
  previousSessionInvalidated: true,
  privateFavoritesHidden: true,
  ownedTrackListing: true,
  ownedTrackUpdate: true,
  favoriteAddAndRemove: true,
  invalidEmailRejected: true,
  otpReplayRejected: true,
  otpAttemptLimit: true,
  resendCooldown: true,
  concurrentRegistrationSingleUse: true,
  duplicateUsernameRejected: true,
  failedTransactionRolledBack: true,
  feedbackPersistence: true,
  contextualErrorReport: true,
  feedbackRateLimit: true,
}));
