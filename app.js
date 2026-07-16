const APP_VERSION = "0.2.0";
const G_PER_MPS2 = 9.80665;
const TARGET_SAMPLE_MS = 100;
const MAX_TRACE_POINTS = 900;
const DB_NAME = "inertial-recorder";
const DB_VERSION = 1;
const STORE_NAME = "recordings";

const els = {
  supportLine: document.querySelector("#supportLine"),
  recordingState: document.querySelector("#recordingState"),
  sampleRate: document.querySelector("#sampleRate"),
  currentLateral: document.querySelector("#currentLateral"),
  leftPeak: document.querySelector("#leftPeak"),
  rightPeak: document.querySelector("#rightPeak"),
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
  saveButton: document.querySelector("#saveButton"),
  downloadCsvButton: document.querySelector("#downloadCsvButton"),
  downloadJsonButton: document.querySelector("#downloadJsonButton"),
  clearButton: document.querySelector("#clearButton"),
  recordingList: document.querySelector("#recordingList"),
  eventLog: document.querySelector("#eventLog")
};

const state = {
  permissionGranted: false,
  recording: false,
  paused: false,
  startedAt: 0,
  startedWallClock: "",
  pauseStartedAt: 0,
  pausedDuration: 0,
  lastSampleAt: 0,
  latestMotion: null,
  latestOrientation: null,
  zeroOffsetG: 0,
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

function elapsedMs(now = performance.now()) {
  if (!state.startedAt) return 0;
  const activePause = state.paused ? now - state.pauseStartedAt : 0;
  return now - state.startedAt - state.pausedDuration - activePause;
}

function currentAxisValueG() {
  const accel = state.latestMotion?.accelerationIncludingGravity;
  if (!accel) return 0;
  const axis = els.axisSelect.value;
  const raw = Number.isFinite(accel[axis]) ? accel[axis] / G_PER_MPS2 : 0;
  const direction = els.invertAxis.checked ? -1 : 1;
  return direction * (raw - state.zeroOffsetG);
}

function setSupportLine() {
  const support = sensorSupport();
  const parts = [
    support.motion ? "motion available" : "motion unavailable",
    support.orientation ? "orientation available" : "orientation unavailable",
    support.secure ? "secure context" : "HTTPS required on phones",
    "10 Hz target"
  ];
  els.supportLine.textContent = `${parts.join(" · ")} · v${APP_VERSION}`;
  const enabled = support.motion;
  els.permissionButton.disabled = !enabled;
  els.recordButton.disabled = !enabled;
  els.zeroButton.disabled = !enabled;
}

async function requestSensorPermission() {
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
    if (state.permissionGranted) {
      els.recordButton.disabled = false;
      els.zeroButton.disabled = false;
      log("Sensor permission granted.");
    } else {
      log("Sensor permission was not granted.");
    }
  } catch (error) {
    log(`Permission request failed: ${error.message}`);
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

function onMotion(event) {
  state.latestMotion = {
    acceleration: event.acceleration || {},
    accelerationIncludingGravity: event.accelerationIncludingGravity || {},
    rotationRate: event.rotationRate || {},
    interval: normalizeNumber(event.interval)
  };

  if (!state.recording || state.paused) return;

  const now = performance.now();
  if (now - state.lastSampleAt < TARGET_SAMPLE_MS) return;
  state.lastSampleAt = now;

  const accel = state.latestMotion.acceleration || {};
  const accelG = state.latestMotion.accelerationIncludingGravity || {};
  const rotation = state.latestMotion.rotationRate || {};
  const lateralG = currentAxisValueG();
  state.samples.push({
    index: state.samples.length,
    t_ms: Math.round(elapsedMs(now) * 1000) / 1000,
    wall_time: new Date().toISOString(),
    axis: els.axisSelect.value,
    inverted: els.invertAxis.checked,
    zero_offset_g: Number(state.zeroOffsetG.toFixed(6)),
    lateral_g: Number(lateralG.toFixed(6)),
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
  });

  if (state.samples.length > MAX_TRACE_POINTS * 20) {
    log("Recording is getting large; save/export soon.");
  }
}

function calibrateZero() {
  const accel = state.latestMotion?.accelerationIncludingGravity;
  if (!accel) {
    log("No motion sample yet.");
    return;
  }
  const axis = els.axisSelect.value;
  const direction = els.invertAxis.checked ? -1 : 1;
  state.zeroOffsetG = direction * ((accel[axis] || 0) / G_PER_MPS2);
  log(`Zero set on ${axis.toUpperCase()} axis.`);
}

function startRecording() {
  state.samples = [];
  state.startedAt = performance.now();
  state.startedWallClock = new Date().toISOString();
  state.pausedDuration = 0;
  state.pauseStartedAt = 0;
  state.lastSampleAt = 0;
  state.recording = true;
  state.paused = false;
  state.selectedRecordingId = null;
  els.recordButton.textContent = "Stop";
  els.recordButton.classList.add("danger");
  els.pauseButton.textContent = "Pause";
  els.pauseButton.disabled = false;
  els.saveButton.disabled = true;
  updateExportButtons(false);
  setRecordingState("Recording");
  acquireWakeLock();
  log(`Recording started${els.runLabel.value ? `: ${els.runLabel.value}` : ""}.`);
}

function stopRecording() {
  state.recording = false;
  state.paused = false;
  els.recordButton.textContent = "Start";
  els.recordButton.classList.remove("danger");
  els.pauseButton.disabled = true;
  els.pauseButton.textContent = "Pause";
  els.saveButton.disabled = state.samples.length === 0;
  updateExportButtons(state.samples.length > 0);
  setRecordingState("Stopped");
  releaseWakeLock();
  log(`Recording stopped with ${state.samples.length} samples.`);
}

function toggleRecording() {
  if (state.recording) stopRecording();
  else startRecording();
}

function togglePause() {
  if (!state.recording) return;
  if (state.paused) {
    state.pausedDuration += performance.now() - state.pauseStartedAt;
    state.paused = false;
    els.pauseButton.textContent = "Pause";
    setRecordingState("Recording");
    log("Recording resumed.");
  } else {
    state.paused = true;
    state.pauseStartedAt = performance.now();
    els.pauseButton.textContent = "Resume";
    setRecordingState("Paused");
    log("Recording paused.");
  }
}

function setRecordingState(text) {
  els.recordingState.textContent = text;
  els.recordingState.classList.toggle("recording", text === "Recording");
  els.recordingState.classList.toggle("paused", text === "Paused");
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
    axis: els.axisSelect.value,
    inverted: els.invertAxis.checked,
    zero_offset_g: Number(state.zeroOffsetG.toFixed(6)),
    samples: state.samples.length,
    ...statsFor(state.samples)
  };
}

function rowsForCsv(samples = state.samples) {
  const columns = [
    "index",
    "t_ms",
    "wall_time",
    "axis",
    "inverted",
    "zero_offset_g",
    "lateral_g",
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

function clearRecording() {
  state.samples = [];
  state.selectedRecordingId = null;
  state.startedAt = 0;
  state.startedWallClock = "";
  els.saveButton.disabled = true;
  updateExportButtons(false);
  renderAll();
  log("Working recording cleared.");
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
  if (!state.samples.length) return;
  const summary = currentSummary();
  const recording = {
    id: crypto.randomUUID(),
    saved_at: new Date().toISOString(),
    summary,
    samples: state.samples
  };
  await withStore("readwrite", (store) => store.put(recording));
  state.selectedRecordingId = recording.id;
  els.saveButton.disabled = true;
  log(`Saved ${summary.samples} samples.`);
  await loadRecordings();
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
    empty.className = "recording-card";
    empty.innerHTML = "<div><strong>No saved recordings</strong><span>Saved runs stay in this browser.</span></div>";
    els.recordingList.append(empty);
    return;
  }

  for (const recording of state.savedRecordings.slice(0, 8)) {
    const card = document.createElement("div");
    card.className = "recording-card";
    const label = recording.summary.label || "Untitled drive";
    const when = new Date(recording.summary.started_at || recording.saved_at).toLocaleString();
    const text = document.createElement("div");
    const title = document.createElement("strong");
    const meta = document.createElement("span");
    const actions = document.createElement("div");
    const useButton = document.createElement("button");
    const deleteButton = document.createElement("button");

    title.textContent = label;
    meta.textContent = `${when} · ${recording.summary.samples} samples · peak ${formatG(recording.summary.max_abs_g)}`;
    actions.className = "button-row";
    useButton.type = "button";
    useButton.dataset.action = "select";
    useButton.dataset.id = recording.id;
    useButton.textContent = "Use";
    deleteButton.type = "button";
    deleteButton.dataset.action = "delete";
    deleteButton.dataset.id = recording.id;
    deleteButton.textContent = "Delete";

    text.append(title, meta);
    actions.append(useButton, deleteButton);
    card.append(text, actions);
    els.recordingList.append(card);
  }
}

function renderMetrics() {
  const lateral = currentAxisValueG();
  const stats = statsFor(state.samples);
  els.currentLateral.textContent = formatG(lateral);
  els.leftPeak.textContent = formatG(stats.left_peak_g);
  els.rightPeak.textContent = formatG(stats.right_peak_g);
  els.sampleCount.textContent = state.samples.length.toLocaleString();
  els.sampleRate.textContent = `${stats.sample_rate_hz.toFixed(0)} Hz`;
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
  const samples = state.samples.slice(-MAX_TRACE_POINTS).reverse();
  const scale = chooseScale(state.samples);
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

  if (samples.length < 2) return;
  const rowHeight = height / MAX_TRACE_POINTS;
  ctx.strokeStyle = "#5ee08a";
  ctx.lineWidth = 2.4 * dpr;
  ctx.beginPath();
  samples.forEach((sample, index) => {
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
  els.permissionButton.addEventListener("click", requestSensorPermission);
  els.zeroButton.addEventListener("click", calibrateZero);
  els.recordButton.addEventListener("click", toggleRecording);
  els.pauseButton.addEventListener("click", togglePause);
  els.saveButton.addEventListener("click", saveRecording);
  els.downloadCsvButton.addEventListener("click", downloadCsv);
  els.downloadJsonButton.addEventListener("click", downloadJson);
  els.clearButton.addEventListener("click", clearRecording);
  els.axisSelect.addEventListener("change", calibrateZero);
  els.invertAxis.addEventListener("change", calibrateZero);
  els.recordingList.addEventListener("click", async (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    const { action, id } = button.dataset;
    if (action === "select") {
      state.selectedRecordingId = id;
      updateExportButtons(true);
      log("Saved recording selected for export.");
    }
    if (action === "delete") {
      await deleteRecording(id);
      log("Saved recording deleted.");
    }
  });
  window.addEventListener("deviceorientation", onOrientation);
  window.addEventListener("devicemotion", onMotion);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && state.recording && !state.paused) acquireWakeLock();
  });
}

setSupportLine();
bindEvents();
loadRecordings().catch((error) => log(`IndexedDB unavailable: ${error.message}`));
drawTrace();
animationFrame();
log("Ready.");
