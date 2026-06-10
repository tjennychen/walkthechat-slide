"use strict";

// Runtime probes for walkthechat-slide.
//
// Three things the pipeline needs at run time:
//   (a) a Python that can `import fitz` (PyMuPDF) AND `import pptx` (python-pptx)
//   (b) a Chrome / Chromium / Edge binary for headless rendering + capture
//   (c) a Node >= 18 (we are already running under Node, so this is informational)
//
// Every probe is dependency-free (Node core only) and respects the same env-var
// contract every runtime script honors:
//   WTC_SLIDE_PYTHON, WTC_SLIDE_CHROME, CHROME
//
// Nothing here throws on a missing dependency. The caller decides whether a
// missing piece is fatal (install warns, doctor reports red). This keeps install
// usable on a machine that is still being set up.

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

// ---------------------------------------------------------------------------
// (a) Python with fitz + pptx
// ---------------------------------------------------------------------------

// Probe order: explicit env first, then common names, then the macOS system
// python that on this Mac is the one carrying fitz + pptx. First candidate whose
// `-c "import fitz,pptx"` exits 0 wins.
function pythonCandidates() {
  const candidates = [];
  const push = (cmd) => {
    if (cmd && !candidates.includes(cmd)) candidates.push(cmd);
  };
  push(process.env.WTC_SLIDE_PYTHON);
  push("python3");
  push("python");
  push("/usr/bin/python3");
  return candidates;
}

function pythonImportsOk(pythonCmd) {
  if (!pythonCmd) return false;
  // `python3` may be a bare name (resolved via PATH) or an absolute path.
  // spawnSync with shell:false handles both as long as the name is resolvable;
  // for a bare name we let the OS resolve it. We use a tiny import probe so a
  // python that lacks the modules fails fast and quietly.
  const result = spawnSync(pythonCmd, ["-c", "import fitz, pptx"], {
    encoding: "utf8",
    stdio: ["ignore", "ignore", "ignore"],
  });
  return result.status === 0;
}

// Returns the first python command string that imports fitz+pptx, or null.
function detectPython() {
  for (const candidate of pythonCandidates()) {
    if (pythonImportsOk(candidate)) return candidate;
  }
  return null;
}

// ---------------------------------------------------------------------------
// (b) Chrome / Chromium / Edge
// ---------------------------------------------------------------------------

function chromeCandidates() {
  const candidates = [];
  const push = (p) => {
    if (p && !candidates.includes(p)) candidates.push(p);
  };

  // Explicit overrides win.
  push(process.env.WTC_SLIDE_CHROME);
  push(process.env.CHROME);

  const platform = process.platform;
  if (platform === "darwin") {
    push("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
    push("/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary");
    push("/Applications/Chromium.app/Contents/MacOS/Chromium");
    push("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge");
  } else if (platform === "win32") {
    const programFiles = process.env["ProgramFiles"] || "C:\\Program Files";
    const programFilesX86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    const localAppData = process.env["LocalAppData"] || path.join(os.homedir(), "AppData", "Local");
    push(path.join(programFiles, "Google", "Chrome", "Application", "chrome.exe"));
    push(path.join(programFilesX86, "Google", "Chrome", "Application", "chrome.exe"));
    push(path.join(localAppData, "Google", "Chrome", "Application", "chrome.exe"));
    push(path.join(programFiles, "Microsoft", "Edge", "Application", "msedge.exe"));
    push(path.join(programFilesX86, "Microsoft", "Edge", "Application", "msedge.exe"));
  } else {
    // linux + others
    push("/usr/bin/google-chrome");
    push("/usr/bin/google-chrome-stable");
    push("/usr/bin/chromium");
    push("/usr/bin/chromium-browser");
    push("/snap/bin/chromium");
    push("/usr/bin/microsoft-edge");
  }
  return candidates;
}

function isExecutableFile(filePath) {
  try {
    const stat = fs.statSync(filePath);
    return stat.isFile();
  } catch {
    return false;
  }
}

// On PATH lookup for bare names (linux/win where chrome may be on PATH only).
function commandOnPath(command) {
  const probe = process.platform === "win32"
    ? spawnSync("where", [command], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
    : spawnSync("sh", ["-c", `command -v ${command}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  if (probe.status !== 0) return null;
  const out = (probe.stdout || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0];
  return out || null;
}

// Returns first existing Chrome/Chromium/Edge path, or null.
function detectChrome() {
  for (const candidate of chromeCandidates()) {
    if (isExecutableFile(candidate)) return candidate;
  }
  // Last resort: bare names that may be on PATH (mostly linux).
  for (const name of ["google-chrome", "chromium", "chromium-browser", "microsoft-edge"]) {
    const resolved = commandOnPath(name);
    if (resolved) return resolved;
  }
  return null;
}

// ---------------------------------------------------------------------------
// (c) Node version (informational; we are running under it)
// ---------------------------------------------------------------------------

function nodeMajor(version) {
  const major = String(version || "").replace(/^v/, "").split(".")[0];
  const parsed = Number.parseInt(major, 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

// ---------------------------------------------------------------------------
// Aggregate
// ---------------------------------------------------------------------------

// detectRuntime() -> { python_cmd, chrome_path, node_version, node_ok, ok, missing }
//   python_cmd:  string | null  (a python that imports fitz+pptx)
//   chrome_path: string | null  (an existing Chrome/Chromium/Edge binary)
//   node_version: string        (e.g. "24.13.1")
//   node_ok:     boolean        (>= 18)
//   ok:          boolean        (all three present)
//   missing:     string[]       (any of "python (fitz+pptx)", "chrome", "node>=18")
function detectRuntime() {
  const python_cmd = detectPython();
  const chrome_path = detectChrome();
  const node_version = process.versions.node;
  const node_ok = nodeMajor(node_version) >= 18;

  const missing = [];
  if (!python_cmd) missing.push("python (fitz+pptx)");
  if (!chrome_path) missing.push("chrome");
  if (!node_ok) missing.push("node>=18");

  return {
    python_cmd,
    chrome_path,
    node_version,
    node_ok,
    ok: missing.length === 0,
    missing,
  };
}

// Per-OS remediation lines for any missing dependency. Returned as an array of
// strings so install + doctor can print identical guidance.
function remediation(key) {
  const platform = process.platform;
  if (key === "python (fitz+pptx)" || key === "python") {
    if (platform === "darwin") {
      return [
        "Install PyMuPDF + python-pptx for the system Python:",
        "  /usr/bin/python3 -m pip install --user pymupdf python-pptx",
        "Or point WTC_SLIDE_PYTHON at a python that already has them.",
      ];
    }
    if (platform === "win32") {
      return [
        "Install PyMuPDF + python-pptx:",
        "  py -m pip install pymupdf python-pptx",
        "Or set WTC_SLIDE_PYTHON to a python that already has them.",
      ];
    }
    return [
      "Install PyMuPDF + python-pptx:",
      "  python3 -m pip install --user pymupdf python-pptx",
      "Or set WTC_SLIDE_PYTHON to a python that already has them.",
    ];
  }
  if (key === "chrome") {
    if (platform === "darwin") {
      return [
        "Install Google Chrome from https://www.google.com/chrome/",
        "Or set WTC_SLIDE_CHROME to a Chrome/Chromium/Edge binary.",
      ];
    }
    if (platform === "win32") {
      return [
        "Install Google Chrome from https://www.google.com/chrome/",
        "Or set WTC_SLIDE_CHROME to chrome.exe / msedge.exe.",
      ];
    }
    return [
      "Install Chromium, e.g.  sudo apt-get install -y chromium-browser",
      "Or set WTC_SLIDE_CHROME to a Chrome/Chromium/Edge binary.",
    ];
  }
  if (key === "node>=18" || key === "node") {
    return [
      "Upgrade Node.js to v18 or newer: https://nodejs.org/",
    ];
  }
  return [];
}

module.exports = {
  detectRuntime,
  detectPython,
  detectChrome,
  pythonImportsOk,
  isExecutableFile,
  nodeMajor,
  remediation,
  pythonCandidates,
  chromeCandidates,
};
