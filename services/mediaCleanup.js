import { s3Service } from "./s3Service.js";

const references = `
  SELECT url AS reference FROM tracks
  UNION ALL SELECT image_url FROM tracks WHERE image_url IS NOT NULL
  UNION ALL SELECT profile_picture_url FROM users WHERE profile_picture_url IS NOT NULL
`;

export async function referencedMediaKeys(query, storage = s3Service, key = null) {
  const { rows } = await query(
    key === null ? references : `SELECT reference FROM (${references}) AS media
      WHERE reference = $1 OR reference ~* '^https?://' OR left(reference, 1) = '/'`,
    key === null ? [] : [key],
  );
  return new Set(rows.map(({ reference }) => storage.getKeyFromPublicUrl(reference)));
}

export function mediaReviewState({ Key, LastModified }, live, recoveryPending, oldestRecentTime) {
  if (live.has(Key)) return "referenced";
  if (recoveryPending) return "held";
  if (LastModified instanceof Date && LastModified.getTime() <= oldestRecentTime) return "candidate";
  return "recent";
}

export async function deleteDetachedMedia(reference, folder, ownerId) {
  if (typeof reference !== "string" || !reference.startsWith(`${folder}/${ownerId}/`)
      || reference.split("/").some(part => !part || part === "." || part === "..")
      || /[:\\\x00-\x1f]/.test(reference)) return;

  // Legacy URL aliases can still reference the same stored key.
  try {
    const { queryToDatabase } = await import("./dbService.js");
    if (!(await referencedMediaKeys(queryToDatabase, s3Service, reference)).has(reference)) {
      await s3Service.deleteFile(reference);
    }
  } catch {
    console.error("Detached media cleanup deferred. Review the account's storage inventory.");
  }
}
