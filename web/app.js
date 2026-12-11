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
    url: "https://github.com/awortmann/aas2cd/tree/main/src/test/resources/t06-instanzmodell-fraesmaschine",
  },
  {
    file: "examples/nameplate-3-0-3.json",
    label: "IDTA Digital Nameplate 3.0.3 (Template)",
    source: "IDTA 02006-3-0-3, Submodel-Template aus admin-shell-io/submodel-templates (published)",
    url: "https://github.com/admin-shell-io/submodel-templates/tree/main/published",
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
    url: "https://aas.wago.com/aasviewer",
    options: { shells: false },
    note: "Ohne Klassen für Verwaltungsschalen geladen: aas2cd 0.1.0 macht aus der mit einer "
      + "Ziffer beginnenden idShort „221-412“ noch keinen gültigen Klassennamen.",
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
    validate: $("optValidate"),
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

function log(level, message, run = state.run, ms = null) {
  logEntries.push({ run, ms, level, message });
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
    lines.push(`${ms.padStart(9)}  ${e.level.padEnd(5)}  ${first}`);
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

function updateCounter() {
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
    validate: o.validate.checked,
  });
  if (o.name.value.trim()) params.set("name", o.name.value.trim());
  if (o.pkg.value.trim()) params.set("package", o.pkg.value.trim());
  return params.toString();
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

  log("DEBUG", `Sende ${input.fileName} an ${API || window.location.origin}/api/translate`, run);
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
    for (const e of data.log || []) log(e.level, e.message, run, e.ms);
    log("DEBUG", `Antwort nach ${elapsed} ms (HTTP ${response.status}).`, run, elapsed);
    setServerState("up", "Dienst bereit");
    if (data.ok) {
      showResult(data);
    } else {
      const firstError = (data.log || []).find((e) => e.level === "ERROR");
      showFailure(data.error || (firstError && firstError.message)
        || "Die Übersetzung ist fehlgeschlagen, siehe Protokoll.");
    }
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
  el.cdOut.replaceChildren(highlight(data.cd));
  setBadge(el.cdBadge, data.cdValid, "CD4Code");
  setOutputButtons("cd", true);
  if (data.od) {
    el.odOut.replaceChildren(highlight(data.od));
    setBadge(el.odBadge, data.odValid, "OD4Development");
    setOutputButtons("od", true);
  } else {
    placeholder(el.odOut, "Die AAS enthält keine Instanzwerte, daher gibt es kein Objektdiagramm.");
    el.odBadge.hidden = true;
    setOutputButtons("od", false);
  }
}

function showFailure(message) {
  state.result = null;
  placeholder(el.cdOut, message);
  placeholder(el.odOut, "");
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
  el.cdBadge.hidden = true;
  el.odBadge.hidden = true;
  el.busy.hidden = true;
  setOutputButtons("cd", false);
  setOutputButtons("od", false);
}

function markStale() {
  if (state.result) {
    el.cdOut.classList.add("stale");
    el.odOut.classList.add("stale");
  }
}

/** Lets the browser save the text as a file. */
function saveText(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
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
