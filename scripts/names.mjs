// Turns a YouTube title into the name used in /videos: "Artist - Song".
//
//   videoName({ title: "CHIEF KEEF - ITS CRACKING / shot by @DJKENN_AON" })
//   -> "CHIEF KEEF - ITS CRACKING"
//
// Upper and lower case stay the way the title has them, except that an artist
// who is already in the folder is always written the same way as there.

// Words that say something about the upload and not about the song. "ft." and
// notes such as (212), (Remix) or (slowed) belong to the song and stay.
const JUNK = [
  "official", "offical", "music ?video", "street ?video", "lyrics? video", "video ?clip", "clip officiel", "videoclip", "video", "m ?/ ?v", "mv", "amv", "audio",
  "lyrics?", "visuali[sz]er", "prod(?:uced|ucer)?", "dir(?:ected)?(?: by|\\.)", "shot (?:by|on)", "filmed", "edited", "video by",
  "hd", "hq", "uhd", "[48]k", "\\d{3,4}p", "\\d{2,3} ?fps", "upscaled?", "remaster(?:ed)?", "re-?upload(?:ed)?", "deleted", "explicit",
  "premiere", "exclusive", "out now", "free(?: ?download| ?dl)?", "download", "unreleased", "teaser", "world ?star ?hip ?hop", "wshh", "subtitulado", "legendado", "sub(?:title[sd]| español)",
].join("|");
const END = "(?![\\p{L}\\p{N}])", START = "(?<![\\p{L}\\p{N}])";
const isJunk = new RegExp(START + "(?:" + JUNK + ")" + END, "iu");
const junkAtEnd = new RegExp("[\\s*|/,:~-]*" + START + "(?:official |full )*(?:" + JUNK + ")" + END + "[\\s*|/.!~]*$", "iu");
// "prod. X", "shot by @X" and so on, up to the next " - " or the end.
const credit = new RegExp("[\\s,/|&*]*" + START + "(?:prod(?:uced)?(?:\\.|" + END + ")|(?:shot|filmed|edited|directed|dir\\.?|video) by" + END + "|dir\\.)(?:(?! - ).)*", "giu");

// Letters from other alphabets that only stand in for Latin ones: "нυятѕυccα".
const LOOKS_LIKE = Object.fromEntries([
  ["a", "αаƛ"], ["b", "вβъ"], ["c", "¢сς"], ["d", "∂ԁ"], ["e", "єеɛэ"], ["f", "ƒ"], ["g", "ɢ"], ["h", "нһ"], ["i", "ιіɪ"], ["j", "נј"], ["k", "кκ"], ["l", "ℓ"], ["m", "м"], ["n", "ηип"],
  ["o", "σоο"], ["p", "ρр"], ["q", "ԛ"], ["r", "яг"], ["s", "ѕ"], ["t", "тτ"], ["u", "υц"], ["v", "νѵ"], ["w", "ωш"], ["x", "χхж"], ["y", "уγч"], ["z", "ζ"],
].flatMap(([to, from]) => [...from].map((f) => [f, to])));
const mixed = (word) => [/\p{Script=Latin}/u, /\p{Script=Cyrillic}/u, /\p{Script=Greek}/u, /[∂ℓƒ¢]/u].filter((r) => r.test(word)).length > 1;

const squash = (s) => s.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]/gu, "");
const JOINS = /\s+(?:ft\.?|feat\.?|featuring|&|\+|x|w\/|w／|with|and)\s+|\s*,\s*/i;

function tidy(s) {
  return s.replace(/\(\s*\)|\[\s*\]|\{\s*\}|【\s*】/g, " ").replace(/\*{2,}|(?<!\S)[*°·]+(?!\S)/g, " ").replace(/\b(ft|feat)\.(?=\S)/gi, "$1. ")
    .replace(/\s+/g, " ").replace(/^[\s\-|/~:,.]+|[\s\-|/~:,]+$/g, "").trim();
}

function clean(title) {
  let s = title.replace(/[\u{1D400}-\u{1D7FF}\uFF01-\uFF5E]/gu, (c) => c.normalize("NFKC"));
  // Look-alike letters are only swapped if the title mixes alphabets inside a word.
  if (s.split(/\s+/).some(mixed)) s = [...s].map((c) => LOOKS_LIKE[c] ?? LOOKS_LIKE[c.toLowerCase()]?.toUpperCase() ?? c).join("");
  s = s.replace(/[<ᐸ]\/?3/g, " "); // <3
  // Emoji, hearts, wings and other decoration, keeping real writing and punctuation.
  s = s.replace(/[^\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Thai}\p{Script=Devanagari}\u0300-\u036F\u30FC\d\s!-/:-@[-`{-~‘’“”–—|【】…·€£¥¿¡°]/gu, " ");
  s = s.replace(/(?:^|\s)#[\p{L}\p{N}_]+/gu, " ");
  s = s.replace(/\s*[–—]\s*|\s+-+(?=\S)|(?<=\S)-+\s+|\s+-+\s+/g, " - "); // one kind of dash
  for (let before; before !== s;) { // brackets, from the inside out
    before = s;
    s = s.replace(/\(([^()]*)\)|\[([^[\]]*)\]|\{([^{}]*)\}|【([^【】]*)】/g, (all, a, b, c, d) => isJunk.test(a ?? b ?? c ?? d) ? " " : all.replace(/[()[\]{}【】]/g, (x) => ({ "(": "\u0001", ")": "\u0002", "[": "\u0003", "]": "\u0004", "{": "\u0005", "}": "\u0006", "【": "\u0003", "】": "\u0004" })[x]));
  }
  s = s.replace(/[\u0001-\u0006]/g, (x) => "()[]{}"[x.charCodeAt(0) - 1]);
  s = s.replace(/\*+([^*]+)\*+/g, (all, x) => isJunk.test(x) ? " " : all);
  s = tidy(s.replace(credit, ""));
  for (let before; before !== s;) { before = s; const t = tidy(s.replace(junkAtEnd, "")); if (t) s = t; }
  return s;
}

// A Latin title sometimes ends in a bit of Japanese or Korean as decoration.
const trimTail = (s) => s.replace(/(?<=[\p{Script=Latin}\d).!?'])\s+[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u30FC\s]+$/u, "");

export function videoName({ title = "", channel = "", artist = "", track = "" }, existing = []) {
  // Artists already in the folder, on their own and together, longest first.
  const known = new Map();
  for (const n of existing) {
    const a = n.split(" - ")[0].trim(); if (!n.includes(" - ")) continue;
    for (const x of [a, ...a.split(JOINS)]) if (x && squash(x) && !known.has(squash(x))) known.set(squash(x), x.trim());
  }
  const from = clean(channel.replace(/\s+-\s+Topic$/i, "").replace(/VEVO$/, "").replace(/\s+archives?$/i, "")) || channel;
  let s = clean(title), who = "", song = "";

  const cut = s.indexOf(" - ");
  if (cut > 0) { who = s.slice(0, cut); song = s.slice(cut + 3); }
  else {
    const starts = (x) => [...known.values()].sort((a, b) => b.length - a.length).find((a) => x.toLowerCase().startsWith(a.toLowerCase() + " "));
    const quoted = s.match(/^(.+?)\s+["“](.+?)["”]$/), lead = starts(s);
    if (quoted) [, who, song] = quoted;
    else if (lead) { // "SEMATARY & GHOST MOUNTAIN PAIN": take every artist we know off the front
      let at = lead.length;
      for (let more; (more = s.slice(at).match(new RegExp(`^${JOINS.source}`, "i"))) && starts(s.slice(at + more[0].length));) at += more[0].length + starts(s.slice(at + more[0].length)).length;
      who = s.slice(0, at); song = s.slice(at);
    } else { who = clean(artist) || from; song = clean(track) || s; }
  }
  who = tidy(who).replace(/(\S)\+(\S)/g, "$1 + $2");
  song = tidy(trimTail(song.replace(/\s+/g, " ").trim())) || tidy(song);
  song = song.replace(/^["“]([^"“”]+)["”]$/, "$1");

  // Write known artists the way the folder does, one by one in "A ft. B".
  // "SEMATARY GRAVE MAN" on the channel SEMATARY is SEMATARY.
  const own = known.get(squash(from));
  const same = (x) => known.get(squash(x)) ?? (own && !JOINS.test(x) && squash(x).startsWith(squash(own)) ? own : null);
  const each = (x) => same(x) ?? x.split(new RegExp(`(${JOINS.source})`, "i")).map((y) => same(y) ?? y).join("");
  // Some uploads are the wrong way round: "Dopesick - Hackle & Buckshot".
  const all = (x) => x.split(JOINS).every((y) => known.has(squash(y)));
  if (all(song) && !all(who)) [who, song] = [song, who];
  who = each(who);
  if (!song) song = tidy(title);
  return fileName(who ? `${who} - ${song}` : song);
}

// Characters a file name can't have become the look-alikes already used in the folder.
export function fileName(s) {
  const safe = { "/": "／", "\\": "＼", ":": "：", "?": "？", "\"": "＂", "<": "＜", ">": "＞", "|": "｜" };
  return s.replace(/[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, "").replace(/[/\\:?"<>|]/g, (c) => safe[c])
    .replace(/\s+/g, " ").trim().slice(0, 140).replace(/^[.\s-]+|[.\s]+$/g, "") || "video";
}
