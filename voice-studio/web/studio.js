const find = (id) => document.getElementById(id);
const form = find("speech-form");
const script = find("script");
const audio = find("audio");
const canvas = find("waveform");
const context = canvas.getContext("2d");
const takeList = find("takes");
const libraryStatus = find("library-status");
let active;
let selection = 0;
let libraryVersion = 0;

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

async function showTake(filename, wav) {
  const currentSelection = ++selection;
  if (!wav) {
    const response = await fetch("/api/takes/" + encodeURIComponent(filename), { cache: "no-store" });
    if (!response.ok) throw new Error("Could not open this recording. Refresh the list if the file was moved.");
    wav = await response.blob();
  }
  const peaks = samplePeaks(await wav.arrayBuffer());
  if (currentSelection !== selection) return;
  const previous = active;
  active = { filename, peaks, url: URL.createObjectURL(wav) };
  audio.src = active.url;
  const download = find("download");
  download.href = active.url;
  download.download = filename;
  if (previous) URL.revokeObjectURL(previous.url);
  find("wave-hint").hidden = true;
  find("playback-controls").hidden = false;
  updateTakeSelection();
  updatePlayback();
}

function updateTakeSelection() {
  for (const button of takeList.querySelectorAll("button")) {
    button.setAttribute("aria-pressed", String(button.dataset.take === active?.filename));
  }
}

function takeRow(take) {
  const row = document.createElement("li");
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.take = take.filename;
  const title = document.createElement("strong");
  title.textContent = take.title;
  title.title = take.title;
  const detail = document.createElement("span");
  const time = new Date(take.saved_at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
  detail.textContent = [take.speaker.replaceAll("_", " "), take.style, time].filter(Boolean).join(" · ");
  button.append(title, detail);
  button.addEventListener("click", async () => {
    try {
      await showTake(take.filename);
      libraryStatus.hidden = true;
    } catch (error) {
      libraryStatus.textContent = error.message;
      libraryStatus.hidden = false;
    }
  });
  row.append(button);
  return row;
}

async function loadTakes() {
  const version = ++libraryVersion;
  try {
    const response = await fetch("/api/takes", { cache: "no-store" });
    if (!response.ok) throw new Error("Could not load saved audios.");
    const takes = await response.json();
    if (version !== libraryVersion) return;
    takeList.replaceChildren(...takes.map(takeRow));
    libraryStatus.hidden = takes.length > 0;
    libraryStatus.textContent = "Generated audios will appear here.";
    updateTakeSelection();
  } catch (error) {
    if (version !== libraryVersion) return;
    libraryStatus.hidden = false;
    libraryStatus.textContent = error.message;
  }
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
  if(characterPresets[characterPicker.value]) Object.assign(settings,characterPresets[characterPicker.value]);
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
  const started = performance.now();
  const elapsed = () => clock((performance.now() - started) / 1000);
  const timer = find("render-timer");
  timer.textContent = elapsed();
  find("render-progress").hidden = false;
  const ticker = setInterval(() => { timer.textContent = elapsed(); }, 250);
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
    const filename = decodeURIComponent(response.headers.get("X-Take-Filename") || "");
    if (!filename) throw new Error("Restart the studio to enable automatic saving.");
    await showTake(filename, await response.blob());
    void loadTakes();
    renderStatus("Saved to audios in " + elapsed() + ".");
  } catch (error) {
    renderStatus(error.message, true);
  } finally {
    clearInterval(ticker);
    find("render-progress").hidden = true;
    button.disabled = false;
    button.textContent = "Generate audio";
  }
});

script.addEventListener("input", updateCount);
document.querySelectorAll('input[name="style"]').forEach((radio) => {
  radio.addEventListener("change", () => {
    const warrior = radio.value === "Warrior" && radio.checked;
    find("warrior-hint").hidden = !warrior;
    if (warrior) {
      find("intensity").value = "5";
      find("intensity-display").value = "5 / 5";
    }
  });
});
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
void loadTakes();

const characterPresets = {"Olivia":{"speaker":"Sohee","language":"English","style":"Comedy","intensity":3,"pace":"Natural","direction":"Warm playful Olivia, subtle comedic timing, natural conversational delivery. No narrator."},"Sophie":{"speaker":"Serena","language":"English","style":"Dramatic","intensity":5,"pace":"Natural","direction":"Expressive best-friend dialogue, lively dramatic reactions, natural English. No narrator."},"Victoria":{"speaker":"Vivian","language":"English","style":"Comedy","intensity":3,"pace":"Natural","direction":"Victoria: poised, warm, elegant, confident, dry wit, natural English delivery, subtle pauses, no exaggerated accent, no narrator."},"Camille":{"speaker":"Ono_Anna","language":"English","style":"Dramatic","intensity":4,"pace":"Natural","direction":"Glamorous expressive best friend, lively dramatic comic timing, natural English, no exaggerated accent. No narrator."}};
const characterPicker = find("character-preset");
const presetControls = Array.from(document.querySelectorAll('[form="speech-form"]')).filter(node=>["speaker","language","style","pace","intensity","direction"].includes(node.name));
function applyCharacterPreset() {
  const name=characterPicker.value, p=characterPresets[name];
  for(const node of presetControls) node.disabled=false;
  if(p){
    for(const node of presetControls){
      if(node.type==="radio") node.checked=node.value===p[node.name];
      else node.value=String(p[node.name]);
      // Disabled form inputs are omitted by FormData; submit restores canonical values below.
      node.disabled=true;
    }
    find("intensity-display").value=p.intensity+" / 5";
    find("warrior-hint").hidden=true;
    find("character-preset-note").textContent=name+" · "+p.speaker.replaceAll("_"," ")+" · "+p.style+" · "+p.intensity+"/5 · Fixed settings";
  }else find("character-preset-note").textContent="Custom voice — settings editable.";
  try{localStorage.setItem("dreamhome-character-preset",name);}catch{}
}
characterPicker.addEventListener("change",applyCharacterPreset);
try{const saved=localStorage.getItem("dreamhome-character-preset");if(saved && characterPresets[saved])characterPicker.value=saved;}catch{}
applyCharacterPreset();
