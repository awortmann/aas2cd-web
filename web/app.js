"use strict";

/* ---------------------------------------------------------------------------------------------
 * aas2cd web app: sends the AAS to the translation service and shows class diagram, object
 * diagram and log. No framework, no build step.
 * ------------------------------------------------------------------------------------------- */

const API = ((window.AAS2CD_CONFIG && window.AAS2CD_CONFIG.apiUrl) || "").replace(/\/+$/, "");
const LEVELS = ["DEBUG", "INFO", "WARN", "ERROR"];
const AUTO_DELAY_MS = 900;        // debounce of the live translation while typing
const COLD_START_HINT_MS = 3500;  // after this, say that the service is probably starting
const MAX_TEXTAREA_BYTES = 2_000_000; // larger files are sent as file, not shown in the editor
const MAX_RUNS_IN_LOG = 15;
const DEFAULT_COOLDOWN_S = 10;     // until the health check gives the service's own limit

/**
 * Examples in the drop-down, each with its origin. `options` overrides the default options
 * for this example; `note` explains why.
 */
const EXAMPLES = [
  {
    file: "examples/milling-machine.json",
    label: "Fräsmaschine (mit Instanzwerten)",
    source: "Selbst erstelltes Testmodell aus aas2cd (Testfall T6)",
    url: "https://github.com/awortmann/aas2cd/tree/v0.3.0/src/test/resources/t06-instanzmodell-fraesmaschine",
  },
  {
    file: "examples/nameplate-3-0-3.json",
    label: "IDTA Digital Nameplate 3.0.3 (Template)",
    source: "IDTA 02006-3-0-3, Submodel-Template aus admin-shell-io/submodel-templates (published)",
    url: "https://github.com/admin-shell-io/submodel-templates/tree/main/published/Digital%20nameplate/3/0/3",
  },
  {
    file: "examples/r-stahl-is1-cpu-279953.json",
    label: "R. STAHL IS1+ CPU-Modul 9442/32 (Instanz)",
    source: "R. STAHL Digital Twin, Seriennr. 10003506595 (JSON-Teil des AASX, neu formatiert)",
    url: "https://dt.r-stahl.com/de-DE/10003506595/3540D",
  },
  {
    file: "examples/ruhrgetriebe-messe-demo.xml",
    label: "RUHRGETRIEBE Messe-Demo (XML, Instanz)",
    source: "RUHRGETRIEBE AAS-Viewer-Demo: XML-Datei aus der AASX-Demodatei, unverändert "
      + "(fiktive Produktdaten)",
    url: "https://www.ruhrgetriebe.de/en/product-overview/aas-viewer-demo/",
  },
  {
    file: "examples/wago-221-412.json",
    label: "WAGO 221-412 Verbindungsklemme",
    source: "WAGO AAS Viewer, Verwaltungsschale https://wago.com/ids/aas/221-412 mit ihren "
      + "vier Submodellen (über die öffentliche AAS-Schnittstelle des Viewers)",
    url: "https://aas.wago.com/aasviewer?aasSearch=221-412&aas=https://c1.api.wago.com/smartservice-aas/shells/aHR0cHM6Ly93YWdvLmNvbS9pZHMvYWFzLzIyMS00MTI",
  },
];

const $ = (id) => document.getElementById(id);
const el = {
  input: $("aasInput"), counter: $("inputCounter"), translate: $("translateBtn"),
  sourcePane: $("sourcePane"), fileInput: $("fileInput"), openFile: $("openFile"),
  example: $("exampleSelect"), clear: $("clearInput"), sourceNote: $("sourceNote"),
  binary: $("binaryFile"), binaryName: $("binaryName"), binarySize: $("binarySize"),
  binaryClear: $("binaryClear"),
  cdOut: $("cdOutput"), odOut: $("odOutput"), cdBadge: $("cdBadge"), odBadge: $("odBadge"),
  cdDownload: $("cdDownload"), odDownload: $("odDownload"),
  busy: $("busy"), busyText: $("busyText"),
  log: $("log"), logLevel: $("logLevel"), logCounts: $("logCounts"), clearLog: $("clearLog"),
  logDownload: $("logDownload"),
  serverState: $("serverState"), serverStateText: $("serverStateText"),
  versionInfo: $("versionInfo"),
  opt: {
    name: $("optName"), pkg: $("optPackage"), shells: $("optShells"),
    semanticIds: $("optSemanticIds"), merge: $("optMerge"),
    documentation: $("optDocumentation"), mergeInstances: $("optMergeInstances"),
    checkInput: $("optCheckInput"), validate: $("optValidate"), graphics: $("optGraphics"),
  },
};

/** Current input: typed text, or a file kept as bytes (AASX, or too large to show). */
const state = {
  textFileName: null,   // file name of text loaded from a file or example
  binary: null,         // { name, bytes } for AASX / large files
  result: null,         // last successful answer of the service
  lastSent: null,       // fingerprint of the last translated input, to skip repeats
  controller: null,     // AbortController of the running request
  run: 0,
  cooldownMs: DEFAULT_COOLDOWN_S * 1000, // from the health check of the service
  cooldownUntil: 0,     // performance.now() until which no translation may start
  cooldownTotal: 1,     // length of the current cooldown, for the progress fill
  pending: null,        // { force } of a translation that waits for the cooldown
};

/* ---------------------------------------------------------------------------------------------
 * log
 * ------------------------------------------------------------------------------------------- */

const logEntries = []; // { run, ms, level, message, source: "server" | "client" }

/**
 * location: { diagram: "cd" | "od" | "aas", line } of the diagram line, or of the line of the
 * input ("aas"), an entry is about, or null
 */
function log(level, message, run = state.run, ms = null, location = null) {
  logEntries.push({ run, ms, level, message, location });
  trimLog();
  renderLog();
}

function trimLog() {
  const runs = [...new Set(logEntries.map((e) => e.run))];
  if (runs.length > MAX_RUNS_IN_LOG) {
    const keep = new Set(runs.slice(-MAX_RUNS_IN_LOG));
    for (let i = logEntries.length - 1; i >= 0; i--) {
      if (!keep.has(logEntries[i].run)) logEntries.splice(i, 1);
    }
  }
}

function renderLog() {
  const min = LEVELS.indexOf(el.logLevel.value);
  const visible = logEntries.filter((e) => LEVELS.indexOf(e.level) >= min);
  const frag = document.createDocumentFragment();
  let previousRun = null;
  for (const e of visible) {
    const li = document.createElement("li");
    li.className = e.level + (e.run !== previousRun ? " run" : "");
    previousRun = e.run;
    const t = document.createElement("span");
    t.className = "t";
    t.textContent = e.ms == null ? "" : `${e.ms} ms`;
    const lvl = document.createElement("span");
    lvl.className = "lvl";
    lvl.textContent = e.level;
    const msg = document.createElement("span");
    msg.className = "msg";
    msg.textContent = e.message;
    if (e.location) msg.append(" ", lineLink(e));
    li.append(t, lvl, msg);
    frag.append(li);
  }
  el.log.replaceChildren(frag);
  el.log.scrollTop = el.log.scrollHeight;

  // counts of the latest run, all levels, so hidden warnings are still noticed
  const latest = logEntries.filter((e) => e.run === state.run);
  const n = (lvl) => latest.filter((e) => e.level === lvl).length;
  const parts = [];
  if (n("ERROR")) parts.push(`<span class="n-err">${n("ERROR")} Fehler</span>`);
  if (n("WARN")) parts.push(`<span class="n-warn">${n("WARN")} Warnung${n("WARN") > 1 ? "en" : ""}</span>`);
  const hidden = latest.length - latest.filter((e) => LEVELS.indexOf(e.level) >= min).length;
  if (hidden) parts.push(`<span>${hidden} ausgeblendet</span>`);
  el.logCounts.innerHTML = parts.join(" · ");
}

// every visit starts at INFO; a stored choice of earlier versions is dropped
el.logLevel.value = "INFO";
localStorage.removeItem("aas2cd.logLevel");
el.logLevel.addEventListener("change", renderLog);
el.clearLog.addEventListener("click", () => {
  logEntries.length = 0;
  renderLog();
});

/** The entries shown at the selected level as plain text, one run after the other. */
function logAsText() {
  const min = LEVELS.indexOf(el.logLevel.value);
  const pad = (n) => String(n).padStart(2, "0");
  const now = new Date();
  const lines = [
    "aas2cd-web – Protokoll",
    `Erstellt:  ${now.toLocaleString("de-DE")}`,
    `Dienst:    ${API || window.location.origin} (aas2cd ${el.versionInfo.textContent || "?"})`,
    `Stufe:     ab ${el.logLevel.value}`,
    "",
  ];
  let previousRun = null;
  for (const e of logEntries.filter((x) => LEVELS.indexOf(x.level) >= min)) {
    if (e.run !== previousRun) {
      if (previousRun !== null) lines.push("");
      lines.push(e.run === 0 ? "--- Start ---" : `--- Lauf ${e.run} ---`);
      previousRun = e.run;
    }
    const ms = e.ms == null ? "" : `${e.ms} ms`;
    const [first, ...rest] = String(e.message).split("\n");
    const where = e.location ? `  [${placeName(e.location.diagram)}, Zeile ${e.location.line}]`
      : "";
    lines.push(`${ms.padStart(9)}  ${e.level.padEnd(5)}  ${first}${where}`);
    for (const line of rest) lines.push(`${"".padStart(18)}${line}`);
  }
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-`
    + `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return { name: `aas2cd-protokoll-${stamp}.txt`, text: lines.join("\n") + "\n" };
}

el.logDownload.addEventListener("click", () => {
  const { name, text } = logAsText();
  saveText(name, text);
});

/* ---------------------------------------------------------------------------------------------
 * input
 * ------------------------------------------------------------------------------------------- */

function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * Line numbers beside the input; rebuilt only when the number of lines changes. An empty field
 * shows none, so that only the placeholder text is there.
 */
let inputLines = 0;
function updateGutter() {
  const gutter = $("inputGutter");
  const text = el.input.value;
  let lines = text ? 1 : 0;
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) lines++;
  if (lines !== inputLines) {
    inputLines = lines;
    gutter.textContent = Array.from({ length: lines }, (_, i) => i + 1).join("\n");
  }
  gutter.scrollTop = el.input.scrollTop;
}
el.input.addEventListener("scroll", () => {
  $("inputGutter").scrollTop = el.input.scrollTop;
  scrollInputMarks();
});

/* ---------------------------------------------------------------------------------------------
 * marks in the input: lines that findings of aas2cd's input check are about
 * ------------------------------------------------------------------------------------------- */

const INPUT_LINE_PX = 20;  // line height of the input, as in style.css
const INPUT_TOP_PX = 16;   // padding above its first line, as in style.css

/** The marks shown, for the text they belong to and the run that found them. */
const inputMarks = { text: null, run: null };

/**
 * Marks the input lines the entries of a translation are about, red for errors and grey for
 * warnings, with the messages as tooltip. Only if the input still is the text that was sent.
 */
function renderInputMarks(entries, sentText, run) {
  clearInputMarks();
  if (state.binary || el.input.value !== sentText) return;
  const lines = new Map();
  for (const e of entries || []) {
    if (e.diagram !== "aas" || !e.line) continue;
    if (!lines.has(e.line)) lines.set(e.line, { error: false, messages: [] });
    const mark = lines.get(e.line);
    mark.error = mark.error || e.level === "ERROR";
    mark.messages.push(`${e.level}: ${e.message}`);
  }
  if (!lines.size) return;
  const layer = $("inputMarks");
  for (const [line, mark] of lines) {
    const div = document.createElement("div");
    div.className = `input-mark ${mark.error ? "err" : "warn"}`;
    div.dataset.line = String(line);
    div.style.top = `${INPUT_TOP_PX + (line - 1) * INPUT_LINE_PX}px`;
    const hit = document.createElement("span");
    hit.className = "input-mark-hit";
    hit.title = mark.messages.join("\n");
    hit.addEventListener("click", () => goToInputLine(line));
    div.append(hit);
    layer.append(div);
  }
  inputMarks.text = sentText;
  inputMarks.run = run;
  scrollInputMarks();
}

function clearInputMarks() {
  $("inputMarks").replaceChildren();
  inputMarks.text = null;
  inputMarks.run = null;
}

/** The marks scroll with the text field. */
function scrollInputMarks() {
  $("inputMarks").style.setProperty("--scroll", `${-el.input.scrollTop}px`);
}

/** Scrolls the input to the line, selects it and lets its mark light up briefly. */
function goToInputLine(line) {
  const text = el.input.value;
  let start = 0;
  for (let i = 1; i < line && start !== -1; i++) start = text.indexOf("\n", start) + 1 || -1;
  if (start === -1) return;
  const end = text.indexOf("\n", start);
  el.input.focus({ preventScroll: true });
  el.input.setSelectionRange(start, end === -1 ? text.length : end);
  el.input.scrollTop = Math.max(0, INPUT_TOP_PX + (line - 1) * INPUT_LINE_PX
    - el.input.clientHeight / 3);
  const mark = $("inputMarks").querySelector(`.input-mark[data-line="${line}"]`);
  if (mark) {
    mark.classList.remove("flash");
    void mark.offsetWidth; // restart the animation
    mark.classList.add("flash");
  }
}

function updateCounter() {
  if (inputMarks.text !== el.input.value) clearInputMarks();
  updateGutter();
  if (state.binary) {
    el.counter.textContent = formatBytes(state.binary.bytes.byteLength);
  } else {
    const len = el.input.value.length;
    el.counter.textContent = `${len.toLocaleString("de-DE")} Zeichen`;
  }
}

function setBinary(name, bytes) {
  showSource(null);
  state.binary = { name, bytes };
  state.textFileName = null;
  el.binaryName.textContent = name;
  el.binarySize.textContent = formatBytes(bytes.byteLength);
  el.binary.hidden = false;
  el.input.value = "";
  updateCounter();
}

/** Shows where the loaded example comes from; without an example, hides the note. */
function showSource(example) {
  el.sourceNote.replaceChildren();
  el.sourceNote.hidden = !example;
  if (!example) return;
  const link = document.createElement("a");
  link.href = example.url;
  link.target = "_blank";
  link.rel = "noopener";
  link.textContent = example.source;
  el.sourceNote.append("Quelle: ", link);
  if (example.note) {
    const note = document.createElement("span");
    note.className = "source-hint";
    note.textContent = example.note;
    el.sourceNote.append(note);
  }
}

function setText(text, fileName) {
  showSource(null);
  state.binary = null;
  state.textFileName = fileName;
  el.binary.hidden = true;
  el.input.value = text;
  updateCounter();
}

function clearInput() {
  setText("", null);
  state.lastSent = null;
  if (state.controller) state.controller.abort();
  showEmpty();
  el.input.focus();
}

async function loadFile(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const isZip = bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b; // "PK"
  state.run++;
  if (isZip || /\.aasx$/i.test(file.name) || bytes.length > MAX_TEXTAREA_BYTES) {
    setBinary(file.name, bytes);
    log("INFO", `Datei ${file.name} geladen (${formatBytes(bytes.length)}, wird als Datei gesendet).`);
  } else {
    setText(new TextDecoder("utf-8").decode(bytes), file.name);
    log("INFO", `Datei ${file.name} geladen (${formatBytes(bytes.length)}).`);
  }
  translate();
}

el.openFile.addEventListener("click", () => el.fileInput.click());
el.fileInput.addEventListener("change", () => {
  if (el.fileInput.files[0]) loadFile(el.fileInput.files[0]);
  el.fileInput.value = "";
});
el.clear.addEventListener("click", clearInput);
el.binaryClear.addEventListener("click", clearInput);

// default state of the option checkboxes, restored before an example sets its own
const DEFAULT_OPTIONS = Object.fromEntries(Object.entries(el.opt)
  .filter(([, input]) => input.type === "checkbox").map(([key, input]) => [key, input.checked]));

for (const example of EXAMPLES) {
  el.example.add(new Option(example.label, example.file));
}

el.example.addEventListener("change", async () => {
  const example = EXAMPLES.find((e) => e.file === el.example.value);
  el.example.value = "";
  if (!example) return;
  state.run++;
  try {
    const response = await fetch(example.file);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const fileName = example.file.split("/").pop();
    setText(await response.text(), fileName);
    showSource(example);
    for (const [key, value] of Object.entries({ ...DEFAULT_OPTIONS, ...example.options })) {
      el.opt[key].checked = value;
    }
    log("INFO", `Beispiel ${fileName} geladen. Quelle: ${example.url}`);
    if (example.note) log("INFO", example.note);
    translate();
  } catch (e) {
    log("ERROR", `Beispiel ${example.file} konnte nicht geladen werden: ${e.message}`);
  }
});

// drag and drop onto the source pane
let dragDepth = 0;
el.sourcePane.addEventListener("dragenter", (e) => {
  e.preventDefault();
  dragDepth++;
  el.sourcePane.classList.add("dragging");
});
el.sourcePane.addEventListener("dragover", (e) => e.preventDefault());
el.sourcePane.addEventListener("dragleave", () => {
  if (--dragDepth <= 0) {
    dragDepth = 0;
    el.sourcePane.classList.remove("dragging");
  }
});
el.sourcePane.addEventListener("drop", (e) => {
  e.preventDefault();
  dragDepth = 0;
  el.sourcePane.classList.remove("dragging");
  const file = e.dataTransfer.files && e.dataTransfer.files[0];
  if (file) loadFile(file);
});

// live translation while typing, like a translator
let debounce = null;
el.input.addEventListener("input", () => {
  updateCounter();
  clearTimeout(debounce);
  if (!el.input.value.trim()) {
    state.textFileName = null;
    state.pending = null;
    showSource(null);
    showEmpty();
    return;
  }
  markStale();
  debounce = setTimeout(translate, AUTO_DELAY_MS);
});

// pasting over the whole text starts a new input: forget the name of a loaded file
el.input.addEventListener("paste", () => {
  if (el.input.selectionStart === 0 && el.input.selectionEnd === el.input.value.length) {
    state.textFileName = null;
    showSource(null);
  }
});

// Tab inserts two spaces instead of leaving the editor
el.input.addEventListener("keydown", (e) => {
  if (e.key === "Tab" && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
    e.preventDefault();
    el.input.setRangeText("  ", el.input.selectionStart, el.input.selectionEnd, "end");
    el.input.dispatchEvent(new Event("input"));
  }
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    translate(true);
  }
});
el.translate.addEventListener("click", () => translate(true));

for (const input of Object.values(el.opt)) {
  input.addEventListener(input.type === "checkbox" ? "change" : "input", () => {
    clearTimeout(debounce);
    debounce = setTimeout(translate, input.type === "checkbox" ? 0 : AUTO_DELAY_MS);
  });
}

/* ---------------------------------------------------------------------------------------------
 * translation
 * ------------------------------------------------------------------------------------------- */

function currentInput() {
  if (state.binary) {
    return { fileName: state.binary.name, body: state.binary.bytes, fingerprint: state.binary };
  }
  const text = el.input.value;
  if (!text.trim()) return null;
  const fileName = state.textFileName
    || (text.trimStart().startsWith("<") ? "eingabe.xml" : "eingabe.json");
  return { fileName, body: text, fingerprint: text };
}

function queryString(fileName) {
  const o = el.opt;
  const params = new URLSearchParams({
    fileName,
    shells: o.shells.checked, semanticIds: o.semanticIds.checked, merge: o.merge.checked,
    documentation: o.documentation.checked, mergeInstances: o.mergeInstances.checked,
    checkInput: o.checkInput.checked, validate: o.validate.checked, graphics: o.graphics.value,
  });
  if (o.name.value.trim()) params.set("name", o.name.value.trim());
  if (o.pkg.value.trim()) params.set("package", o.pkg.value.trim());
  return params.toString();
}

// XML names the metamodel version in its namespace; JSON has no such marker.
function noteMetamodel(body, run) {
  if (typeof body !== "string") return;
  const head = body.slice(0, 4000);
  if (/admin-shell\.io\/aas\/3\/1/.test(head)) {
    log("INFO", "XML für Metamodell V3.1 erkannt.", run);
  } else if (/admin-shell\.io\/aas\/(2|1)\/0/.test(head)) {
    log("WARN", "XML für Metamodell V2 oder älter erkannt. Unterstützt werden V3.0 und V3.1.",
      run);
  }
}

async function translate(force = false) {
  clearTimeout(debounce);
  const input = currentInput();
  if (!input) {
    state.pending = null;
    showEmpty();
    return;
  }
  const query = queryString(input.fileName);
  const fingerprint = [input.fingerprint, query];
  if (!force && state.lastSent && state.lastSent[0] === fingerprint[0]
      && state.lastSent[1] === fingerprint[1]) {
    return;
  }
  if (performance.now() < state.cooldownUntil) {
    // too early: translate as soon as the cooldown is over (the button shows the countdown)
    if (!state.pending) {
      log("DEBUG", `Übersetzung folgt in ${cooldownSeconds()} s `
        + `(höchstens eine Übersetzung pro ${state.cooldownMs / 1000} s).`, state.run);
    }
    state.pending = { force: force || Boolean(state.pending && state.pending.force) };
    markStale();
    updateCooldown();
    return;
  }
  state.pending = null;
  state.lastSent = fingerprint;

  if (state.controller) state.controller.abort();
  const controller = new AbortController();
  state.controller = controller;
  const run = ++state.run;
  const started = performance.now();

  el.busyText.textContent = "Übersetze …";
  el.busy.hidden = false;
  const coldStart = setTimeout(() => {
    el.busyText.innerHTML = "Der Übersetzungsdienst startet gerade (Kaltstart).<br>"
      + "Das dauert beim ersten Aufruf einige Sekunden.";
    setServerState("waking", "Dienst startet …");
  }, COLD_START_HINT_MS);

  const sentText = state.binary ? null : el.input.value;
  log("DEBUG", `Sende ${input.fileName} an ${API || window.location.origin}/api/translate`, run);
  noteMetamodel(input.body, run);
  startCooldown(state.cooldownMs);
  try {
    const response = await fetch(`${API}/api/translate?${query}`, {
      method: "POST",
      body: input.body,
      headers: { "Content-Type": "application/octet-stream" },
      signal: controller.signal,
    });
    const elapsed = Math.round(performance.now() - started);
    let data;
    try {
      data = await response.json();
    } catch {
      throw new Error(`Antwort des Dienstes ist kein JSON (HTTP ${response.status})`);
    }
    if (run !== state.run) return; // a newer request is under way
    if (response.status === 429) {
      // the service counts differently (e.g. another tab): wait as long as it says, then retry
      state.lastSent = null;
      log("WARN", data.error || "Zu viele Übersetzungen, bitte kurz warten.", run, elapsed);
      startCooldown(Number(data.retryAfterMs) || state.cooldownMs);
      state.pending = { force: true };
      updateCooldown();
      return;
    }
    for (const e of data.log || []) {
      log(e.level, e.message, run, e.ms, e.diagram && e.line ? { diagram: e.diagram, line: e.line }
        : null);
    }
    log("DEBUG", `Antwort nach ${elapsed} ms (HTTP ${response.status}).`, run, elapsed);
    setServerState("up", "Dienst bereit");
    renderInputMarks(data.log, sentText, run);
    if (data.ok) {
      showResult(data);
    } else {
      const firstError = (data.log || []).find((e) => e.level === "ERROR");
      showFailure(data.error || (firstError && firstError.message)
        || "Die Übersetzung ist fehlgeschlagen, siehe Protokoll.");
    }
    renderLog(); // line links of the input need its marks
  } catch (e) {
    if (e.name === "AbortError") return;
    if (run !== state.run) return;
    state.lastSent = null;
    const message = e instanceof TypeError
      ? `Der Übersetzungsdienst ist nicht erreichbar (${API || window.location.origin}).`
      : e.message;
    log("ERROR", message, run);
    setServerState("down", "Dienst nicht erreichbar");
    showFailure(message);
  } finally {
    clearTimeout(coldStart);
    if (run === state.run) el.busy.hidden = true;
  }
}

/* ---------------------------------------------------------------------------------------------
 * cooldown: at most one translation per state.cooldownMs, shown as countdown on the button
 * ------------------------------------------------------------------------------------------- */

let cooldownTimer = null;

function cooldownSeconds() {
  return Math.max(1, Math.ceil((state.cooldownUntil - performance.now()) / 1000));
}

function startCooldown(ms) {
  if (!(ms > 0)) return;
  state.cooldownUntil = performance.now() + ms;
  state.cooldownTotal = ms;
  updateCooldown();
}

function updateCooldown() {
  clearTimeout(cooldownTimer);
  const remaining = state.cooldownUntil - performance.now();
  const button = el.translate;
  if (remaining <= 0) {
    button.classList.remove("cooling");
    button.style.removeProperty("--progress");
    button.textContent = "Übersetzen";
    button.title = "Übersetzen (Strg/⌘ + Enter)";
    if (state.pending) {
      const { force } = state.pending;
      state.pending = null;
      translate(force);
    }
    return;
  }
  const seconds = cooldownSeconds();
  button.classList.add("cooling");
  button.style.setProperty("--progress", `${(1 - remaining / state.cooldownTotal) * 100}%`);
  button.textContent = state.pending ? `Übersetzt in ${seconds} s` : `Bereit in ${seconds} s`;
  button.title = state.pending
    ? "Die Änderung wird übersetzt, sobald der Countdown abgelaufen ist."
    : `Höchstens eine Übersetzung pro ${state.cooldownMs / 1000} s. `
      + "Ein Klick jetzt übersetzt nach Ablauf des Countdowns.";
  cooldownTimer = setTimeout(updateCooldown, Math.min(100, remaining));
}

/* ---------------------------------------------------------------------------------------------
 * output
 * ------------------------------------------------------------------------------------------- */

const KEYWORDS = new Set([
  "classdiagram", "objectdiagram", "class", "interface", "enum", "abstract", "association",
  "composition", "package", "import", "extends", "implements", "public", "private", "protected",
  "static", "final", "derived", "readonly", "ordered", "void",
]);

/** Minimal highlighter for CD4Code and OD4Development: comments, strings, stereotypes. */
function highlight(code) {
  const frag = document.createDocumentFragment();
  const pattern = /(\/\*[\s\S]*?\*\/|\/\/[^\n]*)|("(?:[^"\\\n]|\\.)*")|(<<|>>)|\b(\d+(?:\.\d+)?)\b|\b([A-Za-z_]\w*)\b/g;
  let last = 0;
  let match;
  const push = (text, cls) => {
    if (!text) return;
    if (!cls) {
      frag.append(document.createTextNode(text));
      return;
    }
    const span = document.createElement("span");
    span.className = cls;
    span.textContent = text;
    frag.append(span);
  };
  while ((match = pattern.exec(code))) {
    push(code.slice(last, match.index));
    if (match[1]) push(match[1], "tok-cm");
    else if (match[2]) push(match[2], "tok-str");
    else if (match[3]) push(match[3], "tok-st");
    else if (match[4]) push(match[4], "tok-num");
    else push(match[5], KEYWORDS.has(match[5]) ? "tok-kw" : null);
    last = pattern.lastIndex;
  }
  push(code.slice(last));
  return frag;
}

function placeholder(pre, text) {
  const span = document.createElement("span");
  span.className = "placeholder";
  span.textContent = text;
  pre.replaceChildren(span);
}

function setBadge(badge, valid, what) {
  if (valid === null || valid === undefined) {
    badge.className = "badge neutral";
    badge.textContent = "nicht validiert";
    badge.title = `Nicht mit MontiCore geprüft (Option „mit MontiCore validieren“).`;
  } else {
    badge.className = valid ? "badge ok" : "badge err";
    badge.textContent = valid ? "✓ gültig" : "✗ ungültig";
    badge.title = valid ? `Gültiges ${what}, geprüft mit MontiCore.`
      : `Kein gültiges ${what}, siehe Protokoll.`;
  }
  badge.hidden = false;
}

function setOutputButtons(kind, enabled) {
  document.querySelector(`[data-copy="${kind}"]`).disabled = !enabled;
  (kind === "cd" ? el.cdDownload : el.odDownload).disabled = !enabled;
}

function showResult(data) {
  state.result = data;
  el.cdOut.classList.remove("stale");
  el.odOut.classList.remove("stale");
  renderCode(el.cdOut, data.cd, marksOf(data.log, "cd"));
  setBadge(el.cdBadge, data.cdValid, "CD4Code");
  setOutputButtons("cd", true);
  showGraphic("cd", data.cdSvg);
  if (data.od) {
    renderCode(el.odOut, data.od, marksOf(data.log, "od"));
    setBadge(el.odBadge, data.odValid, "OD4Development");
    setOutputButtons("od", true);
    showGraphic("od", data.odSvg);
  } else {
    const none = "Die AAS enthält keine Instanzwerte, daher gibt es kein Objektdiagramm.";
    placeholder(el.odOut, none);
    clearGraphic("od", none);
    el.odBadge.hidden = true;
    setOutputButtons("od", false);
  }
  renderLog();
}

function showFailure(message) {
  state.result = null;
  placeholder(el.cdOut, message);
  placeholder(el.odOut, "");
  clearGraphic("cd", message);
  clearGraphic("od", "");
  el.cdBadge.hidden = true;
  el.odBadge.hidden = true;
  setOutputButtons("cd", false);
  setOutputButtons("od", false);
}

function showEmpty() {
  state.result = null;
  state.lastSent = null;
  placeholder(el.cdOut, "Die Übersetzung erscheint hier.");
  placeholder(el.odOut, "Enthält die AAS Instanzwerte, erscheint hier das Objektdiagramm.");
  clearGraphic("cd", "Die Übersetzung erscheint hier.");
  clearGraphic("od", "Enthält die AAS Instanzwerte, erscheint hier das Objektdiagramm.");
  el.cdBadge.hidden = true;
  el.odBadge.hidden = true;
  el.busy.hidden = true;
  setOutputButtons("cd", false);
  setOutputButtons("od", false);
}

function markStale() {
  if (state.result) {
    for (const node of [el.cdOut, el.odOut, graphicParts("cd").view, graphicParts("od").view]) {
      node.classList.add("stale");
    }
  }
}

/* ---------------------------------------------------------------------------------------------
 * diagram text with line numbers; lines that log entries are about are marked red
 * ------------------------------------------------------------------------------------------- */

const CODE_LINE_PX = 19;   // line height of the diagram text, as in style.css
const CODE_TOP_PX = 14;    // padding above the first line, as in style.css

/** Line number → messages, for the entries of the latest translation about this diagram. */
function marksOf(entries, diagram) {
  const marks = new Map();
  for (const e of entries || []) {
    if (e.diagram !== diagram || !e.line) continue;
    if (!marks.has(e.line)) marks.set(e.line, []);
    marks.get(e.line).push(`${e.level}: ${e.message}`);
  }
  return marks;
}

function renderCode(container, text, marks) {
  const lines = text.endsWith("\n") ? text.slice(0, -1).split("\n") : text.split("\n");
  const wrap = document.createElement("div");
  wrap.className = "code-wrap";
  const gutter = document.createElement("div");
  gutter.className = "gutter";
  gutter.setAttribute("aria-hidden", "true");
  for (let i = 1; i <= lines.length; i++) {
    const no = document.createElement("span");
    no.textContent = String(i);
    if (marks.has(i)) {
      no.className = "marked";
      no.title = marks.get(i).join("\n");
      const mark = document.createElement("div");
      mark.className = "mark";
      mark.dataset.line = String(i);
      mark.style.top = `${CODE_TOP_PX + (i - 1) * CODE_LINE_PX}px`;
      mark.title = no.title;
      wrap.append(mark);
    }
    gutter.append(no);
  }
  const code = document.createElement("pre");
  code.className = "code";
  code.append(highlight(text));
  wrap.append(gutter, code);
  container.replaceChildren(wrap);
}

/** Shows the diagram text and scrolls to the line, which lights up briefly. */
function goToLine(diagram, line) {
  setView(diagram, "text");
  const container = diagram === "cd" ? el.cdOut : el.odOut;
  container.scrollTop = Math.max(0, CODE_TOP_PX + (line - 1) * CODE_LINE_PX
    - container.clientHeight / 3);
  const targets = [container.querySelector(`.gutter span:nth-child(${line})`),
    container.querySelector(`.mark[data-line="${line}"]`)].filter(Boolean);
  for (const t of targets) {
    t.classList.remove("flash");
    void t.offsetWidth; // restart the animation
    t.classList.add("flash");
  }
}

/** "CD", "OD" or "Eingabe": the name of the text a location is in. */
function placeName(diagram) {
  return diagram === "aas" ? "Eingabe" : diagram.toUpperCase();
}

/**
 * "→ OD, Zeile 31" or "→ Eingabe, Zeile 12": a link for entries of the shown result (of the
 * marked input), plain text for older runs.
 */
function lineLink(e) {
  const label = `→ ${placeName(e.location.diagram)}, Zeile ${e.location.line}`;
  const current = e.location.diagram === "aas"
    ? e.run === inputMarks.run
    : e.run === state.run && state.result;
  if (!current) {
    const span = document.createElement("span");
    span.className = "line-ref";
    span.textContent = label;
    return span;
  }
  const button = document.createElement("button");
  button.type = "button";
  button.className = "line-link";
  button.textContent = label;
  button.title = e.location.diagram === "aas" ? "In der Eingabe zeigen"
    : "In der Textansicht zeigen";
  button.addEventListener("click", () => (e.location.diagram === "aas"
    ? goToInputLine(e.location.line) : goToLine(e.location.diagram, e.location.line)));
  return button;
}

/* ---------------------------------------------------------------------------------------------
 * graphics: the SVG of the service, shown as an image (an <img> runs no scripts of the SVG)
 * ------------------------------------------------------------------------------------------- */

const ZOOM_STEP = 1.25;
/**
 * A picture wider or higher than this many pixels is held back with a note: PlantUML lays out
 * large diagrams, above all object diagrams with many unlinked objects, as long strips that are
 * blank when fitted and need endless scrolling when zoomed in. The text is complete anyway.
 */
const MAX_GRAPHIC_PX = 20_000;
const graphics = {
  cd: { url: null, zoom: null, forced: false }, // zoom null: fit to the width of the box
  od: { url: null, zoom: null, forced: false },
};

function graphicParts(kind) {
  const view = $(`${kind}GraphicView`);
  return {
    view,
    img: view.querySelector("img"),
    placeholder: view.querySelector(".placeholder"),
    held: view.querySelector(".graphic-held"),
    heldText: view.querySelector(".held-text"),
    level: $(`${kind}ZoomLevel`),
    svgButton: document.querySelector(`[data-svg="${kind}"]`),
    openButton: document.querySelector(`[data-open="${kind}"]`),
  };
}

function clearGraphic(kind, message) {
  const g = graphics[kind];
  const parts = graphicParts(kind);
  if (g.url) URL.revokeObjectURL(g.url);
  g.url = null;
  g.forced = false;
  parts.view.classList.remove("stale");
  parts.held.hidden = true;
  parts.img.hidden = true;
  parts.img.removeAttribute("src");
  parts.placeholder.textContent = message;
  parts.placeholder.hidden = !message;
  parts.level.textContent = "–";
  parts.svgButton.disabled = true;
  parts.openButton.disabled = true;
}

function showGraphic(kind, svg) {
  if (!svg) {
    clearGraphic(kind, el.opt.graphics.value === "none"
      ? "Die Grafik ist ausgeschaltet (Optionen → Grafik)."
      : "Keine Grafik, siehe Protokoll.");
    return;
  }
  clearGraphic(kind, "");
  const g = graphics[kind];
  const parts = graphicParts(kind);
  g.url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  parts.img.onload = () => {
    const { naturalWidth: w, naturalHeight: h } = parts.img;
    if (w > MAX_GRAPHIC_PX || h > MAX_GRAPHIC_PX) {
      holdGraphic(kind, w, h);
    } else {
      parts.img.hidden = false;
      applyZoom(kind);
    }
  };
  parts.img.src = g.url;
  parts.svgButton.disabled = false;
  parts.openButton.disabled = false;
}

/** Shows a note instead of a picture too large to read, with a way to show it anyway. */
function holdGraphic(kind, width, height) {
  const parts = graphicParts(kind);
  const what = kind === "cd" ? "Klassendiagramm" : "Objektdiagramm";
  const size = `${width.toLocaleString("de-DE")} × ${height.toLocaleString("de-DE")} px`;
  parts.heldText.textContent = `Die Grafik des ${what}s ist ${size} groß und eingepasst nicht `
    + "lesbar, deshalb wird sie nicht angezeigt. Es fehlt nichts: Grafik und Text sind "
    + "vollständig. Die Grafik gibt es als ⤓ .svg und im neuen Tab.";
  parts.held.hidden = false;
  parts.img.hidden = true;
  parts.level.textContent = "–";
  log("WARN", `Grafik des ${what}s zurückgehalten: ${size}, mehr als `
    + `${MAX_GRAPHIC_PX.toLocaleString("de-DE")} px.`);
}

/** Sizes the image to the zoom factor, or to the width of the box when fitting. */
function applyZoom(kind) {
  const g = graphics[kind];
  const { view, img, level } = graphicParts(kind);
  if (!g.url || !img.naturalWidth || img.hidden) return;
  const fit = Math.min(1, (view.clientWidth - 32) / img.naturalWidth);
  const zoom = g.zoom ?? fit;
  img.style.width = `${Math.round(img.naturalWidth * zoom)}px`;
  level.textContent = zoom < 0.01 ? "< 1 %" : `${Math.round(zoom * 100)} %`;
}

function zoom(kind, how) {
  const g = graphics[kind];
  const { view, img } = graphicParts(kind);
  if (!g.url || !img.naturalWidth || img.hidden) return;
  const current = g.zoom ?? Math.min(1, (view.clientWidth - 32) / img.naturalWidth);
  if (how === "fit") g.zoom = null;
  else g.zoom = Math.min(4, Math.max(0.1, how === "in" ? current * ZOOM_STEP : current / ZOOM_STEP));
  applyZoom(kind);
}

function setView(kind, view) {
  const graphic = view === "graphic";
  (kind === "cd" ? el.cdOut : el.odOut).hidden = graphic;
  $(`${kind}Graphic`).hidden = !graphic;
  for (const button of document.querySelectorAll(`[data-view^="${kind}:"]`)) {
    button.setAttribute("aria-pressed", String(button.dataset.view === `${kind}:${view}`));
  }
  if (graphic) applyZoom(kind);
}

function syncDetailSwitch() {
  for (const button of document.querySelectorAll("[data-detail]")) {
    button.setAttribute("aria-pressed", String(button.dataset.detail === el.opt.graphics.value));
  }
}

/** Opens the graphic in a new tab, as an image inside a small page of its own. */
function openGraphic(kind) {
  const g = graphics[kind];
  if (!g.url || !state.result) return;
  const title = `${state.result.diagramName || "Model"} (${kind === "cd" ? "Klassendiagramm"
    : "Objektdiagramm"})`;
  const page = document.implementation.createHTMLDocument(title);
  page.body.style.margin = "16px";
  const img = page.createElement("img");
  img.src = g.url;
  img.alt = title;
  page.body.append(img);
  const url = URL.createObjectURL(new Blob(["<!DOCTYPE html>" + page.documentElement.outerHTML],
    { type: "text/html;charset=utf-8" }));
  window.open(url, "_blank", "noopener");
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

for (const button of document.querySelectorAll("[data-view]")) {
  button.addEventListener("click", () => {
    const [kind, view] = button.dataset.view.split(":");
    setView(kind, view);
  });
}
for (const button of document.querySelectorAll("[data-zoom]")) {
  button.addEventListener("click", () => {
    const [kind, how] = button.dataset.zoom.split(":");
    zoom(kind, how);
  });
}
for (const button of document.querySelectorAll("[data-detail]")) {
  button.addEventListener("click", () => {
    if (el.opt.graphics.value === button.dataset.detail) return;
    el.opt.graphics.value = button.dataset.detail;
    syncDetailSwitch();
    translate();
  });
}
for (const button of document.querySelectorAll("[data-force]")) {
  button.addEventListener("click", () => {
    const kind = button.dataset.force;
    const parts = graphicParts(kind);
    graphics[kind].forced = true;
    parts.held.hidden = true;
    parts.img.hidden = false;
    applyZoom(kind);
  });
}
for (const button of document.querySelectorAll("[data-open]")) {
  button.addEventListener("click", () => openGraphic(button.dataset.open));
}
for (const button of document.querySelectorAll("[data-svg]")) {
  button.addEventListener("click", () => {
    const kind = button.dataset.svg;
    const svg = state.result && state.result[`${kind}Svg`];
    if (!svg) return;
    const name = `${state.result.diagramName || "Model"}${kind === "od" ? "Instances" : ""}.svg`;
    saveText(name, svg, "image/svg+xml");
    log("DEBUG", `${name} heruntergeladen.`);
  });
}
el.opt.graphics.addEventListener("change", syncDetailSwitch);
window.addEventListener("resize", () => {
  for (const kind of ["cd", "od"]) if (graphics[kind].zoom === null) applyZoom(kind);
});

/** Lets the browser save the text as a file. */
function saveText(name, text, type = "text/plain") {
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function download(kind) {
  if (!state.result) return;
  const text = kind === "cd" ? state.result.cd : state.result.od;
  const name = `${state.result.diagramName || "Model"}.${kind}`;
  saveText(name, text);
  log("DEBUG", `${name} heruntergeladen.`);
}

el.cdDownload.addEventListener("click", () => download("cd"));
el.odDownload.addEventListener("click", () => download("od"));

for (const button of document.querySelectorAll("[data-copy]")) {
  button.addEventListener("click", async () => {
    if (!state.result) return;
    const kind = button.dataset.copy;
    try {
      await navigator.clipboard.writeText(kind === "cd" ? state.result.cd : state.result.od);
      const old = button.textContent;
      button.textContent = "✓";
      setTimeout(() => (button.textContent = old), 1200);
    } catch (e) {
      log("WARN", `Kopieren nicht möglich: ${e.message}`);
    }
  });
}

/* ---------------------------------------------------------------------------------------------
 * service state: the health check also wakes a sleeping Cloud Run instance early
 * ------------------------------------------------------------------------------------------- */

function setServerState(kind, text) {
  el.serverState.className = `server-state ${kind}`;
  el.serverStateText.textContent = text;
}

async function checkHealth() {
  const started = performance.now();
  const slow = setTimeout(() => setServerState("waking", "Dienst startet …"), 1500);
  try {
    const response = await fetch(`${API}/api/health`, { cache: "no-store" });
    const data = await response.json();
    setServerState("up", "Dienst bereit");
    el.versionInfo.textContent = data.aas2cd ? `${data.aas2cd}` : "";
    if (Number.isFinite(data.rateLimitSeconds)) state.cooldownMs = data.rateLimitSeconds * 1000;
    log("DEBUG", `Dienst erreichbar (aas2cd ${data.aas2cd}), Antwort nach `
      + `${Math.round(performance.now() - started)} ms.`, 0);
  } catch (e) {
    setServerState("down", "Dienst nicht erreichbar");
    log("WARN", `Der Übersetzungsdienst ist nicht erreichbar (${API || window.location.origin}).`, 0);
  } finally {
    clearTimeout(slow);
  }
}

updateCounter();
showEmpty();
renderLog();
checkHealth();

// close the metamodel popover on a click outside it or on Escape
document.addEventListener("click", (event) => {
  const support = document.getElementById("support");
  if (support.open && !support.contains(event.target)) support.open = false;
});
document.addEventListener("keydown", (event) => {
  const support = document.getElementById("support");
  if (event.key === "Escape" && support.open) {
    support.open = false;
    support.querySelector("summary").focus();
  }
});
