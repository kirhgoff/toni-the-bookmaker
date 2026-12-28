import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

/** `path.resolve` for runtime data. Turbopack would otherwise treat these paths as build assets and trace the whole project. */
export function dataPath(...parts: string[]) {
  return resolve(/* turbopackIgnore: true */ ...parts);
}

export const webDataRoot = () => dataPath(process.env.AUDIOBOOK_WEB_DATA ?? ".toni-web");
export const jobsRoot = () => dataPath(webDataRoot(), "jobs");
export const narratorsRoot = () => dataPath(webDataRoot(), "narrators");
export const previewsRoot = () => dataPath(webDataRoot(), "previews");
export const libraryRoot = () => dataPath(process.env.AUDIOBOOK_LIBRARY ?? dataPath(webDataRoot(), "library"));

export function ensurePrivateDir(path: string) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
}

export function isOpaqueId(id: string) {
  return /^[0-9a-f-]{36}$/.test(id);
}

export function writeJsonAtomic(path: string, value: unknown) {
  const temporary = `${path}.tmp`;
  writeFileSync(temporary, JSON.stringify(value, null, 2), { mode: 0o600 });
  renameSync(temporary, path);
}
