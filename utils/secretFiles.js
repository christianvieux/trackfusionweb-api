import { readFileSync } from "node:fs";

// Read mounted secrets before importing modules that capture environment settings.
export function loadSecretFiles(names) {
  for (const name of names) {
    const file = process.env[`${name}_FILE`];
    if (!file || process.env[name] !== undefined) continue;
    try {
      process.env[name] = readFileSync(file, "utf8").replace(/\r?\n$/, "");
      if (!process.env[name]) throw new Error("Empty secret");
    } catch {
      throw new Error(`Unable to read ${name}_FILE`);
    }
  }
}
