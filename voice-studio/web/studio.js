const find = (id) => document.getElementById(id);
const form = find("speech-form");
const script = find("script");
const audio = find("audio");
const canvas = find("waveform");
const context = canvas.getContext("2d");
const takeList = find("takes");
const takes = [];
let active;

function samplePeaks(buffer, bars = 100) {
  // The local speech endpoint returns a standard mono PCM16 WAV.
  const view = new DataView(buffer);
  let offset = 12;
  while (offset + 8 <= view.byteLength) {
    const size = view.getUint32(offset + 4, true);
    if (view.getUint32(offset) === 0x64617461) {
      const samples = Math.floor(Math.min(size, view.byteLength - offset - 8) / 2);
      return Array.from({ length: bars }, (_, index) => {
        const begin = Math.floor(index * samples / bars);
        const end = Math.floor((index + 1) * samples / bars);
        let peak = 0;
        for (let sample = begin; sample < end; sample++) {
          peak = Math.max(peak, Math.abs(view.getInt16(offset + 8 + sample * 2, true)) / 32768);
        }
        return peak;
      });
    }
    offset += 8 + size + (size % 2);
  }
  return [];
}

function drawWaveform() {
  const { width, height } = canvas.getBoundingClientRect();
  const scale = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  context.scale(scale, scale);
  if (!active?.peaks.length || !width) return;
  const gradient = context.createLinearGradient(0, 0, width, 0);
  gradient.addColorStop(0, "#ac85ff");
  gradient.addColorStop(1, "#6ee6eb");
  const progress = audio.duration > 0 ? audio.currentTime / audio.duration : 0;
  const step = width / active.peaks.length;
  active.peaks.forEach((peak, index) => {
    const bar = Math.max(2, peak * height * .84);
    context.fillStyle = gradient;
    context.globalAlpha = index / active.peaks.length <= progress ? 1 : .57;
    context.fillRect(index * step, (height - bar) / 2, Math.max(1, step * .60), bar);
  });
  context.globalAlpha = 1;
  context.fillStyle = "#f3eaff";
  if (progress > 0) context.fillRect(width * progress - 1, 0, 2, height);
}

function clock(seconds) {
  if (!Number.isFinite(seconds)) return "0:00";
  return Math.floor(seconds / 60) + ":" + String(Math.floor(seconds % 60)).padStart(2, "0");
}

function updatePlayback() {
  find("duration").textContent = clock(audio.currentTime) + " / " + clock(audio.duration);
  drawWaveform();
}

function showTake(take) {
  active = take;
  audio.src = take.url;
  const download = find("download");
  download.href = take.url;
  download.download = take.filename;
  find("wave-hint").hidden = true;
  find("playback-controls").hidden = false;
  for (const button of takeList.querySelectorAll("button")) {
    button.setAttribute("aria-pressed", String(button.dataset.take === take.filename));
  }
  updatePlayback();
}

function addTake(take) {
  takes.unshift(take);
  if (takes.length > 12) {
    URL.revokeObjectURL(takes.pop().url);
    takeList.lastElementChild.remove();
  }
  const row = document.createElement("li");
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.take = take.filename;
  const title = document.createElement("strong");
  title.textContent = take.title;
  const detail = document.createElement("span");
  detail.textContent = take.speaker + " · " + take.style + " · " + take.time;
  button.append(title, detail);
  button.addEventListener("click", () => showTake(take));
  row.append(button);
  takeList.prepend(row);
  find("no-takes").hidden = true;
  showTake(take);
}

function renderStatus(message, error = false) {
  const status = find("render-status");
  status.textContent = message;
  status.hidden = !message;
  status.classList.toggle("error", error);
}

async function showEngine() {
  const badge = find("device");
  try {
    const response = await fetch("/api/status");
    if (!response.ok) throw new Error("Engine status unavailable.");
    const data = await response.json();
    badge.classList.toggle("ready", data.ready);
    badge.classList.toggle("unavailable", !data.ready);
    badge.lastElementChild.textContent = data.ready ? data.device : "GPU setup needed";
    badge.title = data.ready ? "Qwen3-TTS · Local GPU" : data.message;
    return data;
  } catch (error) {
    badge.classList.add("unavailable");
    badge.lastElementChild.textContent = "Engine unavailable";
    badge.title = error.message;
    return null;
  }
}

function updateCount() {
  find("count").textContent = script.value.length.toLocaleString("en-US") + " / 3,000";
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = find("generate");
  if (button.disabled) return;
  const settings = Object.fromEntries(new FormData(form));
  settings.text = settings.text.trim();
  settings.intensity = Number(settings.intensity);
  if (!settings.text) {
    renderStatus("Enter a script before generating audio.", true);
    script.focus();
    return;
  }
  button.disabled = true;
  button.textContent = "Rendering…";
  renderStatus("Preparing the speech engine…");
  try {
    const engine = await showEngine();
    if (!engine?.ready) throw new Error(engine?.message || "The speech engine is unavailable.");
    renderStatus(engine.model_loaded ? "Rendering your take…" : "Loading the speech model. The first run may download model files.");
    const response = await fetch("/api/speech", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(settings),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      const detail = Array.isArray(data.detail) ? data.detail[0]?.msg : data.detail;
      throw new Error(detail || "The studio could not render this take.");
    }
    const wav = await response.blob();
    const now = new Date();
    addTake({
      title: settings.text.split(/\s+/).slice(0, 9).join(" "),
      style: settings.style,
      speaker: settings.speaker.replaceAll("_", " "),
      time: now.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }),
      url: URL.createObjectURL(wav),
      filename: "nexus-take-" + now.getTime() + ".wav",
      peaks: samplePeaks(await wav.arrayBuffer()),
    });
    renderStatus("Take ready.");
  } catch (error) {
    renderStatus(error.message, true);
  } finally {
    button.disabled = false;
    button.textContent = "Generate audio";
  }
});

script.addEventListener("input", updateCount);
find("intensity").addEventListener("input", (event) => {
  find("intensity-display").value = event.target.value + " / 5";
});
find("example").addEventListener("click", () => {
  if (script.value.trim()) {
    renderStatus("Clear the script field to load the example.");
    script.focus();
    return;
  }
  script.value = find("language").value === "Portuguese"
    ? "Eu disse que tinha tudo sob controle.\n\nNaquele exato instante, a porta caiu."
    : "I told them I had everything under control.\n\nThat was the exact moment the door fell off.";
  updateCount();
  renderStatus("");
  script.focus();
});
audio.addEventListener("loadedmetadata", updatePlayback);
audio.addEventListener("timeupdate", updatePlayback);
new ResizeObserver(drawWaveform).observe(canvas);
updateCount();
void showEngine();
