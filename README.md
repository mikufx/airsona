# AIRSONA

Draw in the air, control a cursor, turn your drawings into music and play games, all with hand gestures and an ordinary webcam. It runs entirely in your browser, and your video never leaves your device.

<!-- Add screenshots to a docs/ folder, then uncomment:
![Air Canvas](docs/air-canvas.png)
![Musical Canvas](docs/musical-canvas.png)
![Games](docs/games.png)
-->

## What it does

- **Air Canvas:** draw with your index finger. Five brushes (pen, marker, neon, spray, dotted), eraser, colour palette, undo and PNG export.
- **Virtual Mouse:** move a cursor with your fingertip, pinch to click, show two fingers to right-click, make a fist to scroll. A built-in practice area lets you try every gesture. It controls this web page only (see [Limitations](#limitations)).
- **Musical Canvas:** your drawing becomes a song. Left to right is time, height is pitch, and colour picks the instrument. Choose a scale, key and tempo, and export a MIDI file.
- **Games:** Brick Breaker, Fruit Ninja, Temple Run, Tic-Tac-Toe and Balloon Pop, all played with your hand.

## Gestures

Gestures are recognised from a single hand. Switch modes with the tabs or the keys `1`–`4`.

| Gesture | Air Canvas | Virtual Mouse | Musical Canvas | Games |
|---|---|---|---|---|
| ☝️ Index finger | Draw | Move cursor | Draw and play notes | Move paddle, point, swipe |
| 🤏 Pinch | Pick a colour | Left-click or drag | Pick a colour (instrument) | Launch, jump, place mark |
| ✋ Open palm | Eraser | Pause cursor | Eraser | Pause |
| ✌️ Two fingers | Next brush | Right-click | Next articulation | n/a |
| ✊ Fist | Stop drawing | Scroll | Silence | Pause |
| 👍 Thumbs up | Compose and play | n/a | Compose from artwork | n/a |
| 🤙 Thumb + index apart | Index up = bigger brush, down = smaller | n/a | Same as Air Canvas | n/a |
| 🫱 Three fingers | Next colour | n/a | Next colour (instrument) | n/a |

The app shows the gesture it currently sees, with a guide that updates for each mode. Keyboard shortcuts: `Space` compose, `Z` undo, `C` clear, `B` brush, `S` save PNG, `R` recalibrate distance.

## Run it locally

The camera only works on `https://` or `http://localhost`, so opening `index.html` directly from disk won't work.

```bash
git clone <this repo>
cd <this repo>
python3 -m http.server 8000
```

Open <http://localhost:8000>, press **Get started**, then **Start camera & audio** and allow camera access. There is no build step and nothing to install.

No camera? **Try the drawing demo** lets you draw with a mouse or touch.

## Deploy

Any static host with HTTPS works. On Render: **New → Static Site**, connect the repo, leave **Build command** empty and set **Publish directory** to `.`.

## Limitations

- **The virtual mouse only controls this web page.** Browsers don't allow a page to move your computer's real pointer, so it can't operate other tabs or apps.
- **Needs internet.** The hand model and audio load from CDNs, about 12 MB on the first visit. Nothing is bundled for offline use.
- **One hand at a time.**
- **Mouse, Musical and Games modes need the camera.** The no-camera demo only draws.
- **Lighting and distance matter.** Tracking works best with even light and your hand 40–80 cm from the camera. Backlighting, busy backgrounds and low-end webcams lower accuracy and frame rate, and similar gestures (a pinch and a fist, for example) can occasionally be confused.
- **Hand tracking speed depends on your device.** It uses the GPU when available and falls back to the CPU.
- **Phones:** the layout adapts to small screens, but holding a hand in view while using a small screen is awkward. A laptop is more comfortable. Full-screen camera view isn't available on iPhone.
- **Piano sound** loads as samples; if they can't load, the app falls back to a synthesised sound.

## Privacy

All processing happens locally in your browser. No video, images or drawings are uploaded or stored. The page only downloads code, the hand model, audio samples and fonts from the services below.

## Files

- `index.html`: page layout and controls
- `style.css`: styling and animations
- `app.js`: hand tracking, gesture recognition, drawing, music, virtual mouse and games

## Built with

- [MediaPipe Hand Landmarker](https://developers.google.com/mediapipe/solutions/vision/hand_landmarker) (loaded from jsDelivr, model from Google Cloud Storage)
- [Tone.js](https://tonejs.github.io/) (cdnjs) and its Salamander piano samples (tonejs.github.io)
- Google Fonts: Space Grotesk and JetBrains Mono

## License

MIT, see [LICENSE](LICENSE).
