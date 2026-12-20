# Music videos

Drop video files (`.mp4`, `.webm`, `.mov`, `.m4v`) in this folder. Each page
reload plays the next one in the list.

- The file name, without the extension, is the title in the tagline,
  e.g. `diegointhedark - 500pts.mp4` shows as `♪ diegointhedark - 500pts`.
- Optional: add an image with the same name (`.jpg`, `.png`, `.webp`) to use as
  the still frame shown while the video loads.
- To remove a video, delete its file. The list updates on the next deploy.

Tip: MP4 (H.264) under roughly 10 MB loads fastest on phones.

## Black borders

Black bars baked into a video, on the sides or on the top and bottom, are found
automatically on every deploy, so a new video needs nothing extra. The
background zooms in just enough that the bars stay off screen. The deploy log
lists which videos were cropped and by how much.

To override the automatic result, add the title to `crop.json`, either with
the size of each bar in the video's own pixels, e.g.
`"SEMATARY - WILLOWS": { "left": 242, "right": 242 }` (`top` and `bottom` work
the same way), or with `false` to never crop that video.
