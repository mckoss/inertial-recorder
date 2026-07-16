const APP_VERSION = "0.4.1";
const G_PER_MPS2 = 9.80665;
const TARGET_SAMPLE_MS = 100;
const MAX_TRACE_POINTS = 900;
const DB_NAME = "inertial-recorder";
const DB_VERSION = 1;
const STORE_NAME = "recordings";

const els = {
  supportLine: document.querySelector("#supportLine"),
  recordingState: document.querySelector("#recordingState"),
  calibrationState: document.querySelector("#calibrationState"),
  sensorState: document.querySelector("#sensorState"),
  sampleRate: document.querySelector("#sampleRate"),
  recordViewButton: document.querySelector("#recordViewButton"),
  recordingsViewButton: document.querySelector("#recordingsViewButton"),
  recordView: document.querySelector("#recordView"),
  recordingsView: document.querySelector("#recordingsView"),
  currentLateral: document.querySelector("#currentLateral"),
  leftPeak: document.querySelector("#leftPeak"),
  rightPeak: document.querySelector("#rightPeak"),
  currentForward: document.querySelector("#currentForward"),
  currentVertical: document.querySelector("#currentVertical"),
  forwardBar: document.querySelector("#forwardBar"),
  verticalBar: document.querySelector("#verticalBar"),
  sampleCount: document.querySelector("#sampleCount"),
  traceCanvas: document.querySelector("#traceCanvas"),
  scaleLeft: document.querySelector("#scaleLeft"),
  scaleRight: document.querySelector("#scaleRight"),
  runLabel: document.querySelector("#runLabel"),
  axisSelect: document.querySelector("#axisSelect"),
  invertAxis: document.querySelector("#invertAxis"),
  permissionButton: document.querySelector("#permissionButton"),
  zeroButton: document.querySelector("#zeroButton"),
  recordButton: document.querySelector("#recordButton"),
  pauseButton: document.querySelector("#pauseButton"),
  downloadCsvButton: document.querySelector("#downloadCsvButton"),
  downloadJsonButton: document.querySelector("#downloadJsonButton"),
  clearButton: document.querySelector("#clearButton"),
  recordingList: document.querySelector("#recordingList"),
  eventLog: document.querySelector("#eventLog")
};

const state = {
  permissionGranted: false,
  listening: false,
  recording: false,
  paused: false,
  startedAt: 0,
  startedWallClock: "",
  pauseStartedAt: 0,
  pausedDuration: 0,
  lastRecordedSampleAt: 0,
  lastMotionAt: 0,
  rateWindow: [],
  latestMotion: null,
  latestOrientation: null,
  calibrated: false,
  calibratedAt: "",
  zeroOffsetG: { x: 0, y: 0, z: 0 },
  liveTrace: [],
  samples: [],
  selectedRecordingId: null,
  savedRecordings: [],
  wakeLock: null,
  raf: 0
};

function sensorSupport() {
  return {
    motion: "DeviceMotionEvent" in window,
    orientation: "DeviceOrientationEvent" in window,
    secure: window.isSecureContext || location.hostname === "localhost"
  };
}

function log(message) {
  const stamp = new Date().toLocaleTimeString();
  els.eventLog.textContent = `[${stamp}] ${message}\n${els.eventLog.textContent}`.slice(0, 5000);
}

function formatG(value) {
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(2)}g`;
}

function formatDateTime(value) {
  if (!value) return "Unknown time";
  return new Date(value).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit"
  });
}

function elapsedMs(now = performance.now()) {
  if (!state.startedAt) return 0;
  const activePause = state.paused ? now - state.pauseStartedAt : 0;
  return now - state.startedAt - state.pausedDuration - activePause;
}

function rawAxisValueG(axis) {
  const accel = state.latestMotion?.accelerationIncludingGravity;
  if (!accel) return 0;
  return Number.isFinite(accel[axis]) ? accel[axis] / G_PER_MPS2 : 0;
}

function lateralAxis() {
  return els.axisSelect.value;
}

function forwardAxis() {
  return lateralAxis() === "x" ? "y" : "x";
}

function calibratedAxisG(axis) {
  return rawAxisValueG(axis) - state.zeroOffsetG[axis];
}

function currentLateralG() {
  const direction = els.invertAxis.checked ? -1 : 1;
  return direction * calibratedAxisG(lateralAxis());
}

function currentForwardG() {
  return calibratedAxisG(forwardAxis());
}

function currentVerticalG() {
  return calibratedAxisG("z");
}

function calibrationSummary() {
  return {
    calibrated: state.calibrated,
    calibrated_at: state.calibratedAt,
    zero_offset_x_g: Number(state.zeroOffsetG.x.toFixed(6)),
    zero_offset_y_g: Number(state.zeroOffsetG.y.toFixed(6)),
    zero_offset_z_g: Number(state.zeroOffsetG.z.toFixed(6))
  };
}

function setSupportLine() {
  const support = sensorSupport();
  const parts = [
    support.motion ? "motion API available" : "motion API unavailable",
    support.secure ? "secure context" : "HTTPS required on phones",
    "tap Enable Motion first",
    `v${APP_VERSION}`
  ];
  els.supportLine.textContent = parts.join(" · ");
  const usable = support.motion && support.secure;
  els.permissionButton.disabled = !usable;
  els.recordButton.disabled = !usable;
  els.zeroButton.disabled = true;
  updateRecorderButtons();
}

function setView(view) {
  const recordings = view === "recordings";
  els.recordView.classList.toggle("active", !recordings);
  els.recordingsView.classList.toggle("active", recordings);
  els.recordViewButton.classList.toggle("active", !recordings);
  els.recordingsViewButton.classList.toggle("active", recordings);
}

async function requestSensorPermission() {
  if (state.permissionGranted) {
    startListening();
    return true;
  }

  const requests = [];

  if (typeof window.DeviceMotionEvent?.requestPermission === "function") {
    requests.push(window.DeviceMotionEvent.requestPermission());
  }

  if (typeof window.DeviceOrientationEvent?.requestPermission === "function") {
    requests.push(window.DeviceOrientationEvent.requestPermission());
  }

  try {
    const results = await Promise.all(requests);
    state.permissionGranted = results.every((result) => result === "granted") || results.length === 0;
    if (!state.permissionGranted) {
      log("Sensor permission was not granted.");
      return false;
    }
    startListening();
    els.permissionButton.textContent = "Motion Enabled";
    els.permissionButton.disabled = true;
    els.recordButton.disabled = false;
    els.zeroButton.disabled = false;
    updateRecorderButtons();
    log("Sensor permission granted. Waiting for motion samples...");
    return true;
  } catch (error) {
    log(`Permission request failed: ${error.message}`);
    return false;
  }
}

async function acquireWakeLock() {
  if (!("wakeLock" in navigator)) return;
  try {
    state.wakeLock = await navigator.wakeLock.request("screen");
  } catch (error) {
    log(`Wake lock unavailable: ${error.message}`);
  }
}

function releaseWakeLock() {
  if (!state.wakeLock) return;
  state.wakeLock.release().catch(() => {});
  state.wakeLock = null;
}

function normalizeNumber(value) {
  return Number.isFinite(value) ? value : null;
}

function onOrientation(event) {
  state.latestOrientation = {
    absolute: Boolean(event.absolute),
    alpha: normalizeNumber(event.alpha),
    beta: normalizeNumber(event.beta),
    gamma: normalizeNumber(event.gamma)
  };
}

function startListening() {
  if (state.listening) return;
  window.addEventListener("deviceorientation", onOrientation);
  window.addEventListener("devicemotion", onMotion);
  state.listening = true;
}

function sampleFromMotion(now) {
  const accel = state.latestMotion.acceleration || {};
  const accelG = state.latestMotion.accelerationIncludingGravity || {};
  const rotation = state.latestMotion.rotationRate || {};
  const lateralG = currentLateralG();
  const forwardG = currentForwardG();
  const verticalG = currentVerticalG();
  return {
    index: state.samples.length,
    t_ms: Math.round(elapsedMs(now) * 1000) / 1000,
    wall_time: new Date().toISOString(),
    lateral_axis: lateralAxis(),
    forward_axis: forwardAxis(),
    inverted: els.invertAxis.checked,
    ...calibrationSummary(),
    lateral_g: Number(lateralG.toFixed(6)),
    forward_g: Number(forwardG.toFixed(6)),
    vertical_g: Number(verticalG.toFixed(6)),
    ax: normalizeNumber(accel.x),
    ay: normalizeNumber(accel.y),
    az: normalizeNumber(accel.z),
    agx: normalizeNumber(accelG.x),
    agy: normalizeNumber(accelG.y),
    agz: normalizeNumber(accelG.z),
    alpha_rate: normalizeNumber(rotation.alpha),
    beta_rate: normalizeNumber(rotation.beta),
    gamma_rate: normalizeNumber(rotation.gamma),
    orientation_absolute: state.latestOrientation?.absolute ?? null,
    orientation_alpha: state.latestOrientation?.alpha ?? null,
    orientation_beta: state.latestOrientation?.beta ?? null,
    orientation_gamma: state.latestOrientation?.gamma ?? null
  };
}

function onMotion(event) {
  const now = performance.now();
  state.latestMotion = {
    acceleration: event.acceleration || {},
    accelerationIncludingGravity: event.accelerationIncludingGravity || {},
    rotationRate: event.rotationRate || {},
    interval: normalizeNumber(event.interval)
  };
  state.lastMotionAt = now;
  state.rateWindow.push(now);
  state.rateWindow = state.rateWindow.filter((time) => now - time <= 2000);

  const liveSample = sampleFromMotion(now);
  state.liveTrace.push({ ...liveSample, index: state.liveTrace.length });
  if (state.liveTrace.length > MAX_TRACE_POINTS) {
    state.liveTrace.splice(0, state.liveTrace.length - MAX_TRACE_POINTS);
  }

  if (!state.recording || state.paused) return;
  if (now - state.lastRecordedSampleAt < TARGET_SAMPLE_MS) return;
  state.lastRecordedSampleAt = now;

  state.samples.push({ ...liveSample, index: state.samples.length });
  if (state.samples.length > MAX_TRACE_POINTS * 20 && state.samples.length % 100 === 0) {
    log("Recording is getting large; stop to save/export soon.");
  }
}

function calibrateZero() {
  if (!state.latestMotion?.accelerationIncludingGravity) {
    log("No motion sample yet. Tap Enable, then move the phone slightly.");
    return false;
  }
  state.zeroOffsetG = {
    x: rawAxisValueG("x"),
    y: rawAxisValueG("y"),
    z: rawAxisValueG("z")
  };
  state.calibrated = true;
  state.calibratedAt = new Date().toISOString();
  log(`Calibrated X/Y/Z baseline. Lateral=${lateralAxis().toUpperCase()}, forward=${forwardAxis().toUpperCase()}.`);
  return true;
}

function updateRecorderButtons() {
  if (!state.permissionGranted) {
    els.recordButton.textContent = "Enable Motion";
    els.recordButton.classList.remove("danger");
    els.pauseButton.disabled = true;
    els.pauseButton.textContent = "Pause";
    return;
  }

  if (state.recording) {
    els.recordButton.textContent = "Stop & Save";
    els.recordButton.classList.add("danger");
    els.pauseButton.disabled = false;
    els.pauseButton.textContent = state.paused ? "Resume" : "Pause";
    return;
  }
  els.recordButton.textContent = "Start Recording";
  els.recordButton.classList.remove("danger");
  els.pauseButton.disabled = true;
  els.pauseButton.textContent = "Pause";
}

function startRecording() {
  if (!state.permissionGranted) {
    requestSensorPermission().then((granted) => {
      if (granted) startRecording();
    });
    return;
  }

  if (!state.latestMotion?.accelerationIncludingGravity) {
    log("Motion is enabled, but no samples have arrived yet. Move the phone slightly or try Safari on iPhone / Chrome on Android.");
    return;
  }

  if (!state.calibrated) {
    const didCalibrate = calibrateZero();
    if (!didCalibrate) return;
    log("Auto-calibrated at recording start.");
  }
  state.samples = [];
  state.startedAt = performance.now();
  state.startedWallClock = new Date().toISOString();
  state.pausedDuration = 0;
  state.pauseStartedAt = 0;
  state.lastRecordedSampleAt = 0;
  state.recording = true;
  state.paused = false;
  state.selectedRecordingId = null;
  updateExportButtons(false);
  updateRecorderButtons();
  setRecordingState("Recording");
  acquireWakeLock();
  log(`Recording started${els.runLabel.value ? `: ${els.runLabel.value}` : ""}.`);
}

async function stopAndSaveRecording() {
  state.recording = false;
  state.paused = false;
  updateRecorderButtons();
  setRecordingState("Saving");
  releaseWakeLock();

  if (!state.samples.length) {
    setRecordingState("Stopped");
    log("Recording stopped with no samples. Nothing saved.");
    return;
  }

  const saved = await saveRecording();
  setRecordingState("Saved");
  updateExportButtons(true);
  setView("recordings");
  log(`Recording stopped and saved with ${saved.summary.samples} samples.`);
}

function toggleRecording() {
  if (state.recording) {
    stopAndSaveRecording().catch((error) => {
      setRecordingState("Stopped");
      log(`Save failed: ${error.message}`);
    });
  } else {
    startRecording();
  }
}

function togglePause() {
  if (!state.recording) return;
  if (state.paused) {
    state.pausedDuration += performance.now() - state.pauseStartedAt;
    state.paused = false;
    setRecordingState("Recording");
    log("Recording resumed.");
  } else {
    state.paused = true;
    state.pauseStartedAt = performance.now();
    setRecordingState("Paused");
    log("Recording paused.");
  }
  updateRecorderButtons();
}

function setRecordingState(text) {
  els.recordingState.textContent = text;
  els.recordingState.classList.toggle("recording", text === "Recording");
  els.recordingState.classList.toggle("paused", text === "Paused" || text === "Saving");
}

function updateExportButtons(enabled) {
  els.downloadCsvButton.disabled = !enabled;
  els.downloadJsonButton.disabled = !enabled;
  els.clearButton.disabled = !enabled;
}

function statsFor(samples) {
  const durationSec = samples.at(-1)?.t_ms ? samples.at(-1).t_ms / 1000 : 0;
  const leftPeak = samples.reduce((min, sample) => Math.min(min, sample.lateral_g), 0);
  const rightPeak = samples.reduce((max, sample) => Math.max(max, sample.lateral_g), 0);
  const hz = durationSec > 0 ? samples.length / durationSec : 0;
  return {
    duration_s: Number(durationSec.toFixed(3)),
    sample_rate_hz: Number(hz.toFixed(2)),
    left_peak_g: Number(leftPeak.toFixed(4)),
    right_peak_g: Number(rightPeak.toFixed(4)),
    max_abs_g: Number(Math.max(Math.abs(leftPeak), Math.abs(rightPeak)).toFixed(4))
  };
}

function currentSummary() {
  return {
    app: "inertial-recorder",
    version: APP_VERSION,
    label: els.runLabel.value.trim(),
    started_at: state.startedWallClock,
    lateral_axis: lateralAxis(),
    forward_axis: forwardAxis(),
    inverted: els.invertAxis.checked,
    ...calibrationSummary(),
    samples: state.samples.length,
    ...statsFor(state.samples)
  };
}

function rowsForCsv(samples = state.samples) {
  const columns = [
    "index",
    "t_ms",
    "wall_time",
    "lateral_axis",
    "forward_axis",
    "inverted",
    "calibrated",
    "calibrated_at",
    "zero_offset_x_g",
    "zero_offset_y_g",
    "zero_offset_z_g",
    "lateral_g",
    "forward_g",
    "vertical_g",
    "ax",
    "ay",
    "az",
    "agx",
    "agy",
    "agz",
    "alpha_rate",
    "beta_rate",
    "gamma_rate",
    "orientation_absolute",
    "orientation_alpha",
    "orientation_beta",
    "orientation_gamma"
  ];
  const escapeCell = (value) => {
    if (value === null || value === undefined) return "";
    const text = String(value);
    return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  return [columns.join(","), ...samples.map((sample) => columns.map((key) => escapeCell(sample[key])).join(","))].join("\n");
}

function download(name, type, contents) {
  const blob = new Blob([contents], { type });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  URL.revokeObjectURL(url);
}

function filename(ext, summary = currentSummary()) {
  const label = (summary.label || "tesla-drive").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const stamp = (summary.started_at || new Date().toISOString()).replace(/[:.]/g, "-");
  return `${label || "inertial-recording"}-${stamp}.${ext}`;
}

function selectedRecording() {
  return state.savedRecordings.find((recording) => recording.id === state.selectedRecordingId) || null;
}

function exportSamples() {
  const saved = selectedRecording();
  if (saved) return { summary: saved.summary, samples: saved.samples };
  return { summary: currentSummary(), samples: state.samples };
}

function downloadCsv() {
  const { summary, samples } = exportSamples();
  download(filename("csv", summary), "text/csv;charset=utf-8", rowsForCsv(samples));
}

function downloadJson() {
  const { summary, samples } = exportSamples();
  download(filename("json", summary), "application/json;charset=utf-8", JSON.stringify({ summary, samples }, null, 2));
}

function clearSelection() {
  state.samples = [];
  state.selectedRecordingId = null;
  state.startedAt = 0;
  state.startedWallClock = "";
  updateExportButtons(false);
  renderAll();
  log("Selection cleared.");
}

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "id" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function withStore(mode, callback) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, mode);
    const store = tx.objectStore(STORE_NAME);
    const result = callback(store);
    tx.oncomplete = () => {
      db.close();
      resolve(result);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

async function saveRecording() {
  const summary = currentSummary();
  const recording = {
    id: crypto.randomUUID(),
    saved_at: new Date().toISOString(),
    summary,
    samples: [...state.samples]
  };
  await withStore("readwrite", (store) => store.put(recording));
  state.selectedRecordingId = recording.id;
  await loadRecordings();
  return recording;
}

async function deleteRecording(id) {
  await withStore("readwrite", (store) => store.delete(id));
  if (state.selectedRecordingId === id) state.selectedRecordingId = null;
  await loadRecordings();
  updateExportButtons(state.samples.length > 0 || Boolean(selectedRecording()));
}

async function loadRecordings() {
  const recordings = await withStore("readonly", (store) => {
    const request = store.getAll();
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  });
  state.savedRecordings = recordings.sort((a, b) => b.saved_at.localeCompare(a.saved_at));
  renderRecordings();
}

function renderRecordings() {
  els.recordingList.textContent = "";
  if (!state.savedRecordings.length) {
    const empty = document.createElement("div");
    empty.className = "recording-card empty";
    empty.innerHTML = "<div><strong>No saved recordings</strong><span>Stop a recording to save it locally in this browser.</span></div>";
    els.recordingList.append(empty);
    updateExportButtons(false);
    return;
  }

  for (const recording of state.savedRecordings) {
    const card = document.createElement("div");
    card.className = "recording-card";
    if (recording.id === state.selectedRecordingId) card.classList.add("selected");

    const label = recording.summary.label || "Untitled drive";
    const when = formatDateTime(recording.summary.started_at || recording.saved_at);
    const metaParts = [
      `${recording.summary.samples} samples`,
      `${recording.summary.duration_s.toFixed(1)}s`,
      `${recording.summary.sample_rate_hz.toFixed(1)} Hz`,
      `peak ${formatG(recording.summary.max_abs_g)}`
    ];

    const text = document.createElement("div");
    const title = document.createElement("strong");
    const meta = document.createElement("span");
    const saved = document.createElement("span");
    const actions = document.createElement("div");
    const useButton = document.createElement("button");
    const deleteButton = document.createElement("button");

    title.textContent = label;
    saved.textContent = when;
    meta.textContent = metaParts.join(" · ");
    actions.className = "button-row";
    useButton.type = "button";
    useButton.dataset.action = "select";
    useButton.dataset.id = recording.id;
    useButton.textContent = "Select";
    deleteButton.type = "button";
    deleteButton.dataset.action = "delete";
    deleteButton.dataset.id = recording.id;
    deleteButton.textContent = "Delete";

    text.append(title, saved, meta);
    actions.append(useButton, deleteButton);
    card.append(text, actions);
    els.recordingList.append(card);
  }
}

function activeTraceSamples() {
  if (state.recording || state.samples.length) return state.samples;
  const saved = selectedRecording();
  if (saved) return saved.samples;
  return state.liveTrace;
}

function renderMetrics() {
  const lateral = currentLateralG();
  const forward = currentForwardG();
  const vertical = currentVerticalG();
  const metricSamples = state.recording || state.samples.length ? state.samples : state.liveTrace;
  const stats = statsFor(metricSamples);
  const now = performance.now();
  const sensorLive = state.lastMotionAt && now - state.lastMotionAt < 2500;
  const hz = state.rateWindow.length > 1 ? (state.rateWindow.length - 1) / ((state.rateWindow.at(-1) - state.rateWindow[0]) / 1000) : 0;

  els.currentLateral.textContent = formatG(lateral);
  els.currentForward.textContent = formatG(forward);
  els.currentVertical.textContent = formatG(vertical);
  els.leftPeak.textContent = formatG(stats.left_peak_g);
  els.rightPeak.textContent = formatG(stats.right_peak_g);
  els.sampleCount.textContent = (state.recording ? state.samples.length : metricSamples.length).toLocaleString();
  els.sampleRate.textContent = `${(state.recording ? stats.sample_rate_hz : hz).toFixed(0)} Hz`;
  els.sensorState.textContent = sensorLive ? "Sensor live" : "No samples";
  els.sensorState.classList.toggle("live", Boolean(sensorLive));
  els.sensorState.classList.toggle("muted", !sensorLive);
  els.calibrationState.textContent = state.calibrated ? "Calibrated" : "Uncalibrated";
  els.calibrationState.classList.toggle("live", state.calibrated);
  els.calibrationState.classList.toggle("muted", !state.calibrated);
  setMeterBar(els.forwardBar, forward);
  setMeterBar(els.verticalBar, vertical);
}

function setMeterBar(element, value) {
  const clamped = Math.max(-1, Math.min(1, value));
  const width = `${Math.max(4, Math.abs(clamped) * 50)}%`;
  element.style.width = width;
  element.style.left = clamped < 0 ? `calc(50% - ${width})` : "50%";
  element.classList.toggle("negative", clamped < 0);
}

function chooseScale(samples) {
  const recent = samples.slice(-MAX_TRACE_POINTS);
  const maxAbs = recent.reduce((max, sample) => Math.max(max, Math.abs(sample.lateral_g)), 0);
  const padded = Math.max(0.25, maxAbs * 1.25);
  if (padded <= 0.5) return 0.5;
  if (padded <= 0.75) return 0.75;
  if (padded <= 1) return 1;
  return Math.ceil(padded * 2) / 2;
}

function drawTrace() {
  const canvas = els.traceCanvas;
  const rect = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const width = Math.max(1, Math.round(rect.width * dpr));
  const height = Math.max(1, Math.round(rect.height * dpr));
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }

  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = "#11161b";
  ctx.fillRect(0, 0, width, height);

  const centerX = width / 2;
  const traceSamples = activeTraceSamples().slice(-MAX_TRACE_POINTS).reverse();
  const scale = chooseScale(activeTraceSamples());
  const xFor = (g) => centerX + (g / scale) * (width * 0.44);
  els.scaleLeft.textContent = formatG(-scale);
  els.scaleRight.textContent = formatG(scale);

  ctx.strokeStyle = "#43505d";
  ctx.lineWidth = 1 * dpr;
  for (let g = -scale; g <= scale + 0.001; g += scale / 2) {
    const x = xFor(g);
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
    ctx.stroke();
  }

  ctx.strokeStyle = "#f5f1e6";
  ctx.lineWidth = 2 * dpr;
  ctx.beginPath();
  ctx.moveTo(centerX, 0);
  ctx.lineTo(centerX, height);
  ctx.stroke();

  ctx.fillStyle = "#66b7ff";
  ctx.beginPath();
  ctx.moveTo(centerX - 7 * dpr, 18 * dpr);
  ctx.lineTo(centerX, 4 * dpr);
  ctx.lineTo(centerX + 7 * dpr, 18 * dpr);
  ctx.closePath();
  ctx.fill();

  if (traceSamples.length < 2) return;
  const rowHeight = height / MAX_TRACE_POINTS;
  ctx.strokeStyle = state.recording ? "#5ee08a" : "#66b7ff";
  ctx.lineWidth = 2.4 * dpr;
  ctx.beginPath();
  traceSamples.forEach((sample, index) => {
    const x = xFor(sample.lateral_g);
    const y = index * rowHeight;
    if (index === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();
}

function renderAll() {
  renderMetrics();
  drawTrace();
}

function animationFrame() {
  renderAll();
  state.raf = requestAnimationFrame(animationFrame);
}

function bindEvents() {
  els.recordViewButton.addEventListener("click", () => setView("record"));
  els.recordingsViewButton.addEventListener("click", () => setView("recordings"));
  els.permissionButton.addEventListener("click", requestSensorPermission);
  els.zeroButton.addEventListener("click", calibrateZero);
  els.recordButton.addEventListener("click", toggleRecording);
  els.pauseButton.addEventListener("click", togglePause);
  els.downloadCsvButton.addEventListener("click", downloadCsv);
  els.downloadJsonButton.addEventListener("click", downloadJson);
  els.clearButton.addEventListener("click", clearSelection);
  els.axisSelect.addEventListener("change", calibrateZero);
  els.invertAxis.addEventListener("change", calibrateZero);
  els.recordingList.addEventListener("click", async (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    const { action, id } = button.dataset;
    if (action === "select") {
      state.selectedRecordingId = id;
      state.samples = selectedRecording()?.samples || [];
      updateExportButtons(true);
      renderRecordings();
      setView("record");
      log("Saved recording selected for chart/export.");
    }
    if (action === "delete") {
      await deleteRecording(id);
      log("Saved recording deleted.");
    }
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && state.recording && !state.paused) acquireWakeLock();
  });
}

setSupportLine();
bindEvents();
loadRecordings().catch((error) => log(`IndexedDB unavailable: ${error.message}`));
drawTrace();
animationFrame();
log("Ready. Tap Enable to start live sensor samples.");
