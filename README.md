# Inertial Recorder

Phone-friendly browser app for recording lateral g-force from `DeviceMotionEvent` while driving.

The main view is a vertical strip chart: the center line is zero lateral g, deviations move left or right, and the newest samples appear at the top so time points upward. The recorder samples at a 10 Hz target when the browser supplies motion events quickly enough.

Recordings are stored locally in IndexedDB and can be exported as CSV or JSON. No cloud backend is required.

## Controls

- `Enable` requests browser motion/orientation permission.
- `Zero` calibrates the selected lateral axis against the phone's current resting position.
- `Start`, `Pause`, and `Save` control the active recording.
- `Axis` and `Invert` let the phone be mounted in either flat console orientation.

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
