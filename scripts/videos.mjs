// Keeps /videos up to date. Works on any computer or server with Node:
//
//   npm install                                 once
//   node scripts/videos.mjs                     do everything that is still to do
//   node scripts/videos.mjs LINK                add a YouTube video
//   node scripts/videos.mjs LINK "Artist - Song"    ... with a name of your own
//
// 1. Reads videos/youtube.txt and downloads every link that is new, under
//    25 MB, named "Artist - Song" (see names.mjs).
// 2. Checks every new video for borders, cover art and dead black (scan.mjs).
// 3. Writes the results to videos/videos.json.
//
// On GitHub, .github/workflows/videos.yml runs this whenever /videos changes.
// auto.sh does the same on your own computer, for when YouTube refuses GitHub's.
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { findFfmpeg } from "./borders.mjs";
import { check, describe, FOLDER, isCurrent, LIBRARY, listVideos, readJson, sizeOf, titleOf, writeLibrary } from "./library.mjs";
import { fileName, videoName } from "./names.mjs";

const LIST = `${FOLDER}/youtube.txt`;
const LIMIT = 25_000_000;   // bytes; GitHub's upload page and Cloudflare both stop at 25 MB
const LEAST_KBPS = 220;     // below this a picture isn't worth keeping
const NOTE = "# not downloaded: ";

class Gone extends Error {} // trying again won't help

// ------------------------------------------------------------------ the list

const HEAD = `# YouTube links of the videos in this folder.
#
# To add a video, put its link on a new line. It is downloaded, named and
# checked by itself, and the name appears behind the link. To choose the name
# yourself, write it behind the link, or change it there later.
`;
const idOf = (text) => text.match(/(?:youtu\.be\/|youtube(?:-nocookie)?\.com\/(?:watch\?(?:\S*&)?v=|shorts\/|embed\/|live\/|v\/))([\w-]{11})(?![\w-])/)?.[1];
const linkOf = (id) => `https://www.youtube.com/watch?v=${id}`;

function readList() {
  const text = existsSync(LIST) ? readFileSync(LIST, "utf8") : HEAD;
  return text.replace(/^\uFEFF/, "").trimEnd().split(/\r?\n/).map((line) => {
    const id = line.trimStart().startsWith("#") ? null : idOf(line);
    if (!id) return { text: line };
    let name = line.replace(/^.*?\S*[\w-]{11}\S*/, "").trim(), note = "";
    if (name.includes(NOTE)) [name, note] = name.split(NOTE).map((s) => s.trim());
    return { id, name: name.replace(/^[-–—|,;:\s]+/, ""), note };
  });
}
function writeList(rows) {
  while (rows.length && !rows.at(-1).id && !rows.at(-1).text.trim()) rows.pop();
  writeFileSync(LIST, rows.map((r) => r.id ? [linkOf(r.id), r.name, r.note && NOTE + r.note].filter(Boolean).join("  ") : r.text).join("\n") + "\n");
}

// --------------------------------------------------------------- downloading

// Always a fresh yt-dlp: YouTube changes often and old versions stop working.
async function getYtDlp() {
  if (process.env.YT_DLP) return process.env.YT_DLP;
  const build = { "linux-x64": "yt-dlp_linux", "linux-arm64": "yt-dlp_linux_aarch64", "darwin-x64": "yt-dlp_macos", "darwin-arm64": "yt-dlp_macos", "win32-x64": "yt-dlp.exe" }[`${process.platform}-${process.arch}`];
  if (!build) throw new Error(`no yt-dlp for this computer; install it and set YT_DLP to its path`);
  const dir = "node_modules/.cache", path = resolve(dir, build);
  if (existsSync(path) && Date.now() - statSync(path).mtimeMs < 864e5) return path;
  const base = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/";
  const get = async (f) => { const r = await fetch(base + f); if (!r.ok) throw new Error(`could not get ${f}: ${r.status}`); return Buffer.from(await r.arrayBuffer()); };
  const [bin, sums] = await Promise.all([get(build), get("SHA2-256SUMS")]);
  const want = sums.toString().split("\n").map((l) => l.trim().split(/\s+/)).find(([, f]) => f === build)?.[0];
  if (createHash("sha256").update(bin).digest("hex") !== want) throw new Error("yt-dlp download is damaged");
  mkdirSync(dir, { recursive: true }); writeFileSync(path, bin); chmodSync(path, 0o755);
  return path;
}

function ytDlp(bin, dir, args) {
  const base = ["--ignore-config", "--no-playlist", "--no-progress", "--js-runtimes", `node:${process.execPath}`, "--retries", "5"];
  if (process.env.YT_COOKIES) { // optional, for videos YouTube only shows when signed in
    const jar = join(dir, "cookies.txt"); writeFileSync(jar, process.env.YT_COOKIES, { mode: 0o600 }); base.push("--cookies", jar);
  }
  const r = spawnSync(bin, [...base, ...args], { encoding: "utf8", maxBuffer: 1 << 28 });
  if (r.status === 0) return r.stdout;
  const said = (r.stderr || r.error?.message || "").split("\n").filter((l) => /^ERROR/.test(l)).join(" ").replace(/^ERROR:\s*(\[[^\]]+\]\s*[\w-]{11}:\s*)?/, "").replace(/\s+/g, " ").trim() || "yt-dlp failed";
  if (/not a bot/i.test(said)) throw new Error("YouTube refuses this computer's address for now (asks to prove it is not a bot)");
  if (/confirm your age|age.restricted/i.test(said)) throw new Gone("age-restricted, YouTube only shows it when signed in");
  if (/private|unavailable|not available|removed|terminated|members|copyright|does not exist|incomplete/i.test(said)) throw new Gone(said.slice(0, 120));
  throw new Error(said.slice(0, 200));
}

const run = (ffmpeg, args) => { const r = spawnSync(ffmpeg, ["-y", "-v", "error", "-nostdin", ...args], { encoding: "utf8" }); if (r.status !== 0) throw new Error("ffmpeg: " + (r.stderr || "").trim().slice(-300)); };

async function download(bin, ffmpeg, id, name, others) {
  const dir = mkdtempSync(join(tmpdir(), "video-"));
  try {
    const info = JSON.parse(ytDlp(bin, dir, ["-J", linkOf(id)])), secs = info.duration;
    if (info.is_live || !secs) throw new Gone("a live stream, not a video");
    const title = name ? fileName(name) : videoName({ title: info.title, channel: info.channel || info.uploader, artist: info.artist, track: info.track }, others);
    if (listVideos().some((f) => titleOf(f).toLowerCase() === title.toLowerCase())) throw new Gone(`there is already a video called "${title}"`);

    const size = (f) => f.filesize || f.filesize_approx || (f.tbr * 125 * secs), short = (f) => Math.min(f.width, f.height);
    const formats = info.formats.filter((f) => /^https?/.test(f.protocol || ""));
    const sound = formats.filter((f) => f.acodec?.startsWith("mp4a") && f.vcodec === "none" && !/drc/.test(f.format_id)).sort((a, b) => Math.abs((a.abr || 0) - 129) - Math.abs((b.abr || 0) - 129) || (b.language_preference || 0) - (a.language_preference || 0))[0];
    const picture = formats.filter((f) => f.vcodec && f.vcodec !== "none" && f.width && short(f) <= 1080);
    if (!picture.length) throw new Error("YouTube offered no picture to download");
    const best = picture.reduce((a, b) => (short(b) - short(a) || (b.tbr || 0) - (a.tbr || 0)) > 0 ? b : a);

    // Take YouTube's own H.264 file if it is small enough and sharp enough,
    // otherwise shrink the best one ourselves.
    const soundKbps = secs > 420 ? 96 : 128, kbps = LIMIT * 0.97 * 8 / 1000 / secs - (sound ? soundKbps + 4 : 0);
    const aim = Math.min(short(best), kbps >= 2500 ? 1080 : kbps >= 750 ? 720 : 480);
    const ready = picture.filter((f) => f.vcodec.startsWith("avc1") && size(f) + (sound ? size(sound) : 0) < LIMIT * 0.985 && short(f) >= aim).sort((a, b) => short(b) - short(a) || (b.tbr || 0) - (a.tbr || 0))[0];
    if (!ready && kbps < LEAST_KBPS) throw new Gone(`too long to fit in 25 MB (${Math.round(secs / 60)} minutes)`);
    const use = ready || best;
    ytDlp(bin, dir, ["-f", use.format_id, "-o", join(dir, "picture"), linkOf(id)]);
    if (sound) ytDlp(bin, dir, ["-f", sound.format_id, "-o", join(dir, "sound"), linkOf(id)]);

    const input = ["-i", join(dir, "picture"), ...(sound ? ["-i", join(dir, "sound")] : [])], maps = ["-map", "0:v:0", ...(sound ? ["-map", "1:a:0"] : []), "-map_metadata", "-1", "-map_chapters", "-1", "-movflags", "+faststart"], out = join(dir, "out.mp4");
    if (ready) run(ffmpeg, [...input, ...maps, "-c", "copy", out]);
    for (let rate = kbps, i = 0; !ready && i < 4; i++, rate *= 0.93) {
      const wide = use.width >= use.height, filter = [`scale=${wide ? "-2" : aim}:${wide ? aim : "-2"}:flags=lanczos`, "format=yuv420p"];
      if (use.fps > 31) filter.unshift(`fps=${use.fps / 2}`);
      const video = ["-vf", filter.join(","), "-c:v", "libx264", "-preset", "medium", "-b:v", `${Math.floor(rate)}k`, "-maxrate", `${Math.floor(rate * 2.5)}k`, "-bufsize", `${Math.floor(rate * 5)}k`, "-passlogfile", join(dir, "pass")];
      run(ffmpeg, [...input.slice(0, 2), "-map", "0:v:0", ...video, "-pass", "1", "-an", "-f", "null", "-"]);
      run(ffmpeg, [...input, ...maps, ...video, "-pass", "2", ...(sound ? ["-c:a", "aac", "-b:a", `${soundKbps}k`] : []), out]);
      if (statSync(out).size < LIMIT) break;
    }
    if (statSync(out).size >= LIMIT) throw new Error("could not get it under 25 MB");
    const file = `${title}.mp4`; writeFileSync(`${FOLDER}/${file}`, readFileSync(out));
    console.log(`  saved ${file}, ${(sizeOf(file) / 1e6).toFixed(1)} MB, ${ready ? "as it is on YouTube" : `made smaller`}`);
    return file;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// ---------------------------------------------------------------------- main

const args = process.argv.slice(2).filter((a) => a.trim());
const rows = readList(), library = readJson(LIBRARY);
if (args[0] === "--waiting") { // are there links to download? For auto.sh
  const have = new Set(Object.values(library).map((v) => idOf(v.youtube || "")));
  const waiting = rows.filter((r) => r.id && !r.note && !have.has(r.id)).length;
  if (waiting) console.log(`${waiting} new link(s)`);
  process.exit(waiting ? 0 : 1);
}
if (args.length) {
  const id = idOf(args[0]); if (!id) { console.error(`Not a YouTube video link: ${args[0]}`); process.exit(1); }
  const row = rows.find((r) => r.id === id) ?? (rows.push({ id, name: "", note: "" }), rows.at(-1));
  row.note = ""; if (args[1]) row.name = args[1].trim();
}

// A file that was renamed by hand keeps what is known about it.
let files = listVideos();
for (const old of Object.keys(library)) if (!files.includes(old)) {
  const now = files.find((f) => !library[f] && sizeOf(f) === library[old].size);
  if (now) { library[now] = library[old]; delete library[old]; const r = rows.find((r) => r.id && r.id === idOf(library[now].youtube || "")); if (r) r.name = titleOf(now).trim(); }
}

const ffmpeg = findFfmpeg(); let bin, later = 0, gone = 0;
for (const r of [...rows]) {
  if (!r.id) continue;
  const mine = Object.keys(library).find((f) => idOf(library[f].youtube || "") === r.id), drop = () => rows.splice(rows.indexOf(r), 1);
  if (rows.find((x) => x.id === r.id) !== r) { drop(); continue; } // the same link twice
  if (mine && !files.includes(mine)) { console.log(`${mine} was deleted, removing its link`); delete library[mine]; drop(); continue; }
  if (mine) {
    const want = r.name && fileName(r.name) + extname(mine);
    if (want && want !== mine && !files.some((f) => f !== mine && f.toLowerCase() === want.toLowerCase())) {
      console.log(`Renaming ${mine} -> ${want}`); renameSync(`${FOLDER}/${mine}`, `${FOLDER}/${want}`);
      library[want] = library[mine]; delete library[mine]; files = listVideos();
    } else r.name = titleOf(mine).trim();
    continue;
  }
  const same = r.name && files.find((f) => titleOf(f).trim().toLowerCase() === fileName(r.name).toLowerCase() && !library[f]?.youtube);
  if (same) { library[same] = { ...library[same], youtube: linkOf(r.id) }; r.name = titleOf(same).trim(); r.note = ""; continue; }
  if (r.note) continue; // failed for good before; delete the note to try again
  console.log(`Downloading ${linkOf(r.id)}`);
  try {
    if (!ffmpeg) throw new Error("ffmpeg is missing, run: npm install");
    bin ??= await getYtDlp();
    const file = await download(bin, ffmpeg, r.id, r.name, files.map(titleOf));
    library[file] = { youtube: linkOf(r.id) }; r.name = titleOf(file); files = listVideos();
  } catch (e) {
    console.log(`::warning::${linkOf(r.id)} was not downloaded: ${e.message}`);
    if (e instanceof Gone) { r.note = e.message; gone++; } else later++;
  }
}
writeList(rows);

for (const f of Object.keys(library)) if (!files.includes(f)) delete library[f];
for (const f of files) {
  const { youtube } = library[f] ?? {};
  if (!isCurrent(library[f], sizeOf(f))) {
    console.log(`Checking ${f}`);
    const found = ffmpeg && await check(ffmpeg, f);
    if (found) { library[f] = found; console.log("  " + (describe(found) || "nothing to hide")); }
  }
  if (library[f]) { const { youtube: _, ...rest } = library[f]; library[f] = { ...(youtube ? { youtube } : {}), ...rest }; }
  writeLibrary(library);
}
const linked = files.filter((f) => library[f]?.youtube).length;
console.log(`${files.length} videos, ${linked} with a YouTube link${later ? `, ${later} to try again later` : ""}${gone ? `, ${gone} can't be downloaded (see ${LIST})` : ""}`);
if (gone || (later && !process.env.PATIENT)) process.exitCode = 1;
