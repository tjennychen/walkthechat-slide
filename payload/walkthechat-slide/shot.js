#!/usr/bin/env node
// walkthechat-slide shot.js -- render one bare <section> fragment standalone and screenshot it.
// Cross-platform (works on Windows with no bash). Usage: node shot.js NN
// Reads  work/fragments/sNN.html, renders via the shell (_shell_head + fragment + _shell_foot)
// into a uniquely named temp INSIDE $WTC_SLIDE_HOME so its relative style.css + fonts/fonts.css
// resolve, then Chrome --screenshot -> work/shots/sNN.png at 1920x1080.
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');

function die(msg, code) {
  process.stderr.write('shot.js: ' + msg + '\n');
  process.exit(code);
}

const NN = process.argv[2];
if (!NN) die('missing NN argument (usage: node shot.js NN)', 2);

// --- resolve HOME: dir of this script (resolve symlink) ---
let scriptPath = __filename;
try { scriptPath = fs.realpathSync(__filename); } catch (e) { /* keep __filename */ }
const SCRIPT_DIR = path.dirname(scriptPath);
const HOME_DIR = process.env.WTC_SLIDE_HOME || SCRIPT_DIR;
const WORK = process.env.WTC_SLIDE_WORK || path.join(process.cwd(), 'work');

// --- probe Chrome per the env contract (cross-platform) ---
function isExecutable(p) {
  try { fs.accessSync(p, fs.constants.X_OK); return true; }
  catch (e) {
    // On Windows X_OK is not meaningful; fall back to existence for .exe paths.
    try { return fs.statSync(p).isFile(); } catch (e2) { return false; }
  }
}
function whichOnPath(cmd) {
  const which = spawnSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { encoding: 'utf8' });
  if (which.status === 0 && which.stdout) {
    const first = which.stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean)[0];
    if (first) return first;
  }
  return null;
}
function probeChrome() {
  const candidates = [process.env.WTC_SLIDE_CHROME, process.env.CHROME].filter(Boolean);
  if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
    );
  } else if (process.platform === 'win32') {
    const PF = process.env['ProgramFiles'] || 'C:\\Program Files';
    const PF86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const LAD = process.env['LocalAppData'] || path.join(os.homedir(), 'AppData', 'Local');
    candidates.push(
      path.join(PF, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(PF86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(LAD, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(PF, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(PF86, 'Microsoft', 'Edge', 'Application', 'msedge.exe')
    );
  } else {
    candidates.push(
      '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium', '/usr/bin/chromium-browser',
      '/snap/bin/chromium', '/usr/bin/microsoft-edge'
    );
  }
  // absolute-path candidates first
  for (const c of candidates) {
    if (c && (path.isAbsolute(c) || c.includes(path.sep)) && isExecutable(c)) return c;
  }
  // then PATH-resolved command names
  const names = process.platform === 'win32'
    ? ['chrome', 'chrome.exe', 'msedge', 'msedge.exe']
    : ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge'];
  for (const c of candidates) {
    if (c && !path.isAbsolute(c) && !c.includes(path.sep)) {
      const r = whichOnPath(c); if (r) return r;
    }
  }
  for (const n of names) { const r = whichOnPath(n); if (r) return r; }
  return null;
}
const CHROME_BIN = probeChrome();
if (!CHROME_BIN) die('no Chrome/Chromium/Edge found (set WTC_SLIDE_CHROME)', 3);

const FRAG = path.join(WORK, 'fragments', 's' + NN + '.html');
if (!fs.existsSync(FRAG)) die('fragment not found: ' + FRAG, 4);

const HEAD = path.join(HOME_DIR, '_shell_head.html');
const FOOT = path.join(HOME_DIR, '_shell_foot.html');
for (const f of [HEAD, FOOT]) {
  if (!fs.existsSync(f)) die('shell file missing: ' + f, 5);
}

const SHOTS = path.join(WORK, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
const OUT = path.join(SHOTS, 's' + NN + '.png');

// --- build a uniquely named temp INSIDE HOME so relative assets resolve ---
const uniq = process.pid + '_' + Math.random().toString(36).slice(2, 10);
const TMP = path.join(HOME_DIR, '.shot_s' + NN + '_' + uniq + '.html');
const html = fs.readFileSync(HEAD) + fs.readFileSync(FRAG) + fs.readFileSync(FOOT);
fs.writeFileSync(TMP, html);

function cleanup() { try { fs.unlinkSync(TMP); } catch (e) { /* ignore */ } }
process.on('exit', cleanup);

const args = [
  '--headless=new',
  '--disable-gpu',
  '--hide-scrollbars',
  '--force-device-scale-factor=1',
  '--virtual-time-budget=3500',
  '--run-all-compositor-stages-before-draw',
  '--screenshot=' + OUT,
  '--window-size=1920,1080',
  TMP
];
spawnSync(CHROME_BIN, args, { stdio: 'ignore' });

cleanup();
if (!fs.existsSync(OUT)) die('Chrome did not produce ' + OUT, 6);

process.stdout.write('shot -> shots/s' + NN + '.png\n');
