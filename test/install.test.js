'use strict';

const test = require('node:test');
const assert = require('node:assert');
const path = require('path');

const {plan, sq} = require('../src/install.js');

const ID = '{0db10920-c0eb-4351-9011-72d858fb35c2}';
const NAME = 'io.github.noink.video_audio_extractor_helper';

const base = {
  hostSource: '/src/host.js',
  metaSource: '/src/meta.json',
  exists: () => false,
  flatpakApps: []
};

const writes = p => p.ops.filter(o => o.op === 'write');
const manifests = p => writes(p).filter(o => o.path.endsWith(NAME + '.json')).map(o => JSON.parse(o.content));

test('Linux: Firefox in both folders, only our ID, system Node by absolute path', () => {
  const p = plan(Object.assign({}, base, {
    platform: 'linux', env: {}, home: '/home/u', execPath: '/usr/bin/node', addNode: false
  }));
  assert.strictEqual(p.hostDir, '/home/u/.local/share/Video-Audio-Extractor-Helper');
  const paths = writes(p).map(o => o.path);
  assert.ok(paths.includes('/home/u/.mozilla/native-messaging-hosts/' + NAME + '.json'));
  assert.ok(paths.includes('/home/u/.config/mozilla/native-messaging-hosts/' + NAME + '.json'));
  for (const m of manifests(p)) {
    assert.deepStrictEqual(m.allowed_extensions, [ID]);
    assert.strictEqual(m.name, NAME);
    assert.strictEqual(m.type, 'stdio');
    assert.ok(!('allowed_origins' in m));
    assert.strictEqual(m.path, '/home/u/.local/share/Video-Audio-Extractor-Helper/run.sh');
  }
  const run = writes(p).find(o => o.path.endsWith('run.sh'));
  assert.strictEqual(run.content, "#!/bin/sh\nexec '/usr/bin/node' '/home/u/.local/share/Video-Audio-Extractor-Helper/host.js' \"$@\"\n");
  assert.deepStrictEqual(p.selected, ['Firefox']);
  assert.ok(p.skipped.includes('Waterfox'));
});

test('Linux: detected browsers and Flatpak', () => {
  const p = plan(Object.assign({}, base, {
    platform: 'linux', env: {XDG_DATA_HOME: '/d', XDG_CONFIG_HOME: '/c'}, home: '/home/u',
    execPath: '/tmp/x/node', addNode: true,
    exists: p => p === '/home/u/.librewolf',
    flatpakApps: ['org.mozilla.firefox', 'com.example.Other']
  }));
  assert.strictEqual(p.hostDir, '/d/Video-Audio-Extractor-Helper');
  assert.deepStrictEqual(p.selected, ['Firefox', 'LibreWolf', 'Firefox (Flatpak)']);
  assert.ok(p.ops.some(o => o.op === 'copy' && o.to === '/d/Video-Audio-Extractor-Helper/node'));
  const wrapper = writes(p).find(o => o.path.endsWith('.var/app/org.mozilla.firefox/.mozilla/native-messaging-hosts/' + NAME + '.sh'));
  assert.strictEqual(wrapper.content, "#!/bin/sh\nexec flatpak-spawn --host '/d/Video-Audio-Extractor-Helper/run.sh' \"$@\"\n");
  assert.ok(writes(p).some(o => o.path === '/c/mozilla/native-messaging-hosts/' + NAME + '.json'));
});

test('macOS', () => {
  const p = plan(Object.assign({}, base, {
    platform: 'darwin', env: {}, home: '/Users/u', execPath: '/opt/homebrew/bin/node', addNode: false
  }));
  assert.strictEqual(p.hostDir, '/Users/u/Library/Application Support/Video-Audio-Extractor-Helper');
  assert.ok(writes(p).some(o => o.path === '/Users/u/Library/Application Support/Mozilla/NativeMessagingHosts/' + NAME + '.json'));
});

test('Windows: one manifest, HKCU Mozilla key, portable Node copied', () => {
  const p = plan(Object.assign({}, base, {
    platform: 'win32', env: {LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local'}, home: 'C:\\Users\\u',
    execPath: 'C:\\Temp\\node-v26\\node.exe', addNode: true
  }));
  const dir = 'C:\\Users\\u\\AppData\\Local\\Video-Audio-Extractor-Helper';
  assert.strictEqual(p.hostDir, dir);
  const regs = p.ops.filter(o => o.op === 'reg');
  assert.deepStrictEqual(regs, [{op: 'reg', key: 'HKCU\\Software\\Mozilla\\NativeMessagingHosts\\' + NAME, value: dir + '\\' + NAME + '.json'}]);
  const [m] = manifests(p);
  assert.strictEqual(m.path, dir + '\\run.bat');
  assert.deepStrictEqual(m.allowed_extensions, [ID]);
  const run = writes(p).find(o => o.path.endsWith('run.bat'));
  assert.strictEqual(run.content, '@echo off\r\n"%~dp0node.exe" "%~dp0host.js" %*\r\n');
  assert.ok(p.ops.some(o => o.op === 'copy' && o.to === dir + '\\node.exe'));
});

test('shell quoting', () => {
  assert.strictEqual(sq("/a b/it's"), "'/a b/it'\\''s'");
  assert.strictEqual(path.basename(__filename), 'install.test.js');
});

