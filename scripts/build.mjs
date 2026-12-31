// The build step, on every host: node scripts/build.mjs (Netlify runs it through
// netlify.toml, Cloudflare through scripts/build-cloudflare.mjs).
// 1. Stamps CSS/JS URLs with the commit so caches can't serve stale assets.
// 2. Scans /videos and injects the playlist into index.html. Each video's
//    title is its file name without the extension, e.g.
//    "videos/diegointhedark - 500pts.mp4" -> "diegointhedark - 500pts".
//    An image with the same name (.jpg/.jpeg/.png/.webp) is used as its poster.
// 3. Hides black borders, cover art and dead black at the start or end. What to
//    hide is in videos/videos.json; a video that isn't in there yet is checked
//    now. See scripts/scan.mjs. No host needs anything besides Node for this.
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { extname, basename } from "node:path";
import { detectBorders, loadCache, saveCache, findFfmpeg } from "./borders.mjs";
import { check, describe, isCurrent, LIBRARY, listVideos, readJson, sizeOf, titleOf, TYPES } from "./library.mjs";

const POSTER_EXT = [".jpg", ".jpeg", ".png", ".webp"];
const MINUTES = 8; // hosts stop long builds, so checking new videos never takes longer than this

// videos/crop.json overrides what was found, per title. Borders are in the
// video's own pixels, times in seconds:
//   { "SEMATARY - WILLOWS": { "left": 242, "right": 242 } }   use these borders
//   { "Some Title": { "start": 4, "end": 180 } }              play this part
//   { "Some Title": false }                                   leave it as it is
const manual = readJson("videos/crop.json"), library = readJson(LIBRARY), cache = loadCache();
const files = listVideos(), stop = Date.now() + MINUTES * 60_000;
let ffmpeg;

async function found(file) {
  const size = sizeOf(file), key = `${file}:${size}`;
  if (isCurrent(library[file], size)) return library[file];
  if (isCurrent(cache[key], size)) return cache[key];
  if (ffmpeg === undefined) {
    ffmpeg = findFfmpeg();
    if (!ffmpeg) console.warn("ffmpeg not available: new videos can't be checked for borders (crop.json still applies)");
  }
  const old = library[file]?.size === size ? library[file] : null; // checked with older rules, still fine to use
  if (!ffmpeg) return old ?? {};
  console.log(`Checking new video: ${file}`);
  const entry = Date.now() < stop ? await check(ffmpeg, file) : null;
  if (entry) return (cache[key] = entry);
  if (old) return old;
  const quick = detectBorders(ffmpeg, "videos/" + file); // out of time: look at the borders only
  return quick ? { crops: [{ at: 0, ...quick }] } : {};
}

const images = files.length ? readdirSync("videos").filter((f) => POSTER_EXT.includes(extname(f).toLowerCase())) : [];
const videos = [];
for (const f of files) {
  const title = titleOf(f), poster = images.find((p) => basename(p, extname(p)) === title);
  let { start, end, crops } = await found(f);
  const own = manual[title];
  if (own === false) start = end = crops = undefined;
  else if (own) {
    if ("start" in own) start = own.start;
    if ("end" in own) end = own.end;
    const sides = Object.entries(own).filter(([k]) => ["left", "right", "top", "bottom"].includes(k));
    if (sides.length) crops = [{ at: 0, ...Object.fromEntries(sides) }];
  }
  videos.push({
    title: title.trim(),
    src: "videos/" + encodeURIComponent(f),
    type: TYPES[extname(f).toLowerCase()],
    ...(poster ? { poster: "videos/" + encodeURIComponent(poster) } : {}),
    ...(start ? { start } : {}), ...(end ? { end } : {}), ...(crops ? { crops } : {}),
  });
}
saveCache(cache);

console.log(`Playlist: ${videos.length} video(s)`);
for (const v of videos) { const d = describe(v); console.log("  -", v.title + (d ? ` (${d})` : "")); }

// Any host's name for the commit, else git's, else the time of the build.
function commit() {
  const e = process.env, id = e.COMMIT_REF || e.WORKERS_CI_COMMIT_SHA || e.CF_PAGES_COMMIT_SHA || e.VERCEL_GIT_COMMIT_SHA || e.RENDER_GIT_COMMIT || e.GITHUB_SHA;
  if (id) return id;
  try { return execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return String(Date.now()); }
}
const json = JSON.stringify(videos).replace(/</g, "\\u003c");

let html = readFileSync("index.html", "utf8");
html = html.replaceAll("__BUILD_ID__", commit()).replace("/*__VIDEOS__*/[]", () => json);
writeFileSync("index.html", html);

for (const t of Object.keys(manual)) if (!files.some((f) => titleOf(f) === t)) console.warn(`crop.json: no video titled "${t}"`);
