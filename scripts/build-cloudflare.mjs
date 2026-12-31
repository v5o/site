// Cloudflare build, run before every deploy (see "build" in wrangler.jsonc).
// Netlify does not use this file: it runs scripts/build.mjs via netlify.toml.
//
// Copies the public files to dist/ and runs the normal build inside that copy,
// so both hosts share one build script and the source files are never modified.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const OUT = "dist";
const PUBLISH = ["index.html", "assets", "others", "videos"];
const PRIVATE = ["videos/README.md", "videos/crop.json", "videos/videos.json", "videos/youtube.txt", "node_modules"];
const MAX_BYTES = 25 * 1024 * 1024; // Cloudflare's limit per file

function commit() {
  if (process.env.WORKERS_CI_COMMIT_SHA) return process.env.WORKERS_CI_COMMIT_SHA;
  try { return execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(); } catch {}
  return String(Date.now());
}

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT);
for (const p of PUBLISH) if (existsSync(p)) cpSync(p, join(OUT, p), { recursive: true });

// COMMIT_REF is the variable Netlify sets; build.mjs stamps asset URLs with it.
execFileSync(process.execPath, [resolve("scripts/build.mjs")], {
  cwd: OUT,
  env: { ...process.env, COMMIT_REF: commit() },
  stdio: "inherit",
});
for (const p of PRIVATE) rmSync(join(OUT, p), { recursive: true, force: true });

// Same caching rule as [[headers]] in netlify.toml.
writeFileSync(join(OUT, "_headers"), "/videos/*\n  Cache-Control: public, max-age=86400\n");

// For scripts/cloudflare-worker.mjs, which is bundled right after this.
mkdirSync(".wrangler", { recursive: true });
writeFileSync(".wrangler/video-sizes.json", JSON.stringify(Object.fromEntries(
  readdirSync(join(OUT, "videos")).map((f) => [f, statSync(join(OUT, "videos", f)).size]))));

const tooBig = readdirSync(OUT, { recursive: true }).filter((f) => statSync(join(OUT, f)).size > MAX_BYTES);
if (tooBig.length) {
  console.error(`Over Cloudflare's 25 MiB limit per file, compress these first:\n  ${tooBig.join("\n  ")}`);
  process.exit(1);
}
