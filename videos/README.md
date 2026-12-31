# Music videos

Every video in this folder plays on the site, in random order. The file name
without the extension is the title in the tagline: `diegointhedark - 500pts.mp4`
shows as `♪ diegointhedark - 500pts`.

## Add a video

**With a YouTube link**, any of these:

- Open `youtube.txt` on GitHub, put the link on a new line and commit.
- On GitHub: Actions → videos → Run workflow, and paste the link there.
- On a computer: `npm install` once, then `node scripts/videos.mjs LINK`, and
  commit what changed.

The video is downloaded, kept under 25 MB, named `Artist - Song` and checked for
borders and cover art. Things like `(prod. ...)`, `(Official Music Video)` or
`shot by ...` are left out of the name; upper and lower case stay as they are on
YouTube, and an artist who is already in this folder is written the same way.

To choose the name yourself, write it behind the link:

    https://www.youtube.com/watch?v=EZ_7cO2f43g  diegointhedark - 500pts

**With a file**: drop an `.mp4`, `.webm`, `.mov` or `.m4v` of at most 25 MB in
this folder. MP4 (H.264) plays everywhere.

## Rename or remove a video

Change the name in `youtube.txt`, or rename or delete the file. The rest follows.

## Borders and cover art

Every new video is checked by itself. Black borders are zoomed away, also when
they change halfway. Cover art at the start, and black, credits or a still
picture at the end, are skipped. The files are never changed: the results are in
`videos.json`, which the scripts write.

If something is wrong for a video, put it in `crop.json`. Borders are in the
video's own pixels, times in seconds:

    {
      "SEMATARY - WILLOWS": { "left": 242, "right": 242 },
      "Artist - Song": { "start": 4.5, "end": 180 },
      "Artist - Other Song": false
    }

`start: 0` plays the beginning after all, and `false` shows the whole video
exactly as it is.

## When a download fails

The reason is written behind the link in `youtube.txt`; remove it to try again.
Links that YouTube only refuses for the moment are tried again every day.

YouTube sometimes refuses GitHub's computers altogether. Then run
`node scripts/videos.mjs` on your own computer and commit what changed.
Videos that need a signed-in account can be downloaded with the cookies of an
account in `YT_COOKIES` (in the Netscape format, as a secret on GitHub). Use a
spare account for that, because YouTube may block it.

## Where this runs

`.github/workflows/videos.yml` runs `scripts/videos.mjs` on GitHub. It doesn't
matter who hosts the site: the build reads `videos.json`, and checks videos that
aren't in there yet by itself.
