// Watches a whole music video once and works out what the site should hide:
//
//   - black borders around the picture, even if they only show in some shots,
//     move, are rounded like an old TV, are a dirty grey or flash white
//   - cover art, title cards and long black screens at the start or the end
//
// Nothing is ever cut out of the file. The player uses the result to zoom in on
// the picture and to choose where a video starts and stops.
//
//   scan(ffmpeg, "videos/x.mp4") -> { start, end, crops: [{ at, left, top, right, bottom }] }
//
// "start"/"end" are in seconds and only present when something is skipped.
// "crops" lists how much to hide (in the video's own pixels) from each moment
// on, and is only present when the video has borders. Returns null if the file
// can't be read. Only needs ffmpeg, so it runs the same on any host or computer.
import { spawn, spawnSync } from "node:child_process";

// Bump when the rules below change, so every video gets checked again.
export const SCAN_VERSION = 1;

const SIZE = 480;                    // frames are analysed at 480 px on the long side
const N = 24;                        // strips measured along each edge
const TW = 64, TH = 36, T = TW * TH; // thumbnail used to spot cuts, cards and covers
const LEVELS = [12, 20, 28, 36, 44]; // what counts as black: clean borders first, then dirtier ones
const WHITE = 5;                     // index after LEVELS: surround that is white instead of black
const KINDS = 6, REC = KINDS * 4 * N;
const TOL = 1.5;                     // px at SIZE; how straight an edge has to be
const NEAR = 0.016;                  // borders closer than this are the same border
const NONE = [0, 0, 0, 0];           // always left, top, right, bottom as a share of the picture

const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; };
const near = (p, q) => p.every((v, i) => Math.abs(v - q[i]) <= NEAR);
const area = (c) => (1 - c[0] - c[2]) * (1 - c[1] - c[3]);

// ---------------------------------------------------------------- measuring

function info(ffmpeg, path) {
  const out = spawnSync(ffmpeg, ["-hide_banner", "-nostdin", "-i", path], { encoding: "utf8" }).stderr || "";
  const v = out.match(/Video:.*?, (\d{2,5})x(\d{2,5}).*/);
  if (!v) return null;
  let fps = +(v[0].match(/([\d.]+) fps/) || v[0].match(/([\d.]+) tbr/) || [])[1] || 25;
  if (fps > 100) fps = 30;
  if (fps > 31) fps /= 2;
  return { W: +v[1], H: +v[2], fps };
}

// For every frame: how deep the border is at 24 places along each edge (for
// each kind of border), plus a small thumbnail.
function measureFrames(ffmpeg, path, { W, H, fps }) {
  const k = SIZE / Math.max(W, H), w = Math.max(16, Math.round(W * k)), h = Math.max(16, Math.round(H * k)), size = w * h;
  const sx = Uint8Array.from({ length: w }, (_, x) => x * N / w), sy = Uint8Array.from({ length: h }, (_, y) => y * N / h);
  const tx = Uint8Array.from({ length: w }, (_, x) => x * TW / w), ty = Uint8Array.from({ length: h }, (_, y) => y * TH / h);
  const nx = new Uint16Array(N), ny = new Uint16Array(N), nt = new Uint16Array(T);
  for (const s of sx) nx[s]++;
  for (const s of sy) ny[s]++;
  for (const y of ty) for (const x of tx) nt[y * TW + x]++;
  const rows = new Uint32Array(N * w), cols = new Uint32Array(N * h), tsum = new Uint32Array(T);
  let depth = new Uint16Array(REC * 4096), thumb = new Uint8Array(T * 4096), n = 0;
  const frame = new Uint8Array(size); let fill = 0;

  function side(sum, o, ln, count, rev, out) {
    let x = 0; const get = (i) => sum[o + (rev ? ln - 1 - i : i)];
    for (let l = 0; l < LEVELS.length; l++) { const lim = LEVELS[l] * count; while (x < ln && get(x) <= lim) x++; depth[out + l * 4 * N] = x; }
    x = 0; while (x < ln && get(x) >= 243 * count) x++; depth[out + WHITE * 4 * N] = x;
  }
  function add() {
    if ((n + 1) * T > thumb.length) {
      const d = new Uint16Array(depth.length * 2), t = new Uint8Array(thumb.length * 2);
      d.set(depth); t.set(thumb); depth = d; thumb = t;
    }
    rows.fill(0); cols.fill(0); tsum.fill(0);
    for (let y = 0, p = 0; y < h; y++) {
      const r = sy[y] * w, t = ty[y] * TW;
      for (let x = 0; x < w; x++, p++) { const v = frame[p]; rows[r + x] += v; cols[sx[x] * h + y] += v; tsum[t + tx[x]] += v; }
    }
    const o = n * REC;
    for (let k = 0; k < N; k++) {
      side(rows, k * w, w, ny[k], false, o + k); side(rows, k * w, w, ny[k], true, o + 2 * N + k);
      side(cols, k * h, h, nx[k], false, o + N + k); side(cols, k * h, h, nx[k], true, o + 3 * N + k);
    }
    for (let i = 0, t = n * T; i < T; i++, t++) thumb[t] = tsum[i] / nt[i];
    n++;
  }
  return new Promise((done) => {
    const p = spawn(ffmpeg, ["-v", "error", "-nostdin", "-i", path, "-an", "-sn", "-dn", "-map", "0:v:0",
      "-vf", `fps=${fps}:start_time=0,scale=${w}:${h}:flags=area:out_range=pc,format=gray`, "-f", "rawvideo", "-pix_fmt", "gray", "-"],
    { stdio: ["ignore", "pipe", "ignore"] });
    p.on("error", () => done(null));
    p.stdout.on("data", (c) => {
      for (let i = 0; i < c.length;) {
        const m = Math.min(c.length - i, size - fill);
        frame.set(c.subarray(i, i + m), fill); fill += m; i += m;
        if (fill === size) { add(); fill = 0; }
      }
    });
    p.on("close", () => done(n ? { W, H, w, h, fps, n, depth, thumb } : null));
  });
}

// Loudness in dB for every quarter second.
function measureSound(ffmpeg, path) {
  return new Promise((done) => {
    const p = spawn(ffmpeg, ["-v", "error", "-nostdin", "-i", path, "-vn", "-ac", "1", "-ar", "8000", "-f", "s16le", "-"], { stdio: ["ignore", "pipe", "ignore"] });
    const parts = []; p.stdout.on("data", (c) => parts.push(c)); p.on("error", () => done([]));
    p.on("close", () => {
      const b = Buffer.concat(parts), out = [];
      for (let i = 0; i + 1 < b.length; i += 4000) {
        let e = 0, k = 0; for (let j = i; j + 1 < Math.min(b.length, i + 4000); j += 2, k++) { const v = b.readInt16LE(j) / 32768; e += v * v; }
        out.push(10 * Math.log10(e / k + 1e-10));
      }
      done(out);
    });
  });
}

// ----------------------------------------------------------------- deciding

export function decide(m, sound = [], log = () => {}) {
  const { depth, thumb, w, h, fps, n } = m, len = [w, h, w, h], dur = n / fps, SUP = 8;

  // Shots: hard cuts (judged against how bright the picture is and how much it
  // moves anyway) and every change to or from pure black.
  const diff = new Float32Array(n), peak = new Uint8Array(n), mean = new Float32Array(n);
  for (let i = 0, o = 0; i < n; i++, o += T) {
    let s = 0, p = 0, u = 0;
    for (let k = 0; k < T; k++) { const v = thumb[o + k]; u += v; if (v > p) p = v; if (i) s += Math.abs(v - thumb[o + k - T]); }
    diff[i] = s / T; peak[i] = p; mean[i] = u / T;
  }
  const busiest = (a, b) => { let m = 0; for (let j = Math.max(1, a); j <= Math.min(n - 1, b); j++) m = Math.max(m, diff[j]); return m; };
  const cuts = new Set([0, n]);
  for (let i = 1; i < n; i++) {
    const before = busiest(i - 6, i - 1), after = busiest(i + 1, i + 6);
    if (diff[i] >= 1.7 * Math.max(before, after) && diff[i] >= Math.min(7, 1.2 + 0.22 * Math.max(mean[i], mean[i - 1]))) cuts.add(i);
    if (diff[i] >= 7 && diff[i] >= 8 * Math.min(before, after)) cuts.add(i); // to or from a still picture
    if ((peak[i] <= LEVELS[0]) !== (peak[i - 1] <= LEVELS[0])) cuts.add(i);
  }

  // Border depth in frames a..b, ignoring the odd frame where something flashes in it.
  const hist = new Uint32Array(SIZE + 1);
  function depths(a, b, kind) {
    const skip = Math.max(0, Math.floor((b - a) * 0.06)), D = [];
    for (let s = 0; s < 4; s++) {
      const row = [];
      for (let k = 0; k < N; k++) {
        const at = (i) => kind === "any" ? Math.max(depth[i * REC + s * N + k], depth[i * REC + (WHITE * 4 + s) * N + k]) : depth[i * REC + (kind * 4 + s) * N + k];
        hist.fill(0); for (let i = a; i < b; i++) hist[at(i)]++;
        let x = 0, c = hist[0]; while (c <= skip && x < len[s]) c += hist[++x];
        row.push(x / len[s]);
      }
      D.push(row);
    }
    return D;
  }
  // The straight edge with the most strips on it and next to nothing visible outside.
  function edge(row, ln) {
    const tol = TOL / ln; let m = 0, sup = 0;
    for (const c of new Set(row)) {
      if (c >= 0.48) continue;
      const out = row.filter((x) => x < c - tol).length, s = row.filter((x) => Math.abs(x - c) <= tol).length;
      if (out <= 2 && s > sup) { m = c; sup = s; }
    }
    return { m, sup };
  }
  // Old TV shaped frames: an edge that smoothly gets deeper towards both corners.
  function bulge(row, e, s) {
    if (e[s].m < 0.01) return null;
    const lo = s % 2 ? e[0].m : e[1].m, hi = 1 - (s % 2 ? e[2].m : e[3].m);
    const r = row.filter((_, k) => (k + 0.5) / N > lo + 0.6 / N && (k + 0.5) / N < hi - 0.6 / N);
    if (r.length < 10 || r.some((v, k) => k && Math.abs(v - r[k - 1]) > 0.02)) return null;
    const mid = median(r.slice(r.length / 2 - 2, r.length / 2 + 2)), a = r[0] - mid, b = r[r.length - 1] - mid;
    return a > 0.006 && b > 0.006 && a < 0.07 && b < 0.07 ? Math.max(...r) : null;
  }
  // Borders in frames a..b, if they are plain to see: matching straight edges on
  // opposite sides. "outer" is where the picture starts, "crop" what to hide.
  function measure(a, b) {
    for (const kind of [0, WHITE, "any", 1, 2, 3, 4]) {
      const D = depths(a, b, kind), e = D.map((r, s) => edge(r, len[s])), clean = kind === 0, bright = kind === WHITE || kind === "any";
      const round = clean || bright ? D.map((r, s) => bulge(r, e, s)) : [null, null, null, null];
      const ok = (s) => e[s].m >= 0.01 && (e[s].sup >= (clean || bright ? SUP : 14) || (round[s] !== null && e[s].sup >= 4));
      const pair = (p, q) => ok(p) && ok(q) && (Math.abs(e[p].m - e[q].m) < 0.05 || (clean && Math.min(e[p].sup, e[q].sup) >= 20)); // off-centre only if it is obvious
      const x = pair(0, 2), y = pair(1, 3);
      if (!(bright ? x && y : x || y)) continue;
      const use = [x, y, x, y], curved = round.filter((v, s) => use[s] && v !== null).length >= 3;
      return { sure: true, kind, strong: clean && e.every((q, s) => !use[s] || q.sup >= 16), outer: e.map((q, s) => (use[s] ? q.m : 0)), crop: e.map((q, s) => (!use[s] ? 0 : curved && round[s] !== null ? round[s] : q.m)) };
    }
    return { sure: false };
  }
  // Is there nothing to see outside crop c?
  const strayStrips = (row, c, s) => row.filter((x) => x < c[s] - 2 * TOL / len[s]).length;
  const empty = (D, c) => D.every((row, s) => c[s] < 0.01 || strayStrips(row, c, s) <= 2);

  function shot(a, b) {
    let moving = 0, pk = 0, d = 0;
    for (let i = a; i < b; i++) { if (i > a + 1 && diff[i] > 0.6) moving++; if (i > a) d += diff[i]; pk = Math.max(pk, peak[i]); }
    const s = { a, b, still: moving <= (b - a) * 0.05, black: pk <= LEVELS[0] + 4, motion: d / Math.max(1, b - a - 1) };
    if (s.black) return s;
    let flat = 0, light = 0, c = 0;
    for (let i = a; i < b; i += Math.max(1, (b - a) / 8 | 0), c++) {
      const H = new Uint16Array(263); for (let k = 0; k < T; k++) H[thumb[i * T + k]]++;
      let best = 0; for (let v = 0; v < 256; v++) { let q = 0; for (let u = v; u < v + 7; u++) q += H[u]; best = Math.max(best, q); }
      flat += best / T; light += mean[i];
    }
    s.flat = flat / c; s.light = light / c; s.q = measure(a, b); return s;
  }
  const cs = [...cuts].sort((a, b) => a - b);
  let shots = cs.slice(1).map((b, i) => shot(cs[i], b));

  // The borders this video uses: plain-to-see ones, grouped, longest first.
  const sane = (c) => c[0] <= 0.36 && c[2] <= 0.36 && c[1] <= 0.36 && c[3] <= 0.36;
  function groups() {
    const out = [];
    for (const s of shots.filter((s) => s.q?.sure && sane(s.q.crop)).sort((p, q) => q.b - q.a - (p.b - p.a))) {
      const g = out.find((g) => near(g.outer, s.q.outer)); if (g) { g.items.push(s); g.t += s.b - s.a; } else out.push({ outer: s.q.outer, items: [s], t: s.b - s.a });
    }
    const middle = (items, key) => NONE.map((_, i) => { // median, weighted by how long each shot is
      const z = items.map((s) => [s.q[key][i], s.b - s.a]).sort((p, q) => p[0] - q[0]), half = z.reduce((x, y) => x + y[1], 0) / 2; let c = 0;
      for (const [v, t] of z) { c += t; if (c >= half) return v; }
    });
    for (const g of out) {
      g.outer = middle(g.items, "outer"); const curved = g.items.filter((s) => s.q.crop.some((v, i) => v > s.q.outer[i] + 0.004));
      g.crop = curved.reduce((x, s) => x + s.b - s.a, 0) > g.t * 0.3 ? middle(curved, "crop") : g.outer;
    }
    return out.sort((a, b) => b.t - a.t);
  }
  const lasting = (g) => g.t >= Math.min(2 * fps, n * 0.03);

  // A shot can start with borders and lose them on the way, e.g. in a cut
  // between two dark pictures. Split it where that happens.
  for (const g of groups().filter(lasting)) {
    const next = [];
    for (const s of shots) {
      if (s.black || s.q.sure || s.b - s.a < 0.6 * fps) { next.push(s); continue; }
      const barred = (i) => g.outer.every((c, sd) => { if (c < 0.01) return true; let out = 0; const lim = (c - 2 * TOL / len[sd]) * len[sd]; for (let k = 0; k < N; k++) if (depth[i * REC + sd * N + k] < lim) out++; return out <= 2; });
      const marks = [s.a]; let from = -1, miss = 0;
      const close = (end) => { if (from >= 0 && end - from >= 0.4 * fps && end - from < s.b - s.a) { const q = measure(from, end); if (q.sure && near(q.outer, g.outer)) marks.push(from, end); } from = -1; };
      for (let i = s.a; i < s.b; i++) { if (barred(i)) { if (from < 0) from = i; miss = 0; } else if (from >= 0 && ++miss > 2) close(i - miss + 1); }
      close(s.b);
      // Only a real cut ends the border; if the picture just fades over, keep hiding it.
      const at = [...new Set([...marks, s.b])].sort((x, y) => x - y).map((i) => {
        if (i === s.a || i === s.b) return i;
        let best = i, top = 0; for (let j = Math.max(s.a + 1, i - 2); j <= Math.min(s.b - 1, i + 2); j++) if (diff[j] > top) { top = diff[j]; best = j; }
        return top > 1.5 * Math.max(0.05, ...[-7, -6, -5, -4, 4, 5, 6, 7].map((d) => diff[best + d] || 0)) ? best : -1;
      }).filter((i) => i >= 0);
      if (marks.length === 1) next.push(s);
      else if (at.length === 2) next.push({ ...s, q: { sure: true, kind: 0, outer: g.outer, crop: g.crop } });
      else for (let i = 0; i + 1 < at.length; i++) { const p = shot(at[i], at[i + 1]); if (!p.black && !p.q.sure && marks.some((x, j) => j % 2 && x < p.b && marks[j + 1] > p.a)) p.q = { sure: true, kind: 0, outer: g.outer, crop: g.crop }; next.push(p); }
    }
    shots = next;
  }

  // ---- cover art, cards and black at the start and the end
  const cl = groups(), ref = median(sound.filter((v) => v > -70));
  const loud = (a, b) => { // is there music? judged over at least two seconds
    const mid = (a + b) / 2 / fps, half = Math.max(1, (b - a) / 2 / fps), s = sound.slice(Math.max(0, Math.floor((mid - half) * 4)), Math.ceil((mid + half) * 4));
    return s.filter((v) => v > Math.max(-42, ref - 18)).length > s.length * 0.5;
  };
  const isCover = (s) => s.q?.sure && s.q.kind !== WHITE && s.still && s.b - s.a >= 0.8 * fps && area(s.q.crop) < 0.93;
  const mainGroup = cl.find((g) => !g.items.every((s) => isCover(s) && (s.a === 0 || s.b === n)));
  const main = mainGroup && mainGroup.t > n * 0.25 ? mainGroup.crop : NONE;

  let first = 0, last = shots.length, cover = null;
  for (let i = 0; i < shots.length && shots[i].b < n * 0.3; i++) {
    const s = shots[i];
    if (isCover(s) && !near(s.q.crop, main)) { cover ||= s; first = i + 1; } else if (!s.black && s.b - s.a >= 0.35 * fps) break;
  }
  while (first && first < shots.length - 1 && shots[first].b - shots[first].a < 0.15 * fps) first++; // last bits of it
  if (!first) { let j = 0; while (j < shots.length && shots[j].black) j++; if (j && j < shots.length && shots[j].a > fps && !loud(0, shots[j].a)) first = j; }

  // The same cover often comes back at the end, sometimes with an effect on it.
  const look = (s, c) => {
    const [x0, y0, x1, y1] = [c[0] * TW, c[1] * TH, (1 - c[2]) * TW, (1 - c[3]) * TH].map(Math.round), v = [];
    for (let y = y0 + 1; y < y1 - 1; y++) for (let x = x0 + 1; x < x1 - 1; x++) { let u = 0, k = 0; for (let i = s.a; i < s.b; i += Math.max(1, (s.b - s.a) / 6 | 0), k++) u += thumb[i * T + y * TW + x]; v.push(u / k); }
    const a = v.reduce((p, q) => p + q, 0) / v.length, d = Math.sqrt(v.reduce((p, q) => p + (q - a) ** 2, 0)) || 1; return v.map((q) => (q - a) / d);
  };
  const coverLook = cover && look(cover, cover.q.crop);
  const sameCover = (s) => !!cover && look(s, cover.q.crop).reduce((c, v, i) => c + v * coverLook[i], 0) > 0.8;
  {
    let why = false, hit = shots.length, i = hit - 1, silence = sound.length, between = 0;
    while (silence && sound[silence - 1] < -60) silence--;
    // A long black screen near the end: whatever little comes after it goes too.
    const gone = shots.findLastIndex((s) => s.black && s.a > n * 0.6 && s.b - s.a >= 4 * fps && n - s.b <= s.b - s.a);
    if (gone > first) { hit = gone; i = gone - 1; }
    for (; i > first && shots[i].a > n * 0.6; i--) {
      const s = shots[i], t = (s.b - s.a) / fps, quiet = !loud(s.a, s.b), silent = silence && s.a / fps * 4 >= silence - 1;
      const kind = s.black ? (quiet || (hit < shots.length && t < 1.2) ? "black" : "") : (isCover(s) && !near(s.q.crop, main)) || sameCover(s) ? "cover"
        : s.q.sure && s.q.kind !== WHITE && area(s.q.crop) < area(main) * 0.8 ? "bordered"
        : t > 0.5 && s.flat > 0.72 && (s.motion < 0.1 + 0.03 * s.light || (s.flat > 0.9 && s.light < 3)) ? "card"
        : t > 0.5 && ((quiet && s.still && s.light > 24) || (silent && s.motion < 0.5)) ? "still" : t < 0.6 && (between += t) < (quiet ? 1.5 : 0.6) && (quiet || why || i === shots.length - 1) ? "gap" : "";
      log(`tail ${(s.a / fps).toFixed(2)}-${(s.b / fps).toFixed(2)} ${kind || "-"} flat=${s.flat?.toFixed(2)} motion=${s.motion.toFixed(2)} light=${s.light?.toFixed(1)} quiet=${quiet}`);
      if (!kind) break;
      if (kind !== "gap") hit = i;
      if (kind !== "gap" && kind !== "black") { why = true; between = 0; }
    }
    if (hit < shots.length && (why || n - shots[hit].a >= fps)) last = hit;
  }
  let start = shots[first]?.a ?? 0, end = last < shots.length ? shots[last].a : n;

  // ---- borders that slide open at the start (or shut at the end), like a cinema curtain
  const barsAt = (i) => {
    const e = [1, 3].map((s) => { const row = []; for (let k = 0; k < N; k++) row.push(depth[i * REC + s * N + k]); const mode = median(row); return row.filter((x) => Math.abs(x - mode) <= 2).length >= 18 ? mode / h : -1; });
    return e[0] >= 0 && e[1] >= 0 && Math.abs(e[0] - e[1]) < 0.03 ? Math.min(0.5, (e[0] + e[1]) / 2) : -1;
  };
  function curtain(from, step) { // walks from the outside in; returns the first frame where the bars rest
    let high = 0.5, sliding = 0, rest = 0, lost = 0;
    for (let i = from; Math.abs(i - from) < n * 0.2; i += step) {
      const b = barsAt(i);
      if (b < 0 || b > high + 0.01) { if (++lost > fps / 2) return from; continue; }
      lost = 0; rest = high - b < 0.0015 && b < 0.45 ? rest + 1 : 0;
      if (rest >= fps * 0.4) return sliding >= fps * 0.4 ? i - step * (rest - 1) : from;
      if (high - b > 0.06 && high < 0.5) return from; // a jump, not a slide
      if (b < high - 0.0015 && high < 0.49) sliding++;
      high = Math.min(high, b);
    }
    return from;
  }
  { let i = start; while (i < n * 0.2 && peak[i] <= LEVELS[0]) i++; const c = curtain(i, 1); if (c !== i) start = c; }
  { let i = end - 1; while (i > n * 0.8 && peak[i] <= LEVELS[0]) i--; const c = curtain(i, -1); if (c !== i) end = c + 1; }

  // ---- what to hide in every shot that is left
  const known = groups().filter((g) => lasting(g) && g.items.some((s) => s.b > start && s.a < end)).sort((a, b) => area(a.crop) - area(b.crop));
  // A border seen only once has to have a picture inside, not a logo on black.
  const once = (s) => {
    if (!(s.q.strong || (s.q.kind === 0 && s.still)) || s.b - s.a <= 0.15 * fps || !sane(s.q.crop)) return null;
    const c = s.q.crop, o = (s.a + s.b >> 1) * T; let dark = 0, all = 0;
    for (let y = Math.ceil(c[1] * TH) + 1; y < Math.floor((1 - c[3]) * TH) - 1; y++) for (let x = Math.ceil(c[0] * TW) + 1; x < Math.floor((1 - c[2]) * TW) - 1; x++, all++) if (thumb[o + y * TW + x] <= LEVELS[0]) dark++;
    return dark < all * 0.2 ? s.q : null;
  };
  let time = 0; const share = new Map();
  for (const s of shots) if (!s.black) {
    const g = s.q.sure && (known.find((g) => near(g.outer, s.q.outer)) || once(s)), D = !g && known.length && depths(s.a, s.b, 0);
    s.g = g || (D && known.find((g) => empty(D, g.outer))) || null;
    if (s.b > start && s.a < end) { time += s.b - s.a; if (s.g) share.set(s.g, (share.get(s.g) || 0) + s.b - s.a); }
    s.how = g ? "sure" : s.g ? "empty" : "none";
  }
  // Unclear shots follow the rest of the video if nearly all of it has the same border.
  const usual = known.find((g) => share.get(g) > time * 0.7);
  if (usual) for (const s of shots) if (!s.black && !s.g) { s.g = usual; s.how = "usual"; }
  // Never change it halfway through one and the same picture.
  const alike = (i, j) => { // correlation of two frames
    let a = 0, b = 0, ab = 0, aa = 0, bb = 0; for (let k = 0; k < T; k++) { const p = thumb[i * T + k], q = thumb[j * T + k]; a += p; b += q; ab += p * q; aa += p * p; bb += q * q; }
    return (T * ab - a * b) / (Math.sqrt((T * aa - a * a) * (T * bb - b * b)) || 1);
  };
  for (let i = 1, from = 0; i <= shots.length; i++) {
    if (i < shots.length && !shots[i].black && !shots[i - 1].black && alike(shots[i].a, shots[i - 1].b - 1) > 0.8) continue;
    const run = shots.slice(from, i), tight = known.find((g) => run.some((s) => s.g === g)); from = i;
    if (tight) for (const s of run) if (!s.black && s.g !== tight) { s.g = tight; s.how = "same"; }
  }
  shots.forEach((s, i) => { if (s.black) s.g = shots.slice(i).find((p) => !p.black)?.g ?? shots.slice(0, i).reverse().find((p) => !p.black)?.g ?? null; });

  // A border on one side only never matches the rules above, but is plain when
  // it is there from start to end.
  const allD = depths(start, end, 0), always = allD.map((row, s) => { const e = edge(row, len[s]); return e.sup >= 16 && e.m >= 0.01 && e.m <= 0.36 ? e.m : 0; });
  return { shots, start, end, main, known, cover, always, dur };
}

// Seconds and pixels for the player.
function result(m, d) {
  const { fps, n, W, H, w, h } = m, round = (v) => Math.round(v * 1000) / 1000, out = {};
  // Just inside the first good frame: a hair before it shows the last bad one.
  if (d.start > 0) out.start = round(d.start / fps + 0.003);
  if (d.end < n) out.end = round(d.end / fps);
  const px = [W, H, W, H], one = [1 / w, 1 / h, 1 / w, 1 / h], crops = [];
  for (const s of d.shots) {
    if (s.b <= d.start || s.a >= d.end) continue;
    const c = (s.g?.crop || NONE).map((v, i) => { v = Math.max(v, d.always[i]); return v >= 0.01 ? Math.round((v + one[i]) * px[i]) : 0; });
    const l = crops[crops.length - 1]; if (l && c.every((v, i) => v === l.c[i])) continue;
    crops.push({ at: crops.length ? round(s.a / fps) : 0, c });
  }
  if (crops.some((x) => x.c.some(Boolean))) out.crops = crops.map(({ at, c }) => ({ at, ...Object.fromEntries(["left", "top", "right", "bottom"].map((k, i) => [k, c[i]]).filter(([, v]) => v)) }));
  return out;
}

export async function features(ffmpeg, path) {
  const i = info(ffmpeg, path); if (!i) return null;
  const [m, sound] = await Promise.all([measureFrames(ffmpeg, path, i), measureSound(ffmpeg, path)]);
  return m && { m, sound };
}

export async function scan(ffmpeg, path) {
  const f = await features(ffmpeg, path);
  return f && result(f.m, decide(f.m, f.sound));
}
export { result };
