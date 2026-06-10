#!/usr/bin/env node
"use strict";

// walkthechat-slide CLI.
//
//   walkthechat-slide install [path]     copy the walkthechat-slide payload into a project
//   walkthechat-slide doctor [path]      probe runtime + verify files
//   walkthechat-slide update [path]      re-run install (refresh in place)
//   walkthechat-slide uninstall [path]   remove walkthechat-slide-managed paths (dry-run unless --yes)
//   walkthechat-slide help               this text
//
// path defaults to the current working directory. A global `npm i -g walkthechat-slide`
// only puts this CLI on PATH; it does not install walkthechat-slide into any project.

const fs = require("fs");
const path = require("path");

const { installProject, printInstallSummary } = require("../scripts/install.js");
const { doctorReport, printDoctorReport } = require("../scripts/doctor.js");

// ---------------------------------------------------------------------------
// Uninstall: remove ONLY paths walkthechat-slide owns. Dry-run by default.
// ---------------------------------------------------------------------------

// Managed paths, relative to the target project root.
const MANAGED_DIRS = Object.freeze([
  "walkthechat-slide",
  path.join(".claude", "skills", "walkthechat-slide"),
  path.join(".claude", "walkthechat-slide"),
]);

const MANAGED_FILES = Object.freeze([
  "PROMPT.md",
]);

// .gitignore lines walkthechat-slide may have added (removed on uninstall if present).
const MANAGED_GITIGNORE = Object.freeze(["work/", "*.deck.html", "*.deck.pdf", "*.deck.pptx"]);

function dirExists(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function fileExists(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

// Only treat PROMPT.md as ours if a sibling marker (.claude/walkthechat-slide or
// walkthechat-slide/) exists. Avoids clobbering an unrelated PROMPT.md in a project
// that never installed walkthechat-slide.
function looksInstalled(targetAbs) {
  return (
    dirExists(path.join(targetAbs, "walkthechat-slide")) ||
    dirExists(path.join(targetAbs, ".claude", "walkthechat-slide")) ||
    dirExists(path.join(targetAbs, ".claude", "skills", "walkthechat-slide"))
  );
}

function uninstallProject(target, options = {}) {
  const targetAbs = path.resolve(target || ".");
  const dryRun = options.dryRun !== false;
  const result = { ok: true, dryRun, target: targetAbs, actions: [], skipped: [] };

  if (!dirExists(targetAbs)) {
    throw new Error(`Uninstall target is not a directory: ${targetAbs}`);
  }

  const installed = looksInstalled(targetAbs);

  for (const rel of MANAGED_DIRS) {
    const full = path.join(targetAbs, rel);
    if (dirExists(full)) {
      result.actions.push({ type: "remove_dir", path: rel });
      if (!dryRun) fs.rmSync(full, { recursive: true, force: true });
    }
  }

  for (const rel of MANAGED_FILES) {
    const full = path.join(targetAbs, rel);
    if (!fileExists(full)) continue;
    if (!installed) {
      result.skipped.push({ path: rel, reason: "no walkthechat-slide install markers; leaving untouched" });
      continue;
    }
    result.actions.push({ type: "remove_file", path: rel });
    if (!dryRun) fs.rmSync(full, { force: true });
  }

  // Strip walkthechat-slide lines from .gitignore (only the exact lines we add).
  const gitignorePath = path.join(targetAbs, ".gitignore");
  if (fileExists(gitignorePath)) {
    const original = fs.readFileSync(gitignorePath, "utf8");
    const removeSet = new Set(MANAGED_GITIGNORE);
    const keptLines = [];
    let removedAny = false;
    for (const line of original.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (removeSet.has(trimmed)) {
        removedAny = true;
        continue;
      }
      // Drop the "# walkthechat-slide" comment header we may have added.
      if (trimmed === "# walkthechat-slide") {
        removedAny = true;
        continue;
      }
      keptLines.push(line);
    }
    if (removedAny) {
      result.actions.push({ type: "update_gitignore", path: ".gitignore" });
      if (!dryRun) {
        // Collapse runs of blank lines left behind, keep a trailing newline.
        let next = keptLines.join("\n").replace(/\n{3,}/g, "\n\n").replace(/^\n+/, "");
        if (next.trim().length === 0) {
          next = "";
        } else if (!next.endsWith("\n")) {
          next += "\n";
        }
        fs.writeFileSync(gitignorePath, next, "utf8");
      }
    }
  }

  return result;
}

function printUninstallReport(result, stream = process.stdout) {
  const w = (line) => stream.write(`${line}\n`);
  w(`walkthechat-slide uninstall: ${result.target}`);
  w(result.dryRun ? "Mode: dry-run (pass --yes to remove)" : "Mode: remove");
  w("");
  if (result.actions.length === 0) {
    w("No walkthechat-slide-managed paths found.");
  } else {
    for (const action of result.actions) {
      w(`${result.dryRun ? "WOULD " : ""}${action.type}: ${action.path}`);
    }
  }
  if (result.skipped.length > 0) {
    w("");
    w("Skipped:");
    for (const s of result.skipped) {
      w(`SKIP: ${s.path} (${s.reason})`);
    }
  }
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function usageText() {
  return [
    "walkthechat-slide - one file in, a house-style deck + PDF + PPTX out.",
    "",
    "Usage:",
    "  walkthechat-slide install [path]     Copy the walkthechat-slide payload into a project (default: cwd)",
    "  walkthechat-slide doctor [path]      Probe runtime (node, python+fitz+pptx, chrome) and verify files",
    "  walkthechat-slide update [path]      Re-run install to refresh the payload in place",
    "  walkthechat-slide uninstall [path]   Remove walkthechat-slide-managed paths (dry-run unless --yes)",
    "  walkthechat-slide help               Show this help",
    "",
    "A global install only puts this CLI on PATH; run `walkthechat-slide install` inside",
    "each project where you want the deck pipeline.",
  ].join("\n");
}

function firstNonFlag(args) {
  return args.find((arg) => !arg.startsWith("-"));
}

function main(argv) {
  const [command, ...args] = argv;

  if (!command || command === "help" || command === "-h" || command === "--help") {
    const stream = command ? process.stdout : process.stderr;
    stream.write(`${usageText()}\n`);
    process.exit(command ? 0 : 1);
  }

  const wantsJson = args.includes("--json");

  if (command === "install" || command === "update") {
    const target = firstNonFlag(args) || ".";
    const summary = installProject(path.resolve(target));
    if (wantsJson) {
      process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
    } else {
      printInstallSummary(summary);
      if (command === "update") {
        process.stdout.write("\nUpdate complete. Restart your agent in this project.\n");
      }
    }
    return;
  }

  if (command === "doctor") {
    const target = firstNonFlag(args) || null;
    const result = doctorReport(target);
    if (wantsJson) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      printDoctorReport(result);
    }
    if (!result.ok) process.exit(1);
    return;
  }

  if (command === "uninstall") {
    const target = firstNonFlag(args) || ".";
    const dryRun = !args.includes("--yes");
    const result = uninstallProject(path.resolve(target), { dryRun });
    if (wantsJson) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      printUninstallReport(result);
    }
    return;
  }

  process.stderr.write(`Unknown command: ${command}\n\n${usageText()}\n`);
  process.exit(1);
}

try {
  main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`${error && error.message ? error.message : String(error)}\n`);
  process.exit(1);
}

module.exports = {
  MANAGED_DIRS,
  MANAGED_FILES,
  uninstallProject,
  printUninstallReport,
};
