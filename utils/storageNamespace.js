const legacyRoots = new Set(["uploads", "tracks", "covers", "profiles", "albums", "health"]);

export function storageKeyPrefix(environment) {
  const prefix = environment.STORAGE_KEY_PREFIX;
  if (prefix === undefined || prefix === "") return "";
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(prefix) || legacyRoots.has(prefix)) {
    throw new Error("STORAGE_KEY_PREFIX must be a separate lowercase storage namespace");
  }
  return prefix + "/";
}
