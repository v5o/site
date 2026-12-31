// What is known about every video in /videos, shared by build.mjs and videos.mjs.
//
// videos/videos.json is written by these scripts, not by hand. For each file it
// keeps the size (to notice a replaced video), the YouTube link, and what
// scan.mjs found: where to start and stop, and which borders to hide.
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, extname } from "node:path";
import { scan, SCAN_VERSION } from "./scan.mjs";

export const FOLDER = "videos", LIBRARY = "videos/videos.json";
export const TYPES = { ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/mp4", ".m4v": "video/mp4" };

export const titleOf = (file) => basename(file, extname(file));
export const readJson = (path) => { try { return JSON.parse(readFileSync(path, "utf8")); } catch (e) { if (existsSync(path)) console.warn(`${path} is not valid JSON, ignoring it: ${e.message}`); return {}; } };
export const listVideos = () => (existsSync(FOLDER) ? readdirSync(FOLDER) : [])
  .filter((f) => !f.startsWith(".") && TYPES[extname(f).toLowerCase()]).sort((a, b) => a.localeCompare(b));
export const sizeOf = (file) => statSync(`${FOLDER}/${file}`).size;
export const isCurrent = (entry, size) => !!entry && entry.size === size && entry.scan === SCAN_VERSION;

export function writeLibrary(library) {
  const names = Object.keys(library).sort((a, b) => a.localeCompare(b));
  // One line per video, so changes are easy to read on GitHub.
  writeFileSync(LIBRARY, `{\n${names.map((n) => `  ${JSON.stringify(n)}: ${JSON.stringify(library[n])}`).join(",\n")}\n}\n`);
}

// Checks one video for borders, covers and the like. Null if that fails.
export async function check(ffmpeg, file) {
  try {
    const found = await scan(ffmpeg, `${FOLDER}/${file}`);
    return found && { size: sizeOf(file), scan: SCAN_VERSION, ...found };
  } catch (e) { console.warn(`  could not check ${file}: ${e.message}`); return null; }
}

// One readable line for the logs.
export function describe({ start, end, crops }) {
  const parts = [], sides = (c) => ["left", "top", "right", "bottom"].filter((k) => c[k]).map((k) => `${k} ${c[k]}`).join(", ") || "none";
  if (start) parts.push(`starts at ${start}s`);
  if (end) parts.push(`stops at ${end}s`);
  if (crops?.length === 1) parts.push(`borders hidden: ${sides(crops[0])}`);
  else if (crops) parts.push(`borders hidden, ${crops.length} changes`);
  return parts.join("; ");
}
