import { setImmediate } from "node:timers/promises";
import { s3Service } from "./s3Service.js";

const ARTWORK_BATCH_SIZE = 32;

export async function authorizeMediaReference(reference) {
  if (!reference) return reference;
  return s3Service.generateSecureUrl(reference, 3600);
}

export async function authorizeTrackArtwork(track) {
  if (!track?.image_url) return track;
  return {
    ...track,
    image_url: await authorizeMediaReference(track.image_url),
  };
}

export async function authorizeTrackArtworkList(tracks) {
  // Legacy lists have no page limit. Bound the live signing requests and
  // let Node handle other I/O between batches even when signing runs locally.
  const result = [];
  for (let start = 0; start < tracks.length; start += ARTWORK_BATCH_SIZE) {
    if (start > 0) await setImmediate();
    const batch = tracks.slice(start, start + ARTWORK_BATCH_SIZE);
    const signed = await Promise.all(batch.map(authorizeTrackArtwork));
    result.push(...signed);
  }
  return result;
}
