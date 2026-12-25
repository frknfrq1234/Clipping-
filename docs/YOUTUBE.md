# YouTube links

By default ViralClip does **not** download videos from YouTube. When someone pastes a link, the server edition shows the video's title, channel and thumbnail through YouTube's official endpoints, saves them, and asks for the original file. The browser edition validates and saves the link locally, then shows the same original-file step on the project page. In both editions, choose **Continue to attach file**, open the original video from **YouTube Studio → Content → ⋮ → Download** (or Google Takeout), and attach that file. Processing and clip creation start after the file is attached.

This is deliberate. YouTube's Terms of Service don't allow downloading unless YouTube shows a download button for that content or gives you permission, and there is no official API that returns the video file. That applies to your own videos too. The sanctioned way to get your own upload back is **YouTube Studio → Content → ⋮ → Download**, or Google Takeout; then upload that file here.

## Showing the video's length

Add a YouTube Data API key under **Admin → Integrations**, or set `YOUTUBE_API_KEY`. Without it the link preview has no duration.

## Turning on the importer

If you have YouTube's permission, or another legal basis you have checked yourself, you can let the worker fetch videos with [yt-dlp](https://github.com/yt-dlp/yt-dlp):

1. Set `INSTALL_YOUTUBE=1` in `.env` and rebuild: `docker compose up -d --build`. Without Docker, run `pip install -r requirements-youtube.txt` in `backend/` and install Node.js 20 or later.
2. Turn on **Admin → Settings → Fetch videos from YouTube links**.

Users still have to confirm for every video that they own it or have permission to use it. Private, age-restricted, live and region-blocked videos fail with YouTube's own reason, and the file can be uploaded instead. YouTube often blocks data-centre addresses, so expect failures on cloud servers. The app does not try to get around those blocks.
