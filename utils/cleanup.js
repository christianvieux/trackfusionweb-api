import { rm } from "node:fs/promises";

export async function cleanupFiles(files) {
  await Promise.all(files.filter(Boolean).map(async (file) => {
    try {
      await rm(file, { force: true });
    } catch (error) {
      console.error("Unable to remove temporary media file", { code: error.code });
    }
  }));
}
