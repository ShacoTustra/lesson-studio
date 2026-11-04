<p align="center">
  <img src="docs/media/banner.jpg" alt="Lesson Studio — a studio for recording video lessons" width="100%">
</p>

<h3 align="center">Your textbook, your camera and your voice — in one beautiful frame.</h3>
<p align="center">
  A recording studio for video lessons that turns "screen sharing" into a show:<br>
  living backgrounds, a camera that belongs to the frame, annotations on the textbook, smooth scenes and YouTube chapters.
</p>

<p align="center">
  <a href="https://github.com/ShacoTustra/lesson-studio/releases/latest"><img alt="Download for Mac" src="https://img.shields.io/badge/Download_for_Mac-.dmg-ff5f8f?style=for-the-badge&logo=apple&logoColor=white"></a>
  &nbsp;
  <a href="https://shacotustra.github.io/lesson-studio/?demo"><img alt="Try it in the browser" src="https://img.shields.io/badge/Try_it_in_the_browser-demo-8b5cf6?style=for-the-badge&logo=googlechrome&logoColor=white"></a>
</p>

<p align="center"><a href="README.md">Русский</a> · English</p>

<p align="center">
  <img src="docs/media/tour.webp" alt="Scenes switch smoothly: lesson, split, camera, zoom with annotations" width="880">
</p>

Lesson Studio was born for a YouTube channel about Japanese textbook lessons, whose "studio" used to be Zoom. It fits anyone who teaches from a screen. The UI is in Russian for now — translations are welcome.

## ✨ Features

- **Scenes, not "screen + a box"** — lesson, screen only, camera, split; animated transitions on keys `1`–`4`. The shared window floats as a rounded card that adapts to its shape.
- **Backgrounds that continue the textbook** — animated *aurora* gradients (6 palettes), *from screen* colours sampled from the page, *ambient* blur like YouTube, your own image, and Japanese patterns (seigaiha, mizutama, genkō yōshi).
- **A camera that is part of the frame** — circle or card with a theme-coloured ring, or **cut-out**: MediaPipe removes your background in the browser and you stand next to the page with a soft glow. Blur or replace the background behind you.
- **Draw on the textbook** — laser pointer, highlighter, pen; drawings stick to the page through zoom and scene changes. Smooth wheel zoom into any point.
- **Sound** — mixer for microphone + tab/system audio + a built-in **listening player** (0.5–0.9× slow-down without chipmunk voice, ±5 s), voice enhancer, limiter, level meters.
- **YouTube chapters** — press `M` while recording, copy ready-made timestamps afterwards (validated against YouTube's rules).
- **Mini remote** that floats above all windows, **streaming to disk** in 1-second chunks, countdown and REC badge visible only to you, layout-independent hotkeys.

<img src="docs/media/scenes.jpg" alt="Scenes" width="100%">
<img src="docs/media/backgrounds.jpg" alt="Backgrounds" width="100%">
<img src="docs/media/camera.jpg" alt="Camera styles" width="100%">
<img src="docs/media/annotate.jpg" alt="Annotations and zoom" width="100%">
<img src="docs/media/app.jpg" alt="The whole studio" width="100%">

## 🚀 Getting started

**macOS app** — download the `.dmg` from the [latest release](https://github.com/ShacoTustra/lesson-studio/releases/latest) (`mac-arm64` for Apple Silicon, `mac-x64` for Intel) and drag it to Applications. The build is ad-hoc signed (not notarized), so on first launch open *System Settings → Privacy & Security → Open Anyway*, or run `xattr -dr com.apple.quarantine "/Applications/Lesson Studio.app"`. The app adds system audio, global hotkeys (`⌥⇧R` to record from any window), saving straight to `~/Movies/Lesson Studio` and offline use.

**Browser** — open [shacotustra.github.io/lesson-studio](https://shacotustra.github.io/lesson-studio/) in Chrome 116+, or the [demo mode](https://shacotustra.github.io/lesson-studio/?demo) with a drawn textbook and a mascot instead of a camera.

**From source**

```bash
git clone https://github.com/ShacoTustra/lesson-studio.git && cd lesson-studio
npm install
npm start          # web version at http://localhost:5173
npm run desktop    # Electron app
npm run dist:mac   # build the .dmg (on macOS)
```

No bundler, no framework: plain ES modules — edit a file, reload the page.

## 🧠 Under the hood

- Frames are scheduled from a Web Worker (not `requestAnimationFrame`) and read via `MediaStreamTrackProcessor`, so recording continues while the studio window is hidden behind the textbook.
- Slow-changing layers (background, pattern, grain, big shadows) are cached and refreshed ~12×/s; the silhouette glow is blurred in a 320×180 buffer. A frame costs a couple of milliseconds.
- Everything stays on your computer. The desktop app bundles MediaPipe and the model; only Google Fonts come from the network.

## ⚠️ Known limitations

- System audio on macOS uses ScreenCaptureKit through Chromium feature flags (the same approach as `electron-audio-loopback`); Electron officially supports loopback only on Windows, so treat it as experimental. The studio falls back to no screen audio if it fails.
- In the browser, Chrome captures **tab** audio only.
- Builds are not notarized by Apple.
- Tested automatically in Chrome and Electron on Linux; the macOS build is produced in CI. Reports from real Macs are very welcome.

<sub>All images in this README are rendered by the app itself (`npm run demo:capture`) in demo mode: an illustrated cat-sensei instead of a real person, and an original textbook page.</sub>

## 📄 License

[MIT](LICENSE)
