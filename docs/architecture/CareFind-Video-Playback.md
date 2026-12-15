# CareFind: reliable video playback and video browsing (Part F, item 16)

The problem reported: opening a video sometimes shows "No video" or a blank player for a while before it plays.

## What exists today (2026-12-15)

- **Where videos play:**
  - the full-screen video feed (`modules/social-feed/VideoFeed.jsx`, opened from the Videos tab or by tapping a video
    in the main feed);
  - video posts in the main feed (`PostCard.jsx`);
  - visual cards with a clip (`utils/VisualCard.jsx`).
  - All three use `components/VideoPlayer.jsx`.
- **Live data:**
  - 9 video posts, all in the public `live-media` bucket, all present in storage, 1.2 to 20 MB each.
  - 8 MP4 and 1 MOV. Every file is H.264 video with AAC audio, which plays on web, Android and iOS.
  - Every file has its index (`moov`) before the media data (fast start).
  - The server answers byte-range requests.
  - No video post has a poster image (`image_url` is empty for all 9).
- **Conclusion:** the files and the server are not the cause. The causes are in the app.

## Root causes

1. **False "No videos yet":**
   - The full-screen video view renders the list while the feed is still loading, so the list is briefly empty and the
     empty message shows. The loading skeleton is drawn underneath the full-screen layer, where it cannot be seen.
   - A failed feed load sets the list to empty, which also shows "No videos yet", with no way to retry.
2. **The wrong or a changing list:** feed loads can overlap (switching tabs quickly, a reload after posting). A slower
   earlier load that finishes last replaces the newer list, so the video feed can show the previous tab's clips and then
   change under the viewer.
3. **Bandwidth contention:** every slide's `<video>` carries the `autoplay` attribute. Browsers start loading, and may
   start playing, clips that are off screen, competing with the visible one. The visible clip then starts late.
4. **Player states:**
   - Retry only toggled play, so a failed video could never recover.
   - Nothing is shown while playback waits for data mid-video (the frame freezes or goes black).
   - The state is not reset when the source changes.
   - Without a poster, iOS draws nothing until playback starts, so a loading clip is a black box.
5. **Scrolling:**
   - The whole feed re-renders on every progress tick (about four times a second, for every slide).
   - The active-slide observer only re-attaches when the number of videos changes, so a replaced list with the same
     length keeps watching elements that are gone.

## Plan

### F-a: the feed (`Feed.jsx`)

- **Latest load wins:** each load has a sequence number, and a load that is no longer the latest does not touch the
  list or the loading state.
- **Remember which tab the list belongs to.** The full-screen video view shows:
  - a loading indicator until the video list has loaded;
  - a clear error with Retry if it failed;
  - otherwise the feed, which stays mounted during background reloads, so playing videos do not reset.
- The other tabs show an error with Retry instead of the false empty message when loading fails.

### F-b: the player (`VideoPlayer.jsx`)

- **States:** loading, ready, buffering, error. They reset whenever the source changes.
- **First frame:**
  - "ready" once the first frame is available (`loadeddata`) as well as on `canplay`;
  - "buffering" on `waiting`, back to ready on `playing`.
- **No `autoplay` attribute.** Playback starts only when the player is on screen (the existing observer), so off-screen
  clips never start.
- **Retry** reloads the source and plays again if the player should be playing.
- **No source:** "This video is not available" instead of a loader that never ends.
- **Without a poster:** the source gets the media fragment `#t=0.001` so iOS loads and shows the first frame.
- **Preload** is a prop: the feed decides how much each slide loads.
- **Failures** are recorded with the media error code (Sentry message), so real failures are visible.

### F-c: the video feed (`VideoFeed.jsx`)

- **Preload by distance:** the visible clip loads fully (`auto`), the clips just above and below load their first
  frame (`metadata`), and the rest load nothing until the viewer comes near (`none`). Swiping to the next clip is
  quick, and a long feed never downloads every video.
- **Active-slide observer** re-attaches whenever the list changes, not only its length.
- **Progress updates** re-render only when the shown percentage changes by at least 1%.

## Security implications

None. No data, permissions or storage access change. Videos stay in the existing public bucket; no new host is
contacted.

## Tests

- **Player:**
  - loading until the first frame;
  - buffering indicator;
  - Retry reloads;
  - state resets on a new source;
  - no source shows "not available";
  - no autoplay attribute;
  - the media fragment only without a poster.
- **Video feed:** preload by distance; the progress throttle.
- **Feed:**
  - the full-screen view shows loading, then the videos, never "No videos yet" while loading;
  - a failed load shows an error with Retry;
  - a stale load does not replace a newer one.

## As built (2026-12-15)

Built as planned:

- `components/VideoPlayer.jsx`: `playableSrc`, the loading, ready, buffering and error states, Retry that reloads,
  no `autoplay` attribute, a `preload` prop, failures reported with their media error code.
- `modules/social-feed/VideoFeed.jsx`: `slidePreload` and `progressChanged`.
- `hooks/useVideoProgress.js`: unchanged progress returns the same state, so nothing re-renders and nothing is
  written to storage on most ticks.
- `modules/social-feed/Feed.jsx`: latest load wins (`loadSeqRef`), `loadedTab`, `feedError`, a loader and an error
  with Try again in the full-screen video view, an error with Try again on the other tabs. A failure while hydrating
  the loaded posts now ends the load as an error; before, it left the feed loading for ever.

The other places that play videos (the main feed's video posts, visual cards) use the same player and get the same
states, Retry and no-autoplay behaviour.

### Tests

| Area | File | Tests |
| --- | --- | --- |
| Player | `src/components/VideoPlayer.test.jsx` | 8 added (15 in all) |
| Video feed helpers | `src/modules/social-feed/VideoFeed.helpers.test.js` | 2 |
| Progress hook | `src/hooks/useVideoProgress.test.js` | 1 |
| Feed: video view loading, error with retry, stale load, other tabs' error | `src/modules/social-feed/Feed.test.jsx` | 4 |

Each fix was checked against its test: removing the stale-load guard fails the stale-load test; rendering the video
feed before its list has loaded (the old behaviour) fails the loading and error tests; the old progress hook fails the
progress test.

### In a browser, against the live videos

- **Setup:** a local production build pointed at the live project, opened at `/feed?tab=video` in Chromium with
  phone emulation.
- **Slow 3G:** 750 kbit/s down, 300 ms latency, emulated by the browser.
- **Measured:**
  - whether "No videos yet" was ever on screen;
  - when the loader appeared;
  - when the first video started playing;
  - how long the next clip took to play after a swipe;
  - how many videos were playing at once.
- **Before:** the same build of the commit before this change.

| Run | "No videos yet" seen | Loader | First play | Next clip plays after swipe | Videos in feed | autoplay attribute |
| --- | --- | --- | --- | --- | --- | --- |
| Before, Pixel 7 | **yes** | none | 6.4 s | 13 ms | 9 | on every video |
| Before, iPhone 13 profile | **yes** | none | 4.4 s | 24 ms | 9 | on every video |
| Before, Pixel 7, slow 3G | **yes** | none | 46.9 s | 8 ms | **2** | on every video |
| Before, desktop | **yes** | none | 8.2 s | 24 ms | **2** | on every video |
| After, Pixel 7 | no | 0.27 s | 6.7 s | 7 ms | 9 | none |
| After, iPhone 13 profile | no | 0.22 s | 5.2 s | 8 ms | 9 | none |
| After, Pixel 7, slow 3G | no | (list still loading) | 29.8 s | 18 ms | 9 | none |
| After, desktop | no | 0.22 s | 5.7 s | 33 ms | 9 | none |

- **The bug is reproduced and gone:**
  - Before, "No videos yet" was on screen in every run.
  - Two runs showed only 2 of the 9 videos, because a For You load finished after the video load and replaced its
    list (root cause 2).
  - After, neither happens, and there are no video errors and no page errors.
- **Slow 3G:**
  - First play went from 46.9 s to 29.8 s. Off-screen clips no longer compete for the connection.
  - The loader is recorded late (9.6 s) only because the page itself takes that long to load at that speed. It is
    the first thing drawn in the video area.
- **First play on a fast connection:** 4 to 8 s in both versions. That time is the app's start-up and the feed
  queries, not the video. The next clip plays in milliseconds because it is already preloaded.

### Not tested

- **Real iOS Safari:** WebKit is not installed in this environment; the iPhone runs use Chromium with the iPhone
  profile.
- **Real Android devices.**
- **On a real iPhone, check:**
  - the first frame shows before play (`#t=0.001`);
  - swiping between clips;
  - the Retry button with Wi-Fi turned off and on again.
