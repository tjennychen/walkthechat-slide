"use strict";

// walkthechat-slide doctor.
//
// Two jobs:
//   1) Probe the runtime (node, python+fitz+pptx, chrome) and print a
//      green/red table with a one-line fix per missing item.
//   2) Verify the walkthechat-slide runtime files are present. If a target project is
//      given (and looks installed) it checks the installed copy; otherwise it
//      checks the package payload so `doctor` is useful even before install.
//
// Exit-code intent (the bin decides what to do with `ok`): node-missing or any
// required runtime file missing -> not ok. A missing python/chrome is a WARN,
// not a hard fail, because the machine can be finished later.

const fs = require("fs");
const path = require("path");

const { detectRuntime, remediation } = require("./detect-runtime.js");

// The runtime files the pipeline cannot work without. Authored in this package
// under payload/walkthechat-slide/, copied to <target>/walkthechat-slide/ at install.
const REQUIRED_RUNTIME_FILES = Object.freeze([
  "deck-stage.js",
  "style.css",
  "_shell_head.html",
  "_shell_foot.html",
  "DESIGN_GUIDE.md",
  "renumber.py",
  path.join("fonts", "fonts.css"),
]);

// Pipeline scripts authored by sibling agents. Reported but a missing one is a
// WARN here (the installer copies whatever exists; doctor flags the gap).
const PIPELINE_SCRIPTS = Object.freeze([
  "extract.py",
  "assemble.py",
  "pdf.py",
  "shot.sh",
  "shot.js",
  path.join("export", "capture.js"),
  path.join("export", "pptx_build.py"),
]);

function fileExists(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function dirExists(dirPath) {
  try {
    return fs.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

function packageRoot() {
  return path.resolve(__dirname, "..");
}

// Decide which directory holds the runtime files we should inspect.
//   - If `target` is given and has a <target>/walkthechat-slide dir, inspect that
//     (the installed copy).
//   - Otherwise inspect the package payload (<pkg>/payload/walkthechat-slide).
function resolveRuntimeDir(target) {
  if (target) {
    const installed = path.join(path.resolve(target), "walkthechat-slide");
    if (dirExists(installed)) {
      return { runtimeDir: installed, mode: "installed", base: path.resolve(target) };
    }
  }
  return {
    runtimeDir: path.join(packageRoot(), "payload", "walkthechat-slide"),
    mode: "package",
    base: packageRoot(),
  };
}

function addCheck(checks, status, id, message, fix) {
  const check = { id, status, message };
  if (fix && fix.length) check.fix = fix;
  checks.push(check);
  return check;
}

// Returns { ok, target, mode, runtimeDir, runtime, checks }.
function doctorReport(target, options = {}) {
  const checks = [];
  const runtime = detectRuntime();

  // --- Runtime: node ---
  if (runtime.node_ok) {
    addCheck(checks, "ok", "node", `node ${runtime.node_version} (>= 18)`);
  } else {
    addCheck(checks, "error", "node", `node ${runtime.node_version} is below 18`, remediation("node>=18"));
  }

  // --- Runtime: python with fitz + pptx ---
  if (runtime.python_cmd) {
    addCheck(checks, "ok", "python", `python with fitz + pptx -> ${runtime.python_cmd}`);
  } else {
    addCheck(checks, "warn", "python", "no python with both fitz (PyMuPDF) and pptx (python-pptx)", remediation("python (fitz+pptx)"));
  }

  // --- Runtime: chrome ---
  if (runtime.chrome_path) {
    addCheck(checks, "ok", "chrome", `chrome -> ${runtime.chrome_path}`);
  } else {
    addCheck(checks, "warn", "chrome", "no Chrome / Chromium / Edge binary found", remediation("chrome"));
  }

  // --- Files: required runtime assets ---
  const { runtimeDir, mode, base } = resolveRuntimeDir(target);
  const missingRequired = REQUIRED_RUNTIME_FILES.filter((rel) => !fileExists(path.join(runtimeDir, rel)));
  if (missingRequired.length === 0) {
    addCheck(checks, "ok", "runtime_files", `walkthechat-slide runtime files present (${mode}: ${runtimeDir})`);
  } else {
    addCheck(
      checks,
      "error",
      "runtime_files",
      `walkthechat-slide runtime files missing (${mode}: ${runtimeDir})`,
      missingRequired.map((m) => `missing: ${m}`),
    );
  }

  // --- Files: pipeline scripts (warn-level; authored by sibling agents) ---
  const missingScripts = PIPELINE_SCRIPTS.filter((rel) => !fileExists(path.join(runtimeDir, rel)));
  if (missingScripts.length === 0) {
    addCheck(checks, "ok", "pipeline_scripts", "pipeline scripts present (extract/assemble/pdf/shot/export)");
  } else {
    addCheck(
      checks,
      "warn",
      "pipeline_scripts",
      "some pipeline scripts are not present yet",
      missingScripts.map((m) => `missing: ${m}`),
    );
  }

  // --- install.json (only meaningful for an installed target) ---
  if (mode === "installed") {
    const installMetaPath = path.join(base, ".claude", "walkthechat-slide", "install.json");
    if (fileExists(installMetaPath)) {
      try {
        const meta = JSON.parse(fs.readFileSync(installMetaPath, "utf8"));
        const detail = [];
        if (meta.install_target && meta.install_target !== base) {
          detail.push(`install_target mismatch (${meta.install_target})`);
        }
        if (detail.length === 0) {
          addCheck(checks, "ok", "install_metadata", `install.json present (v${meta.version || "?"})`);
        } else {
          addCheck(checks, "warn", "install_metadata", "install.json present but mismatched", detail);
        }
      } catch (error) {
        addCheck(checks, "error", "install_metadata", ".claude/walkthechat-slide/install.json is not valid JSON", [error.message || String(error)]);
      }
    } else {
      addCheck(checks, "warn", "install_metadata", ".claude/walkthechat-slide/install.json is missing (run: walkthechat-slide install)");
    }
  }

  return {
    ok: checks.every((c) => c.status !== "error"),
    target: target ? path.resolve(target) : null,
    mode,
    runtimeDir,
    runtime,
    checks,
  };
}

const SYMBOL = { ok: "OK  ", warn: "WARN", error: "FAIL" };

function printDoctorReport(result, stream = process.stdout) {
  const w = (line) => stream.write(`${line}\n`);
  w(`walkthechat-slide doctor${result.target ? `: ${result.target}` : " (package)"}`);
  w("");
  for (const check of result.checks) {
    w(`  [${SYMBOL[check.status] || check.status}] ${check.id} - ${check.message}`);
    if (check.fix && check.fix.length) {
      for (const line of check.fix) {
        w(`         ${line}`);
      }
    }
  }
  w("");
  const errors = result.checks.filter((c) => c.status === "error").length;
  const warns = result.checks.filter((c) => c.status === "warn").length;
  if (errors === 0 && warns === 0) {
    w("All green. walkthechat-slide is ready.");
  } else if (errors === 0) {
    w(`Ready, with ${warns} optional warning${warns === 1 ? "" : "s"} above.`);
  } else {
    w(`${errors} blocking problem${errors === 1 ? "" : "s"} found (see FAIL lines).`);
  }
}

module.exports = {
  REQUIRED_RUNTIME_FILES,
  PIPELINE_SCRIPTS,
  doctorReport,
  printDoctorReport,
};
