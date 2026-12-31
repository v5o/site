// Cloudflare only. Answers requests for a part of a video ("Range"), which
// Cloudflare's file hosting ignores. Safari and every iPhone browser need it to
// play a video at all, and the player needs it to skip an intro. Other hosts,
// Netlify included, do this by themselves.
// Written by scripts/build-cloudflare.mjs: the hosting doesn't say how big a file is.
import sizes from "../.wrangler/video-sizes.json";

export default {
  async fetch(request, env) {
    const range = request.headers.get("Range"), get = request.method === "GET";
    const headers = new Headers(request.headers); headers.delete("Range");
    const res = await env.ASSETS.fetch(new Request(request.url, { method: request.method, headers, redirect: "manual" }));
    if (res.status !== 200) return res;

    const out = new Headers(res.headers); out.set("Accept-Ranges", "bytes");
    const size = Number(res.headers.get("Content-Length")) || sizeOf(request.url), whole = () => new Response(res.body, { status: 200, headers: out });
    const ask = /^bytes=(\d*)-(\d*)$/.exec((range || "").trim()), same = request.headers.get("If-Range");
    if (!get || !size || !ask || (!ask[1] && !ask[2]) || (same && same !== res.headers.get("ETag") && same !== res.headers.get("Last-Modified"))) return whole();

    const from = ask[1] ? Number(ask[1]) : Math.max(0, size - Number(ask[2]));
    const to = ask[1] && ask[2] ? Math.min(Number(ask[2]), size - 1) : size - 1;
    if (from > to || from >= size) {
      await res.body?.cancel();
      return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}`, "Accept-Ranges": "bytes" } });
    }
    out.set("Content-Range", `bytes ${from}-${to}/${size}`); out.set("Content-Length", String(to - from + 1));
    if (from === 0 && to === size - 1) return new Response(res.body, { status: 206, headers: out });
    const pipe = new FixedLengthStream(to - from + 1);
    copy(res.body, pipe.writable, from, to - from + 1, to === size - 1).catch(() => {}); // the visitor left
    return new Response(pipe.readable, { status: 206, headers: out });
  },
};

function sizeOf(url) {
  try { return sizes[decodeURIComponent(new URL(url).pathname.replace("/videos/", ""))] || 0; } catch { return 0; }
}

async function copy(body, writable, skip, want, toEnd) {
  const reader = body.getReader({ mode: "byob" }), writer = writable.getWriter();
  let buffer = new ArrayBuffer(1 << 20);
  try {
    while (want > 0) {
      if (!skip && toEnd) { // the rest needs no more looking at
        reader.releaseLock(); writer.releaseLock();
        return await body.pipeTo(writable);
      }
      const { value, done } = await reader.readAtLeast(Math.min(skip || want, buffer.byteLength), new Uint8Array(buffer, 0, Math.min(skip || want, buffer.byteLength)));
      if (value?.byteLength) {
        if (skip) skip -= value.byteLength;
        else { await writer.write(value); want -= value.byteLength; }
        buffer = value.buffer;
      }
      if (done) break;
    }
    await writer.close(); await reader.cancel();
  } catch (e) { writer.abort?.(e).catch(() => {}); reader.cancel?.().catch(() => {}); throw e; }
}
