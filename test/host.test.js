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

const ID = require('../src/meta.json').allowed_extensions[0];

// as Firefox starts it: the manifest's path and the add-on's ID (`id`: another one, or null for none)
function send(msg, env, id = ID) {
  return new Promise((resolve, reject) => {
    const args = id === null ? [HOST] : [HOST, '/path/to/manifest.json', id];
    const p = spawn(process.execPath, args, {env: Object.assign({}, process.env, env || {})});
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

test('started by another add-on, or without an add-on ID: every message refused', async () => {
  for (const id of ['other@example.org', '', null]) {
    for (const msg of [{cmd: 'version'}, {cmd: 'dir', path: tmp}, {cmd: 'ffmpeg', command: 'ffmpeg', arguments: ['-version']}]) {
      const r = await send(msg, null, id);
      assert.strictEqual(r.code, -1009, JSON.stringify([id, msg]));
      assert.match(r.error, /answers only the add-on/);
      assert.ok(!('files' in r) && !('version' in r));
    }
  }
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
  fs.writeFileSync(f('in $(touch pwned).m4a'), 'x');
  const out = f('out.m4a');
  const r = await send({cmd: 'ffmpeg', command: fake, arguments: ['-loglevel', 'error', '-ss', '2.000', '-i', f('in $(touch pwned).m4a'), '-c:a', 'copy', '-t', '6.000', out]});
  assert.strictEqual(r.code, 0, JSON.stringify(r));
  assert.match(r.stderr, /ffmpeg version 7\.1\.1/);
  assert.strictEqual(r.stdout.trim(), 'args: -nostdin -n -loglevel error -ss 2.000 -protocol_whitelist file ' +
    '-format_whitelist mov,matroska,webm,mp3,ogg,aac,wav,flac,flv,mpegts -i ' + f('in $(touch pwned).m4a') + ' -c:a copy -t 6.000 ' + out);
  assert.ok(!fs.existsSync(path.join(process.cwd(), 'pwned')), 'arguments must not reach a shell');
  assert.strictEqual((await send({cmd: 'ffmpeg', command: fake, arguments: ['-version']})).code, 0);
  const w = await send({cmd: 'which-ffmpeg'}, {PATH: bin + path.delimiter + '/nonexistent'});
  assert.deepStrictEqual(w.files, [fake]);
  const bare = await send({cmd: 'ffmpeg', command: 'ffmpeg', arguments: ['-version']}, {PATH: bin});
  assert.strictEqual(bare.code, 0);
});

// what FFmpeg may be asked to do: read existing audio/video files, write one new one
test('ffmpeg arguments: only local audio/video in, one new audio/video file out', async () => {
  const {ffmpegArguments} = require('../src/host.js');
  fs.writeFileSync(f('in.m4a'), 'x');
  fs.writeFileSync(f('in.mp4'), 'x');
  fs.writeFileSync(f('exists.mp4'), 'x');
  fs.writeFileSync(f('notes.txt'), 'x');
  const ok = [
    ['-version'],
    ['-loglevel', 'error', '-i', f('in.m4a'), '-i', f('in.mp4'), '-acodec', 'copy', '-vcodec', 'copy', f('o.mp4')],
    ['-loglevel', 'error', '-i', f('in.m4a'), '-q:a', '0', f('o.mp3')],
    ['-loglevel', 'error', '-i', f('in.m4a'), '-map', '0:a', '-c:a', 'aac', '-b:a', '256k', f('o.m4a')],
    ['-loglevel', 'error', '-i', f('in.m4a'), '-acodec', 'copy', '-vn', f('o.opus')],
    ['-loglevel', 'error', '-ss', '1.500', '-i', f('in.mp4'), '-map', '0', '-c', 'copy', '-t', '6.000', f('o.mkv')],
    ['-i', f('in.m4a'), '-metadata', 'title=A: B', '-metadata:s:a:0', 'language=ita', f('o.m4a')],
    ['-i', f('in.m4a'), '-af', 'loudnorm', '-q:a', '0', f('o.mp3')],
    ['-i', f('in.m4a'), '-af', 'volume=2,atempo=1.25,afade=t=in:d=3', f('o2.mp3')],
    ['-i', f('in.m4a'), '-filter:a', 'aresample=48000', f('o3.mp3')],
    ['-i', f('in.mp4'), '-vf', 'scale=1280:-2,fps=30,setpts=PTS-STARTPTS', '-af', 'volume=0.5', f('o.mkv')]
  ];
  for (const a of ok) {
    const r = ffmpegArguments(a);
    assert.ok(a[0] === '-version' ? r.length === 1 : r[0] === '-nostdin' && r[1] === '-n', JSON.stringify(a));
  }
  const refused = [
    [['-i', f('in.m4a'), f('exists.mp4')], /exists already/],
    [['-i', f('notes.txt'), f('o.mp4')], /does not handle/],
    [['-i', '/etc/passwd', f('o.mp4')], /does not handle|not found/],
    [['-i', 'http://example.org/x.mp4', f('o.mp4')], /absolute path/],
    [['-i', f('in.m4a'), '-af', 'amovie=' + f('notes.txt'), f('o.mp4')], /filter not allowed in -af: amovie/],
    [['-i', f('in.m4a'), '-af', 'volume=2,amovie=x.mp4', f('o.mp4')], /filter not allowed in -af: amovie/],
    [['-i', f('in.m4a'), '-af', "volume='2,amovie=x.mp4'", f('o.mp4')], /filter not allowed/],
    [['-i', f('in.m4a'), '-af', 'volume=2;[a]amovie=x', f('o.mp4')], /filter not allowed/],
    [['-i', f('in.m4a'), '-af', 'ladspa=f=/usr/lib/x.so', f('o.mp4')], /filter not allowed/],
    [['-i', f('in.m4a'), '-af', 'azmq', f('o.mp4')], /filter not allowed/],
    [['-i', f('in.mp4'), '-vf', 'subtitles=' + f('notes.txt'), f('o.mp4')], /filter not allowed in -vf: subtitles/],
    [['-i', f('in.mp4'), '-vf', 'drawtext=textfile=' + f('notes.txt'), f('o.mp4')], /filter not allowed/],
    [['-i', f('in.mp4'), '-vf', 'scale=1280:-2\\,movie=x', f('o.mp4')], /filter not allowed/],
    [['-i', f('in.mp4'), '-vf', 'volume=2', f('o.mp4')], /filter not allowed in -vf: volume/],
    [['-i', f('in.mp4'), '-filter:s', 'x', f('o.mp4')], /not allowed/],
    [['-i', f('in.m4a'), '-filter_complex', 'x', f('o.mp4')], /not allowed/],
    [['-i', f('in.m4a'), '-f', 'hls', f('o.mp4')], /format not allowed/],
    [['-f', 'lavfi', '-i', 'sine', f('o.mp4')], /format not allowed/],
    [['-f', 'concat', '-i', f('in.mp4'), f('o.mp4')], /format not allowed/],
    [['-i', f('in.m4a'), f('o.mp4'), f('second.mp4')], /one file only/],
    [['-i', f('in.m4a'), '-y', f('o.mp4')], /not allowed: -y/],
    [['-i', f('in.m4a'), '-report', f('o.mp4')], /not allowed/],
    [['-i', f('in.m4a'), f('.bashrc')], /does not handle/],
    [['-i', f('in.m4a'), 'pipe:1'], /protocol/],
    [['-i', f('in.m4a'), '-loglevel', 'file:/x', f('o.mp4')], /plain value/],
    [['-i', f('in.m4a'), path.join(tmp, 'missing', 'o.mp4')], /folder not found/],
    [['-i', f('in.m4a')], /output/],
    [[f('o.mp4')], /input/],
    [['-i', '//server/share/in.mp4', f('o.mp4')], /network share/],
    [['-i', f('in.m4a'), '\\\\server\\share\\o.mp4'], /network share|absolute/]
  ];
  for (const [a, why] of refused) {
    assert.throws(() => ffmpegArguments(a), why, JSON.stringify(a));
  }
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
