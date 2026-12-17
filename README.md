# SmartLights

**Free, open-source projection mapping.** Point a projector at anything (an AC unit, a dresser, your house) and turn it into a light show. No subscription and no account. Free forever.

![SmartLights control window](docs/screenshot.png)

## What it does

- **Map any object.** Add a shape for each flat side of your object and drag its 4 corners onto the real corners. The picture bends to fit (perspective "corner-pin" warping). Corners snap to each other so faces line up perfectly.
- **34 built-in effects:** Neon Grid, Outline Chase, Scanner, Candy Stripes, String Lights, Snowfall, Fireplace (with stockings 🧦), Twinkle Stars, Solid, Gradient, Rainbow, Pulse, Strobe, Plasma, Fire, Northern Lights, Ocean Waves, Fireworks, Digital Rain, Warp Speed, Equalizer, Sound Glow, Text, Test Pattern, Pattern Maker, and your own **images and videos**.
- **Realistic textures:** Brick Wall, Wood, Marble, Frost & Ice, Gift Wrap, Lava Lamp, Galaxy and Pool Water, drawn live on the graphics card.
- **Real glow (bloom):** bright lights softly glow like real neon. Change the glow strength and size, and pick a quality level (Fast / High / Ultra) to match your computer.
- **Every effect is adjustable:** colors, speed, size, density and more.
- **Make it your own:**
  - **Pattern Maker:** build an effect without code. Pick a pattern (stripes, rings, checkers, dots, waves, spiral, rays, zigzag, clouds), a motion and colors.
  - **Custom shapes:** draw any outline (star, heart, Christmas tree, arch, house, moon…) and drag its points right on the preview.
  - **Color sets:** 12 ready-made color sets plus your own. One click recolors an effect (Shift+click recolors every shape).
  - **My effects:** save any effect with your settings and reuse it with one click.
  - **Write your own effects in code** (GLSL shaders) with a live preview, examples, a cheat sheet and clear error messages that point at the line. Any built-in effect can be opened as code too ("Edit as code").
- **Shapes:** box, circle, triangle, rounded or any custom outline, with soft edges, opacity, blend modes, rotate and mirror.
- **Scenes:** save a look and switch with one click (or keys 1-9), with smooth crossfades. **Auto-play** cycles scenes for a hands-free show.
- **Music reactive:** listens to your mic. Shapes can pulse to the beat, and there are equalizer and sound effects.
- **📱 Phone remote:** scan a QR code and control everything from your phone on the same Wi-Fi: scenes, effects, colors, blackout, even dragging corners. Protected by an 8-digit PIN, with a lockout after 5 wrong guesses.
- **Edit right on the projector:** turn on "Edit on projector" and drag the corners while looking at your actual object.
- **Test pattern** with numbered corners for quick calibration, plus **blackout**, master brightness, global speed, **undo/redo**, and save/open show files.
- Works on **Windows, macOS and Linux**. There's also a **web version** that runs in the browser.

![Phone remote](docs/phone.png)

## Download

Go to **[Releases](https://github.com/xbyxr9/smartlights/releases)** and grab the file for your computer:

| Computer | File |
| --- | --- |
| Windows | `SmartLights-Setup-x.y.z.exe` (installer) or `SmartLights-x.y.z-portable.exe` (no install) |
| Mac | `SmartLights-x.y.z-arm64.dmg` (Apple chip, M1 and newer) or `-x64.dmg` (Intel) |
| Linux | the `.AppImage` (any distro) or the `.deb` (Ubuntu/Debian) |

> The apps aren't code-signed (signing costs money every year, and this project is free).
> **Windows:** if you see "Windows protected your PC", click **More info → Run anyway**.
> **Mac:** right-click the app → **Open** → **Open** the first time.

## How to use it

1. Plug your projector into your computer (HDMI) and point it at your object.
2. Open SmartLights, pick the projector in the screen menu and press **Open Projector**. It goes fullscreen there.
3. Turn on **🎯 Edit on projector**, then drag each yellow corner onto a real corner of your object. Use one shape per flat face (the demo show already has a "Top" and a "Front").
4. Click a shape and choose an effect on the right. Tweak the colors.
5. Save looks as **Scenes**, turn on **Auto-play** or use the **📱 Phone remote**.
6. Turn off edit mode, dim the room lights and enjoy. Remember to **Save** your show.

**Keyboard:** `Shift`+drag = fine move · `Alt`+drag = no snapping · arrows = nudge (`Shift` = 10px) · `Tab` = next corner · `1-9` = scenes · `B` = blackout · `T` = test pattern · `Ctrl+Z / Ctrl+Y` = undo/redo · `Del` = delete shape. In the projector window: `E` = edit, `F` = fullscreen.

## Run from source

You need [Node.js](https://nodejs.org) 20 or newer.

```bash
git clone https://github.com/xbyxr9/smartlights.git
cd smartlights
npm install
npm start
```

Other commands:

```bash
npm test          # run the tests
npm run web       # web version at http://localhost:5173
npm run dist      # build an installer for your computer (into dist/)
```

## Black screen?

If the projector or preview stays black (old or unusual graphics drivers), use **View → Use software graphics** in the menu. The app restarts and draws with the processor instead of the graphics card.

## Making a release (for maintainers)

On GitHub, go to **Releases → Draft a new release**, type a new tag like `v1.0.0` (target: `main`), and press **Publish release**. GitHub then builds the Windows, Mac and Linux installers (about 10 minutes) and attaches them to that release.

The web version deploys to GitHub Pages from `main` once you set **Settings → Pages → Source: GitHub Actions**.

## How it works (for the curious)

- `app/shared/effects.js`: every effect is either a small GPU shader (GLSL) or a function that draws on a canvas. Adding a new effect means adding one object to this file, and its settings panel is built automatically.
- `app/shared/engine.js`: renders everything with [three.js](https://threejs.org) (WebGL). Each shape is warped onto its 4 corners with a perspective transform in a shader, then a bloom pass adds the glow.
- `app/vendor/three/`: a copy of three.js (MIT), refreshed with `node scripts/vendor-three.js`.
- `app/shared/store.js`: the show (shapes, scenes, settings, your own effects and colors) plus undo/redo.
- `app/control/custom.js`: shape outlines, color sets and the shader code editor.
- `app/main.js`: the Electron app (windows, files, projector screen selection).
- `app/server.js`: the phone-remote web server (local network only, PIN protected).

## License

MIT, so use it, change it and share it. Made by YXR9 to prove you don't need to pay for this. 😄
