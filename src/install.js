/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Installs the Video and Audio Extractor Helper for the current user (no administrator
 * rights): the host files, a run script and the native messaging manifests of
 * Firefox (and Waterfox, LibreWolf, Firefox/LibreWolf Flatpak when present).
 * Started by install.sh / install.bat, which provide a Node.js runtime.
 *
 * Usage: node install.js [--add-node] [--dry-run]
 *   --add-node  copy the running Node.js into the host folder (the bootstrap
 *               passes it when it downloaded a portable runtime)
 *   --dry-run   print what would be done, change nothing
 *
 * Derived from the installer of andy-portmen/native-client 2.0.0 (MPL-2.0),
 * reduced to Firefox-family browsers and to this host's single extension ID.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');

const meta = require('./meta.json');

const NAME = meta.name;

// --- what goes where ------------------------------------------------------------

function hostDir(platform, env, home) {
  if (platform === 'win32') {
    return path.win32.join(env.LOCALAPPDATA || path.win32.join(home, 'AppData', 'Local'), meta.dirName);
  }
  if (platform === 'darwin') {
    return path.posix.join(home, 'Library', 'Application Support', meta.dirName);
  }
  return path.posix.join(env.XDG_DATA_HOME || path.posix.join(home, '.local', 'share'), meta.dirName);
}

// Browsers that receive a manifest. "always": written even if the browser is not detected.
function targets(platform, env, home) {
  if (platform === 'win32') {
    const j = path.win32.join;
    const lad = env.LOCALAPPDATA || j(home, 'AppData', 'Local');
    const pf = env.ProgramFiles || 'C:\\Program Files';
    return [
      {label: 'Firefox', kind: 'registry', always: true,
        regKey: 'HKCU\\Software\\Mozilla\\NativeMessagingHosts\\' + NAME},
      {label: 'Waterfox', kind: 'registry',
        regKey: 'HKCU\\Software\\Waterfox\\NativeMessagingHosts\\' + NAME,
        detect: [j(pf, 'Waterfox', 'waterfox.exe'), j(lad, 'Waterfox', 'waterfox.exe')]}
    ];
  }
  const j = path.posix.join;
  if (platform === 'darwin') {
    const las = j(home, 'Library', 'Application Support');
    return [
      {label: 'Firefox', kind: 'manifest', always: true, dirs: [j(las, 'Mozilla', 'NativeMessagingHosts')]},
      {label: 'Waterfox', kind: 'manifest', dirs: [j(las, 'Waterfox', 'NativeMessagingHosts')],
        detect: [j(las, 'Waterfox')]},
      {label: 'LibreWolf', kind: 'manifest', dirs: [j(las, 'LibreWolf', 'NativeMessagingHosts')],
        detect: [j(las, 'LibreWolf')]}
    ];
  }
  const cfg = env.XDG_CONFIG_HOME || j(home, '.config');
  const app = id => j(home, '.var', 'app', id);
  return [
    // Firefox 147+ follows the XDG Base Directory specification; older versions use ~/.mozilla
    {label: 'Firefox', kind: 'manifest', always: true, dirs: [
      j(home, '.mozilla', 'native-messaging-hosts'),
      j(cfg, 'mozilla', 'native-messaging-hosts')
    ]},
    {label: 'Waterfox', kind: 'manifest', dirs: [j(home, '.waterfox', 'native-messaging-hosts')],
      detect: [j(home, '.waterfox')]},
    {label: 'LibreWolf', kind: 'manifest', dirs: [j(home, '.librewolf', 'native-messaging-hosts')],
      detect: [j(home, '.librewolf')]},
    {label: 'Firefox (Flatpak)', kind: 'flatpak', appId: 'org.mozilla.firefox', dirs: [
      j(app('org.mozilla.firefox'), '.mozilla', 'native-messaging-hosts'),
      j(app('org.mozilla.firefox'), 'config', 'mozilla', 'native-messaging-hosts')
    ]},
    {label: 'LibreWolf (Flatpak)', kind: 'flatpak', appId: 'io.gitlab.librewolf-community', dirs: [
      j(app('io.gitlab.librewolf-community'), '.librewolf', 'native-messaging-hosts')
    ]}
  ];
}

// POSIX shell single-quoting
function sq(s) {
  return '\'' + String(s).replace(/'/g, '\'\\\'\'') + '\'';
}

function manifest(executable) {
  return JSON.stringify({
    name: NAME,
    description: meta.description,
    path: executable,
    type: 'stdio',
    allowed_extensions: meta.allowed_extensions.slice()
  }, null, 2) + '\n';
}

// plan(options) -> {hostDir, ops: [...], selected: [labels], skipped: [labels], notes: [...]}
// ops: {op: 'mkdir', path} | {op: 'write', path, content, mode} | {op: 'copy', from, to, mode}
//      | {op: 'unlink', path} | {op: 'reg', key, value}
function plan(options) {
  const platform = options.platform;
  const env = options.env;
  const home = options.home;
  const exists = options.exists;
  const flatpakApps = options.flatpakApps || [];
  const isWin = platform === 'win32';
  const P = isWin ? path.win32 : path.posix;
  const dir = hostDir(platform, env, home);
  const ops = [];
  const notes = [];
  const selected = [];
  const skipped = [];

  ops.push({op: 'mkdir', path: dir});
  ops.push({op: 'copy', from: options.hostSource, to: P.join(dir, 'host.js'), mode: 0o644});
  ops.push({op: 'copy', from: options.metaSource, to: P.join(dir, 'meta.json'), mode: 0o644});

  const nodeLocal = P.join(dir, isWin ? 'node.exe' : 'node');
  if (options.addNode) {
    ops.push({op: 'copy', from: options.execPath, to: nodeLocal, mode: 0o755});
  }
  else {
    // a copy left by an earlier installation with a portable runtime
    ops.push({op: 'unlink', path: nodeLocal, optional: true});
  }

  // Firefox starts it with two arguments (the manifest's path and the add-on's ID), which the host
  // checks: the run script passes them on
  const run = P.join(dir, isWin ? 'run.bat' : 'run.sh');
  if (isWin) {
    const node = options.addNode ? '"%~dp0node.exe"' : '"' + options.execPath + '"';
    ops.push({op: 'write', path: run, mode: 0o644,
      content: '@echo off\r\n' + node + ' "%~dp0host.js" %*\r\n'});
  }
  else {
    const body = options.addNode ?
      'DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)\nexec "$DIR/node" "$DIR/host.js" "$@"\n' :
      'exec ' + sq(options.execPath) + ' ' + sq(P.join(dir, 'host.js')) + ' "$@"\n';
    ops.push({op: 'write', path: run, mode: 0o755, content: '#!/bin/sh\n' + body});
  }

  if (isWin) {
    const file = P.join(dir, NAME + '.json');
    ops.push({op: 'write', path: file, mode: 0o644, content: manifest(run)});
  }

  for (const t of targets(platform, env, home)) {
    const present = t.always ||
      (t.kind === 'flatpak' ? flatpakApps.indexOf(t.appId) !== -1 : (t.detect || []).some(p => exists(p)));
    if (!present) {
      skipped.push(t.label);
      continue;
    }
    selected.push(t.label);
    if (t.kind === 'registry') {
      ops.push({op: 'reg', key: t.regKey, value: P.join(dir, NAME + '.json')});
    }
    else if (t.kind === 'flatpak') {
      for (const d of t.dirs) {
        ops.push({op: 'mkdir', path: d});
        // the sandboxed browser starts the host outside the sandbox
        const wrapper = P.join(d, NAME + '.sh');
        ops.push({op: 'write', path: wrapper, mode: 0o755,
          content: '#!/bin/sh\nexec flatpak-spawn --host ' + sq(run) + ' "$@"\n'});
        ops.push({op: 'write', path: P.join(d, NAME + '.json'), mode: 0o644, content: manifest(wrapper)});
      }
      notes.push(t.label + ': the browser needs permission to start programs outside its sandbox:\n' +
        '    flatpak override --user --talk-name=org.freedesktop.Flatpak ' + t.appId);
    }
    else {
      for (const d of t.dirs) {
        ops.push({op: 'mkdir', path: d});
        ops.push({op: 'write', path: P.join(d, NAME + '.json'), mode: 0o644, content: manifest(run)});
      }
    }
  }
  return {hostDir: dir, ops, selected, skipped, notes};
}

// --- doing it -------------------------------------------------------------------

function apply(p, dryRun, log) {
  for (const o of p.ops) {
    if (dryRun) {
      log('  [dry-run] ' + o.op + ' ' + (o.path || o.to || o.key) + (o.value ? ' = ' + o.value : ''));
      continue;
    }
    if (o.op === 'mkdir') {
      fs.mkdirSync(o.path, {recursive: true});
    }
    else if (o.op === 'write') {
      fs.writeFileSync(o.path, o.content, {mode: o.mode});
      if (process.platform !== 'win32') {
        fs.chmodSync(o.path, o.mode);
      }
    }
    else if (o.op === 'copy') {
      fs.copyFileSync(o.from, o.to);
      if (process.platform !== 'win32') {
        fs.chmodSync(o.to, o.mode);
      }
    }
    else if (o.op === 'unlink') {
      try {
        fs.unlinkSync(o.path);
      }
      catch (e) {
        if (!o.optional || e.code !== 'ENOENT') {
          log('  note: could not remove ' + o.path + ' (' + e.code + ')');
        }
      }
    }
    else if (o.op === 'reg') {
      // no shell: paths with spaces stay intact
      cp.execFileSync('reg', ['add', o.key, '/ve', '/t', 'REG_SZ', '/d', o.value, '/f'], {stdio: 'ignore'});
    }
  }
}

function flatpakApps() {
  try {
    return String(cp.execFileSync('flatpak', ['list', '--app', '--columns=application'],
      {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']})).split('\n').map(s => s.trim()).filter(Boolean);
  }
  catch (e) {
    return [];
  }
}

function main(argv) {
  const args = argv.slice(2);
  if (args.indexOf('--help') !== -1 || args.indexOf('-h') !== -1) {
    console.log('Usage: node install.js [--add-node] [--dry-run]');
    return 0;
  }
  const dryRun = args.indexOf('--dry-run') !== -1;
  const p = plan({
    platform: process.platform,
    env: process.env,
    home: os.homedir(),
    execPath: process.execPath,
    addNode: args.indexOf('--add-node') !== -1,
    hostSource: path.join(__dirname, 'host.js'),
    metaSource: path.join(__dirname, 'meta.json'),
    exists: p => fs.existsSync(p),
    flatpakApps: process.platform === 'linux' ? flatpakApps() : []
  });
  console.log('Video and Audio Extractor Helper ' + meta.version + ' (' + NAME + ')');
  console.log(' -> host folder: ' + p.hostDir);
  console.log(' -> allowed extension: ' + meta.allowed_extensions.join(', '));
  try {
    apply(p, dryRun, s => console.log(s));
  }
  catch (e) {
    console.error('error: ' + (e.code ? e.code + ': ' : '') + e.message);
    return 1;
  }
  console.log(' -> installed for: ' + p.selected.join(', '));
  if (p.skipped.length) {
    console.log(' -> not found (skipped): ' + p.skipped.join(', '));
  }
  for (const n of p.notes) {
    console.log(' -> ' + n);
  }
  console.log(dryRun ? 'Dry run: nothing was changed.' : 'Done. Restart Firefox, then use "Check Connection" in the add-on.');
  return 0;
}

if (require.main === module) {
  process.exitCode = main(process.argv);
}

module.exports = {plan, targets, hostDir, manifest, sq};
