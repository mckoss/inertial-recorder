# Inertial Recorder

Phone-friendly browser app for recording lateral g-force from `DeviceMotionEvent` while driving.

The main view is a vertical strip chart: the center line is zero lateral g, deviations move left or right, and the newest samples appear at the top so time points upward. The trace shows live sensor movement as soon as motion samples arrive, and the recorder saves at a 10 Hz target when the browser supplies events quickly enough.

Recordings are stored locally in IndexedDB and can be selected from the Recordings view or exported as CSV/JSON. No cloud backend is required. Each sample stores calibrated lateral, forward/back, and vertical acceleration channels.

## Controls

- `Enable Motion` requests browser motion/orientation permission and starts the live trace.
- `Calibrate` captures a three-axis X/Y/Z baseline from the phone's current resting position, which compensates for the phone sitting at a slight angle.
- `Start Recording`, `Pause`, and `Stop & Save` control the active recording.
- If a recording starts before manual calibration, the app auto-calibrates from the latest live sensor sample.
- `Axis` and `Invert` let the phone be mounted in either flat console orientation.
- `Saved` lists locally saved runs by date/time in this browser.

## Run

```sh
npm install
npm run dev
```

Open the Vite URL from the phone. Motion sensors usually require HTTPS, except on `localhost`.
For phone sensor capture, try:

```sh
npm run dev:https
```

The browser may ask you to trust the local development certificate.

## Exports

The CSV and JSON exports include:

- elapsed milliseconds and wall-clock time
- computed lateral g-force
- computed forward/back and vertical g-force
- acceleration including gravity
- acceleration without gravity, when the browser provides it
- rotation rate
- orientation angles
- calibration metadata

## Scripts

```sh
npm run help
npm run build
npm run build:pages
npm run dev:https
```

## GitHub Pages

The included workflow builds with `/inertial-recorder/` as the base path and publishes the static app to GitHub Pages.
