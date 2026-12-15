'use strict';

// Talks to src/host.js over real native messaging framing (a child process),
// as Firefox does: one process per message.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {spawn} = require('child_process');

const HOST = path.join(__dirname, '..', 'src', 'host.js');
const isWin = process.platform === 'win32';

function send(msg, env) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [HOST], {env: Object.assign({}, process.env, env || {})});
    p.stdin.on('error', () => {}); // the host may stop reading (e.g. a message too large)
    let buf = Buffer.alloc(0);
    const timer = setTimeout(() => {
      p.kill();
      reject(new Error('timeout'));
    }, 10000);
    p.stdout.on('data', d => {
      buf = Buffer.concat([buf, d]);
      if (buf.length >= 4 && buf.length >= 4 + buf.readUInt32LE(0)) {
        clearTimeout(timer);
        const r = JSON.parse(buf.subarray(4, 4 + buf.readUInt32LE(0)).toString('utf8'));
        p.stdin.end(); // the browser closes the connection after the reply
        resolve(r);
      }
    });
    const body = Buffer.isBuffer(msg) ? msg : Buffer.from(JSON.stringify(msg));
    const len = Buffer.alloc(4);
    len.writeUInt32LE(body.length, 0);
    p.stdin.write(Buffer.concat([len, body]));
  });
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vae-helper-'));
const f = name => path.join(tmp, name);

test('version and spec', async () => {
  const v = await send({cmd: 'version'});
  assert.strictEqual(v.code, 0);
  assert.strictEqual(v.name, 'io.github.noink.video_audio_extractor_helper');
  assert.match(v.version, /^\d+\.\d+\.\d+$/);
  const s = await send({cmd: 'spec'}, {SECRET_TOKEN: 'x'});
  assert.strictEqual(s.code, 0);
  assert.strictEqual(s.separator, path.sep);
  assert.ok(!('SECRET_TOKEN' in s.env), 'spec must not expose the whole environment');
  assert.ok(!('PATH' in s.env));
});

test('commands of the original native client are gone', async () => {
  for (const msg of [
    {cmd: 'exec', command: 'echo', arguments: ['hi']},
    {cmd: 'spawn', command: 'echo'},
    {cmd: 'env'},
    {permissions: ['fs'], args: {}, script: 'push({code: 0}); close();'},
    {cmd: 'constructor'},
    {cmd: '__proto__'}
  ]) {
    const r = await send(msg);
    assert.notStrictEqual(r.code, 0, JSON.stringify(msg));
  }
});

test('stat and dir', async () => {
  fs.writeFileSync(f('Title.mp4'), 'v');
  fs.writeFileSync(f('Other.webm'), 'v');
  const st = await send({cmd: 'stat', path: f('Title.mp4')});
  assert.deepStrictEqual([st.exists, st.file, st.dir], [true, true, false]);
  const no = await send({cmd: 'stat', path: f('nothing')});
  assert.strictEqual(no.exists, false);
  const d = await send({cmd: 'dir', path: tmp, contains: 'Title'});
  assert.deepStrictEqual(d.files, ['Title.mp4']);
  const rel = await send({cmd: 'dir', path: 'relative/dir'});
  assert.strictEqual(rel.code, -1008);
});

test('join appends .chunkNNN parts to a media file and deletes them', async () => {
  fs.writeFileSync(f('Big.mp4'), 'AAA');
  fs.writeFileSync(f('Big.mp4.chunk002'), 'BBB');
  fs.writeFileSync(f('Big.mp4.chunk003'), 'CCC');
  const r = await send({cmd: 'join', target: f('Big.mp4'), parts: [f('Big.mp4.chunk002'), f('Big.mp4.chunk003')]});
  assert.strictEqual(r.code, 0, r.error);
  assert.strictEqual(fs.readFileSync(f('Big.mp4'), 'utf8'), 'AAABBBCCC');
  assert.ok(!fs.existsSync(f('Big.mp4.chunk002')));
  // a part that is not a ".chunkNNN" file, or a target that is not a media file, is refused
  fs.writeFileSync(f('notes.txt'), 'keep');
  const bad1 = await send({cmd: 'join', target: f('Big.mp4'), parts: [f('notes.txt')]});
  assert.strictEqual(bad1.code, -1008);
  const bad2 = await send({cmd: 'join', target: f('notes.txt'), parts: []});
  assert.strictEqual(bad2.code, -1008);
  assert.strictEqual(fs.readFileSync(f('notes.txt'), 'utf8'), 'keep');
});

test('remove deletes media files only', async () => {
  fs.writeFileSync(f('a - DASH_V.webm'), 'v');
  fs.writeFileSync(f('keep.txt'), 'k');
  fs.mkdirSync(f('folder.mp4'));
  const r = await send({cmd: 'remove', files: [f('a - DASH_V.webm'), f('keep.txt'), f('folder.mp4'), 'rel.mp4']});
  assert.strictEqual(r.code, 1);
  assert.ok(!fs.existsSync(f('a - DASH_V.webm')));
  assert.ok(fs.existsSync(f('keep.txt')));
  assert.ok(fs.existsSync(f('folder.mp4')));
});

test('ffmpeg: only an executable called ffmpeg runs', async () => {
  for (const command of [process.execPath, isWin ? 'C:\\Windows\\System32\\cmd.exe' : '/bin/sh', 'sh', f('keep.txt')]) {
    const r = await send({cmd: 'ffmpeg', command, arguments: ['-version']});
    assert.strictEqual(r.code, -1008, command);
  }
});

test('ffmpeg runs and which-ffmpeg finds it', {skip: isWin && 'needs a real ffmpeg.exe'}, async () => {
  const bin = path.join(tmp, 'bin');
  fs.mkdirSync(bin);
  const fake = path.join(bin, 'ffmpeg');
  fs.writeFileSync(fake, '#!/bin/sh\necho "ffmpeg version 7.1.1 fake" >&2\necho "args: $*"\n');
  fs.chmodSync(fake, 0o755);
  const r = await send({cmd: 'ffmpeg', command: fake, arguments: ['-i', 'a b.mp4', '$(touch pwned)']});
  assert.strictEqual(r.code, 0);
  assert.match(r.stderr, /ffmpeg version 7\.1\.1/);
  assert.strictEqual(r.stdout.trim(), 'args: -i a b.mp4 $(touch pwned)');
  assert.ok(!fs.existsSync(path.join(process.cwd(), 'pwned')), 'arguments must not reach a shell');
  const w = await send({cmd: 'which-ffmpeg'}, {PATH: bin + path.delimiter + '/nonexistent'});
  assert.deepStrictEqual(w.files, [fake]);
  const bare = await send({cmd: 'ffmpeg', command: 'ffmpeg', arguments: []}, {PATH: bin});
  assert.strictEqual(bare.code, 0);
});

test('malformed and oversized messages', async () => {
  const r = await send(Buffer.from('{not json'));
  assert.strictEqual(r.code, -1);
  const big = await send(Buffer.alloc(2 * 1024 * 1024, 0x20));
  assert.match(big.error, /too large/);
});

// deleted at the end, also when the run is stopped (Ctrl+C, a CI timeout)
process.on('exit', () => fs.rmSync(tmp, {recursive: true, force: true}));
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => process.exit(130));
}
