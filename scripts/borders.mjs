// Finds black borders baked into a video (pillarbox bars on the left/right or
// letterbox bars on the top/bottom) with ffmpeg's cropdetect filter.
//
// Every keyframe of the whole video is checked, and the border is the part
// that stays black in all of them, so a dark scene can't be mistaken for a
// border. Results are cached by file name + size in node_modules/.cache, which
// Netlify keeps between builds, so only new or changed videos get scanned.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const CACHE_FILE = "node_modules/.cache/video-borders.json";
const CACHE_VERSION = 1;
const MIN_BORDER = 4; // px; thinner dark edges are just encoding noise
const MARGIN = 2;     // px; extra trim so the soft edge of a bar never shows

export function findFfmpeg() {
  const works = (bin) => bin && spawnSync(bin, ["-version"], { stdio: "ignore" }).status === 0;
  if (works(process.env.FFMPEG_PATH)) return process.env.FFMPEG_PATH;
  if (works("ffmpeg")) return "ffmpeg";
  try {
    const require = createRequire(import.meta.url);
    const bin = require("ffmpeg-static");
    if (bin && !existsSync(bin)) {
      // npm may skip the package's install script; download the binary now.
      const dir = dirname(require.resolve("ffmpeg-static/package.json"));
      spawnSync(process.execPath, [join(dir, "install.js")], { cwd: dir, stdio: "inherit" });
    }
    if (works(bin)) return bin;
  } catch {}
  return null;
}

export function loadCache() {
  try {
    const c = JSON.parse(readFileSync(CACHE_FILE, "utf8"));
    if (c.version === CACHE_VERSION) return c.videos || {};
  } catch {}
  return {};
}

export function saveCache(videos) {
  try {
    mkdirSync(dirname(CACHE_FILE), { recursive: true });
    writeFileSync(CACHE_FILE, JSON.stringify({ version: CACHE_VERSION, videos }));
  } catch {}
}

// Returns e.g. { top: 74, bottom: 74 } or null when the video has no borders.
export function detectBorders(ffmpeg, path) {
  const r = spawnSync(ffmpeg, [
    "-hide_banner", "-nostdin", "-skip_frame", "nokey", "-i", path,
    "-an", "-sn", "-vf", "cropdetect=limit=24:round=2:reset=1", "-f", "null", "-",
  ], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const out = r.stderr || "";
  const size = out.match(/Video:.*?, (\d{2,5})x(\d{2,5})/);
  if (r.status !== 0 || !size) {
    console.warn(`  could not scan ${path} for borders`);
    return null;
  }
  const W = +size[1], H = +size[2];
  // Union of the non-black area across all keyframes.
  let x1 = W, y1 = H, x2 = -1, y2 = -1;
  for (const m of out.matchAll(/x1:(-?\d+) x2:(-?\d+) y1:(-?\d+) y2:(-?\d+)/g)) {
    const [a, b, c, d] = m.slice(1).map(Number);
    if (b <= a || d <= c) continue; // fully black frame
    x1 = Math.min(x1, a); x2 = Math.max(x2, b);
    y1 = Math.min(y1, c); y2 = Math.max(y2, d);
  }
  if (x2 < 0) return null;
  const raw = { left: x1, right: W - 1 - x2, top: y1, bottom: H - 1 - y2 };
  const crop = {};
  for (const [k, v] of Object.entries(raw)) if (v >= MIN_BORDER) crop[k] = v + MARGIN;
  // Never crop away more than half the picture in either direction.
  if ((crop.left || 0) + (crop.right || 0) > W / 2 || (crop.top || 0) + (crop.bottom || 0) > H / 2) return null;
  return Object.keys(crop).length ? crop : null;
}
