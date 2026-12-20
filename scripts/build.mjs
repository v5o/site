// Runs on every Netlify deploy (see netlify.toml).
// 1. Stamps CSS/JS URLs with the commit so caches can't serve stale assets.
// 2. Scans /videos and injects the playlist into index.html. Each video's
//    title is its file name without the extension, e.g.
//    "videos/diegointhedark - 500pts.mp4" -> "diegointhedark - 500pts".
//    An image with the same name (.jpg/.jpeg/.png/.webp) is used as its poster.
// 3. Checks every video for black borders baked into the picture (left/right
//    pillarbox or top/bottom letterbox) so the player can zoom them off screen.
//    See scripts/borders.mjs.
import { readFileSync, writeFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { extname, basename } from "node:path";
import { detectBorders, loadCache, saveCache, findFfmpeg } from "./borders.mjs";

const VIDEO_EXT = { ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/mp4", ".m4v": "video/mp4" };
const POSTER_EXT = [".jpg", ".jpeg", ".png", ".webp"];

// Borders are found automatically. videos/crop.json can override that per
// title, in the video's own pixels:
//   { "SEMATARY - WILLOWS": { "left": 242, "right": 242 } }   use these sizes
//   { "Some Title": false }                                   never crop
const crops = existsSync("videos/crop.json") ? JSON.parse(readFileSync("videos/crop.json", "utf8")) : {};

const files = existsSync("videos") ? readdirSync("videos") : [];
const ffmpeg = findFfmpeg();
if (!ffmpeg) console.warn("ffmpeg not available: skipping automatic border detection (crop.json still applies)");
const cache = loadCache();

const videos = files
  .filter((f) => !f.startsWith(".") && VIDEO_EXT[extname(f).toLowerCase()])
  .sort((a, b) => a.localeCompare(b))
  .map((f) => {
    const title = basename(f, extname(f));
    const poster = files.find((p) => basename(p, extname(p)) === title && POSTER_EXT.includes(extname(p).toLowerCase()));
    let crop = null, how = "";
    if (title in crops) {
      crop = crops[title] || null;
      how = crop ? "crop.json" : "";
    } else if (ffmpeg) {
      const path = "videos/" + f;
      const key = f + ":" + statSync(path).size;
      if (!(key in cache)) cache[key] = detectBorders(ffmpeg, path);
      crop = cache[key];
      how = crop ? "auto" : "";
    }
    return {
      title,
      src: "videos/" + encodeURIComponent(f),
      type: VIDEO_EXT[extname(f).toLowerCase()],
      ...(poster ? { poster: "videos/" + encodeURIComponent(poster) } : {}),
      ...(crop ? { crop, cropSource: how } : {}),
    };
  });
saveCache(cache);

console.log(`Playlist: ${videos.length} video(s)`);
for (const v of videos) {
  const c = v.crop;
  console.log("  -", v.title, c ? `(cropped, ${v.cropSource}: ${["left", "right", "top", "bottom"].filter((k) => c[k]).map((k) => k + " " + c[k]).join(", ")})` : "");
  delete v.cropSource;
}

const buildId = process.env.COMMIT_REF || "dev";
const json = JSON.stringify(videos).replace(/</g, "\\u003c");

let html = readFileSync("index.html", "utf8");
html = html.replaceAll("__BUILD_ID__", buildId).replace("/*__VIDEOS__*/[]", json);
writeFileSync("index.html", html);

for (const t of Object.keys(crops)) if (!videos.some((v) => v.title === t)) console.warn(`crop.json: no video titled "${t}"`);
