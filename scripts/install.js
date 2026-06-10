"use strict";

// walkthechat-slide installer.
//
// Copies the payload tree into a target Claude Code project so that an agent in
// that project can run the one-shot deck pipeline. Idempotent: copyFileSync
// overwrites, so re-running install is a safe no-op refresh.
//
// Source layout (in this package):
//   payload/.claude/skills/walkthechat-slide/SKILL.md   -> target/.claude/skills/walkthechat-slide/SKILL.md
//   payload/PROMPT.md                             -> target/PROMPT.md
//   payload/walkthechat-slide/**                         -> target/walkthechat-slide/**   (runtime: scripts + assets + fonts)
//
// Plus it writes target/.claude/walkthechat-slide/install.json with the resolved
// runtime (python_cmd / chrome_path / node_version) and patches .gitignore.
//
// Sibling agents author SKILL.md, PROMPT.md, and walkthechat-slide/export/* in
// parallel. If a payload file is not on disk yet, install copies whatever IS
// present and records the skipped paths instead of failing.

const fs = require("fs");
const path = require("path");

const { detectRuntime, remediation } = require("./detect-runtime.js");

// Files that should be executable after copy (scripts the pipeline runs).
const EXECUTABLE_EXTENSIONS = Object.freeze([".sh", ".js", ".py"]);

function packageRoot() {
  // scripts/install.js -> package root is one dir up.
  return path.resolve(__dirname, "..");
}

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

function readJsonIfExists(filePath, fallback) {
  if (!fileExists(filePath)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

function isExecutableName(name) {
  return EXECUTABLE_EXTENSIONS.includes(path.extname(name).toLowerCase());
}

function copyFile(source, destination) {
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.copyFileSync(source, destination);
  if (isExecutableName(destination)) {
    try {
      fs.chmodSync(destination, 0o755);
    } catch {
      // Non-fatal: a read-only FS or odd platform. The copy itself succeeded.
    }
  }
}

// Recursively copy every file under sourceDir into destinationDir, preserving
// structure. Skips node_modules and dotfiles that are build cruft. Returns the
// list of destination-relative paths copied.
function copyTree(sourceDir, destinationDir) {
  const copied = [];
  if (!dirExists(sourceDir)) return copied;
  const walk = (srcCurrent, destCurrent) => {
    for (const entry of fs.readdirSync(srcCurrent, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const src = path.join(srcCurrent, entry.name);
      const dest = path.join(destCurrent, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === ".git") continue;
        walk(src, dest);
      } else if (entry.isFile()) {
        if (entry.name === ".DS_Store") continue;
        copyFile(src, dest);
        copied.push(path.relative(destinationDir, dest));
      }
    }
  };
  walk(sourceDir, destinationDir);
  return copied;
}

// Copy a single expected file. Records to `copied` on success, `skipped` if the
// source is not present yet (a sibling agent has not written it).
function copyExpectedFile(source, destination, label, copied, skipped) {
  if (!fileExists(source)) {
    skipped.push({ label, source });
    return;
  }
  copyFile(source, destination);
  copied.push(label);
}

// Idempotently ensure a set of glob-ish lines exist in target/.gitignore.
// Creates the file if absent. Returns { created, added:[] }.
function ensureGitignore(targetAbs, lines) {
  const gitignorePath = path.join(targetAbs, ".gitignore");
  const existed = fileExists(gitignorePath);
  let current = existed ? fs.readFileSync(gitignorePath, "utf8") : "";
  const present = new Set(
    current.split(/\r?\n/).map((l) => l.trim()).filter(Boolean),
  );
  const added = [];
  for (const line of lines) {
    if (!present.has(line)) added.push(line);
  }
  if (added.length === 0) {
    return { created: false, added: [] };
  }
  let next = current;
  if (next.length > 0 && !next.endsWith("\n")) next += "\n";
  if (!existed) {
    next = "# walkthechat-slide\n";
  } else if (added.length > 0) {
    next += "\n# walkthechat-slide\n";
  }
  next += added.map((l) => `${l}\n`).join("");
  fs.writeFileSync(gitignorePath, next, "utf8");
  return { created: !existed, added };
}

// Main entry point. Copies the payload into `target` and writes install.json.
function installProject(target, options = {}) {
  const sourceRoot = path.resolve(options.sourceRoot || packageRoot());
  const targetAbs = path.resolve(target || ".");
  const payloadRoot = path.join(sourceRoot, "payload");

  // Create the target if it does not exist (matches `mkdir -p` intent in spec).
  fs.mkdirSync(targetAbs, { recursive: true });
  if (!dirExists(targetAbs)) {
    throw new Error(`Install target is not a directory: ${targetAbs}`);
  }
  if (!dirExists(payloadRoot)) {
    throw new Error(`Payload directory is missing from the package: ${payloadRoot}`);
  }

  const copied = [];
  const skipped = [];

  // 1) The runtime tree: payload/walkthechat-slide/** -> target/walkthechat-slide/**
  const runtimeCopied = copyTree(
    path.join(payloadRoot, "walkthechat-slide"),
    path.join(targetAbs, "walkthechat-slide"),
  );
  for (const rel of runtimeCopied) copied.push(path.join("walkthechat-slide", rel));

  // 2) The skill: payload/.claude/skills/walkthechat-slide/SKILL.md -> target/.claude/skills/walkthechat-slide/SKILL.md
  copyExpectedFile(
    path.join(payloadRoot, ".claude", "skills", "walkthechat-slide", "SKILL.md"),
    path.join(targetAbs, ".claude", "skills", "walkthechat-slide", "SKILL.md"),
    path.join(".claude", "skills", "walkthechat-slide", "SKILL.md"),
    copied,
    skipped,
  );

  // 2b) Any other files dropped under payload/.claude/** (future-proof: copy the
  //     whole .claude tree so nothing a sibling adds is missed). copyTree is
  //     idempotent, so re-copying SKILL.md above is harmless.
  const claudeCopied = copyTree(
    path.join(payloadRoot, ".claude"),
    path.join(targetAbs, ".claude"),
  );
  for (const rel of claudeCopied) {
    const label = path.join(".claude", rel);
    if (!copied.includes(label)) copied.push(label);
  }

  // 3) PROMPT.md: payload/PROMPT.md -> target/PROMPT.md
  copyExpectedFile(
    path.join(payloadRoot, "PROMPT.md"),
    path.join(targetAbs, "PROMPT.md"),
    "PROMPT.md",
    copied,
    skipped,
  );

  // 3b) Any other top-level files in payload/ (e.g. README) get copied too.
  for (const entry of fs.readdirSync(payloadRoot, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    if (entry.name === ".DS_Store") continue;
    const label = entry.name;
    if (copied.includes(label)) continue;
    copyFile(path.join(payloadRoot, entry.name), path.join(targetAbs, entry.name));
    copied.push(label);
  }

  // 4) Resolve runtime + write install metadata.
  const runtime = detectRuntime();
  const manifest = readJsonIfExists(path.join(sourceRoot, "package.json"), {
    name: "walkthechat-slide",
    version: "0.0.0",
  });
  const installMetaPath = path.join(targetAbs, ".claude", "walkthechat-slide", "install.json");
  const installMeta = {
    schema_version: 1,
    version: manifest.version,
    package_name: manifest.name || "walkthechat-slide",
    installed_at: new Date().toISOString(),
    install_target: targetAbs,
    python_cmd: runtime.python_cmd,
    chrome_path: runtime.chrome_path,
    node_version: runtime.node_version,
    missing: runtime.missing,
  };
  fs.mkdirSync(path.dirname(installMetaPath), { recursive: true });
  fs.writeFileSync(installMetaPath, `${JSON.stringify(installMeta, null, 2)}\n`, "utf8");

  // 5) Patch .gitignore so generated artifacts and scratch never get committed.
  const gitignore = ensureGitignore(targetAbs, ["work/", "*.deck.html", "*.deck.pdf", "*.deck.pptx"]);

  return {
    targetAbs,
    sourceRoot,
    version: manifest.version,
    packageName: manifest.name || "walkthechat-slide",
    copied,
    skipped,
    runtime,
    installMetaPath,
    gitignore,
  };
}

function printInstallSummary(summary, stream = process.stdout) {
  const w = (line) => stream.write(`${line}\n`);
  w(`Installing walkthechat-slide ${summary.version} into ${summary.targetAbs}/`);
  w("");
  w(`  ${summary.copied.length} files copied`);
  w("    walkthechat-slide/ runtime (deck-stage.js, style.css, fonts/, scripts, export/)");
  if (summary.copied.includes(path.join(".claude", "skills", "walkthechat-slide", "SKILL.md"))) {
    w("    .claude/skills/walkthechat-slide/SKILL.md");
  }
  if (summary.copied.includes("PROMPT.md")) {
    w("    PROMPT.md");
  }
  w(`  .claude/walkthechat-slide/install.json (runtime recorded)`);
  if (summary.gitignore.created) {
    w("  .gitignore created (work/, *.deck.*)");
  } else if (summary.gitignore.added.length > 0) {
    w(`  .gitignore updated (${summary.gitignore.added.join(", ")})`);
  } else {
    w("  .gitignore already covers work/ + *.deck.*");
  }

  if (summary.skipped.length > 0) {
    w("");
    w("Not in payload yet (sibling agents author these; re-run install once they land):");
    for (const item of summary.skipped) {
      w(`  SKIP: ${item.label}`);
    }
  }

  w("");
  w("Runtime check:");
  const r = summary.runtime;
  w(`  ${r.node_ok ? "OK" : "FAIL"}: node ${r.node_version}${r.node_ok ? "" : " (need >= 18)"}`);
  w(`  ${r.python_cmd ? "OK" : "WARN"}: python with fitz + pptx${r.python_cmd ? ` -> ${r.python_cmd}` : " (not found)"}`);
  w(`  ${r.chrome_path ? "OK" : "WARN"}: chrome${r.chrome_path ? ` -> ${r.chrome_path}` : " (not found)"}`);

  if (r.missing.length > 0) {
    w("");
    w("To finish setup:");
    for (const key of r.missing) {
      for (const line of remediation(key)) {
        w(`  ${line}`);
      }
    }
  }

  w("");
  w(`Done. In ${summary.targetAbs}, restart your agent and run the /walkthechat-slide skill on an input file.`);
}

module.exports = {
  EXECUTABLE_EXTENSIONS,
  copyTree,
  ensureGitignore,
  installProject,
  printInstallSummary,
  isExecutableName,
};
