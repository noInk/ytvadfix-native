/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Video and Audio Extractor Helper.
 *
 * Derived from host.js and messaging.js of andy-portmen/native-client 2.0.0
 * (https://github.com/andy-portmen/native-client, MPL-2.0). Reduced to the
 * commands that "Video and Audio Extractor for YouTube" uses: no sandboxed
 * scripts, no arbitrary programs, no environment dump. See NOTICE.
 *
 * Protocol (one JSON object per message, native messaging framing):
 *   {cmd: 'version'}                      -> {code, version, name, node}
 *   {cmd: 'spec'}                         -> {code, version, platform, separator, tmpdir, env}
 *   {cmd: 'stat', path}                   -> {code, exists, file, dir}
 *   {cmd: 'dir', path, contains}          -> {code, files, truncated}
 *   {cmd: 'join', parts, target}          -> {code, target}
 *   {cmd: 'remove', files}                -> {code} or {code: 1, error}
 *   {cmd: 'ffmpeg', command, arguments}   -> {code, stdout, stderr}
 *   {cmd: 'which-ffmpeg'}                 -> {code, files}
 *
 * Firefox starts the host with two arguments: the path of the app manifest and the ID of the
 * add-on that started it. Started without this add-on's ID, the host answers every message with a
 * refusal (code -1009). FFmpeg runs only with arguments that read existing audio/video files and
 * write one new audio/video file, with a few sound and picture filters at most (see
 * ffmpegArguments), or with "-version".
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const {spawn} = require('child_process');

const meta = require('./meta.json');

const isWin = process.platform === 'win32';

const MAX_IN = 1024 * 1024; // largest message accepted from the browser
const MAX_REPLY = 1000 * 1000; // Firefox drops replies over 1 MB
const MAX_TAIL = 64 * 1024; // tail of FFmpeg's stdout and stderr sent back
const MAX_FILES = 5000; // names sent back by "dir"
const MAX_ARGS = 256;
// files that "remove" may delete and that "join" may write to: what the add-on saves
const MEDIA = /\.(mp4|m4a|m4v|webm|weba|mkv|mka|opus|ogg|oga|mp3|aac|3gp|mov|flv|ts)$/i;
// parts that "join" appends and then deletes: "<name>.chunk002", "<name>(1).chunk003"...
const CHUNK = /\.chunk\d{3,}$/i;
// the only environment variables the add-on needs ("Find FFmpeg")
const ENV_KEYS = ['HOME', 'USERPROFILE', 'LOCALAPPDATA', 'ProgramData', 'ProgramFiles'];

class Refused extends Error {}

// --- the add-on that started the host --------------------------------------------

// null when argv (Firefox: [node, host.js, manifest path, add-on ID]) names an allowed add-on,
// otherwise why not
function callerRefusal(argv) {
  const id = argv[3];
  if (typeof id === 'string' && meta.allowed_extensions.indexOf(id) !== -1) {
    return null;
  }
  return 'This host answers only the add-on ' + meta.allowed_extensions.join(', ') +
    '; it was started ' + (id ? 'by ' + id : 'without an add-on ID') + '.';
}

// --- what FFmpeg may be asked to do ---------------------------------------------------

// options without a value
const FFMPEG_FLAGS = new Set(['-hide_banner', '-nostdin', '-n', '-vn', '-an', '-sn', '-dn', '-shortest',
  '-copyts', '-start_at_zero', '-nostats', '-stats']);
// options with one value (the part before ":" counts: "-c:a", "-b:a", "-metadata:s:a:0"...)
const FFMPEG_VALUES = new Set(['-loglevel', '-v', '-ss', '-t', '-to', '-sseof', '-map', '-map_metadata',
  '-map_chapters', '-c', '-codec', '-acodec', '-vcodec', '-scodec', '-b', '-ab', '-q', '-aq', '-qscale',
  '-ar', '-ac', '-avoid_negative_ts', '-movflags', '-metadata', '-threads', '-strict', '-f',
  '-id3v2_version', '-write_id3v1', '-fflags', '-tag', '-disposition', '-profile', '-preset', '-crf',
  '-pix_fmt', '-sample_fmt', '-channel_layout', '-frames', '-fs', '-max_muxing_queue_size']);
// formats "-f" may name: plain files, one in, one out (no playlists, segments, lists or devices)
const FFMPEG_FORMATS = new Set(['mp4', 'mov', 'ipod', 'm4a', 'matroska', 'webm', 'mp3', 'adts', 'ogg',
  'opus', 'wav', 'flac', 'mpegts']);
// filters "-af" / "-vf" (or "-filter:a" / "-filter:v") may use: they change the sound or the
// picture and nothing else (none opens a file or a socket, loads a plugin or runs a command).
// A simple chain only, "name=opt:opt,name": no quotes, escapes, labels or graphs ("-filter_complex").
const AUDIO_FILTERS = new Set(['volume', 'loudnorm', 'dynaudnorm', 'atempo', 'aresample', 'aformat', 'afade',
  'apad', 'atrim', 'asetpts', 'asetrate', 'adelay', 'highpass', 'lowpass', 'equalizer', 'bass', 'treble',
  'acompressor', 'alimiter', 'pan', 'silenceremove', 'aecho']);
const VIDEO_FILTERS = new Set(['scale', 'crop', 'pad', 'fps', 'setsar', 'setdar', 'format', 'transpose', 'hflip',
  'vflip', 'rotate', 'trim', 'setpts', 'yadif', 'bwdif', 'eq', 'hqdn3d', 'unsharp']);
const FILTER = /^([a-z0-9_]+)(?:=([A-Za-z0-9_.:=+\-*/()% ]*))?$/;

function filterChain(value, allowed, what) {
  for (const f of value.split(',')) {
    const m = FILTER.exec(f.trim());
    if (!m || !allowed.has(m[1])) {
      throw new Refused('FFmpeg filter not allowed in ' + what + ': ' + f.trim().split('=')[0] +
        ' (allowed: ' + [...allowed].join(', ') + ')');
    }
  }
  return value;
}

// what an input may be read as: local files only, of these container formats (FFmpeg's demuxer
// names: "mov" is MP4/M4A/MOV, "matroska" is MKV/WebM), so not a playlist or a list of other files
const INPUT_OPTIONS = ['-protocol_whitelist', 'file', '-format_whitelist', 'mov,matroska,webm,mp3,ogg,aac,wav,flac,flv,mpegts'];
// "http:", "file:", "concat:", "pipe:"... but not a Windows drive ("C:\")
const PROTOCOL = /^[a-z][a-z0-9+.-]+:/i;
// a network share ("\\server\share", "//server/share")
const SHARE = /^(\\\\|\/\/)/;

function localPath(p, what) {
  if (SHARE.test(p)) {
    throw new Refused(what + ' is on a network share: ' + p);
  }
  return absolute(p, what);
}

/*
 * The arguments FFmpeg runs with: "-version" alone, or options from FFMPEG_FLAGS/FFMPEG_VALUES,
 * filters from AUDIO_FILTERS/VIDEO_FILTERS, inputs ("-i") that are existing audio/video files, and
 * one output, the last argument, a new audio/video file in an existing folder. No other filters,
 * no protocols or URLs, no network shares, no other files. "-nostdin -n" go first: FFmpeg never waits for an answer and never overwrites; each
 * input is read only as a local file of a known container format (INPUT_OPTIONS).
 */
function ffmpegArguments(args) {
  if (args.length === 1 && args[0] === '-version') {
    return args;
  }
  const out = [];
  let output = null;
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (PROTOCOL.test(a) && !/^[a-z]:[\\/]/i.test(a)) {
      throw new Refused('FFmpeg argument not allowed (a protocol or URL): ' + a);
    }
    if (a === '-i') {
      const file = regularFile(localPath(args[i + 1], 'FFmpeg input'), MEDIA, 'FFmpeg input');
      out.push(...INPUT_OPTIONS, a, file);
      i += 1;
      continue;
    }
    if (a.startsWith('-')) {
      const base = a.split(':')[0];
      if (FFMPEG_FLAGS.has(a)) {
        out.push(a);
        continue;
      }
      if (!FFMPEG_VALUES.has(base) && ['-af', '-vf', '-filter:a', '-filter:v'].indexOf(a) === -1) {
        throw new Refused('FFmpeg option not allowed: ' + a);
      }
      const value = args[i + 1];
      if (typeof value !== 'string' || (PROTOCOL.test(value) && !/^[a-z]:[\\/]/i.test(value))) {
        throw new Refused('FFmpeg option ' + a + ' needs a plain value');
      }
      if (base === '-f' && !FFMPEG_FORMATS.has(value)) {
        throw new Refused('FFmpeg format not allowed: ' + value);
      }
      if (a === '-af' || a === '-filter:a') {
        filterChain(value, AUDIO_FILTERS, a);
      }
      else if (a === '-vf' || a === '-filter:v') {
        filterChain(value, VIDEO_FILTERS, a);
      }
      out.push(a, value);
      i += 1;
      continue;
    }
    // not an option: the output, which must be the last argument
    if (i !== args.length - 1) {
      throw new Refused('FFmpeg may write one file only, given last: ' + a);
    }
    const file = localPath(a, 'FFmpeg output');
    if (!MEDIA.test(path.basename(file))) {
      throw new Refused('FFmpeg output has a name this host does not handle: ' + path.basename(file));
    }
    if (fs.existsSync(file)) {
      throw new Refused('FFmpeg output exists already: ' + file);
    }
    if (!fs.existsSync(path.dirname(file))) {
      throw new Refused('FFmpeg output folder not found: ' + path.dirname(file));
    }
    output = file;
    out.push(file);
  }
  if (!output) {
    throw new Refused('FFmpeg needs an output file, given last');
  }
  if (out.indexOf('-i') === -1) {
    throw new Refused('FFmpeg needs an input file ("-i")');
  }
  return ['-nostdin', '-n'].concat(out);
}

const children = new Set();

// --- helpers ------------------------------------------------------------------

function absolute(p, what) {
  if (typeof p !== 'string' || p === '' || p.indexOf('\0') !== -1 || !path.isAbsolute(p)) {
    throw new Refused(what + ' must be an absolute path');
  }
  return path.normalize(p);
}

// a regular file (not a link, not a folder) whose name matches `pattern`
function regularFile(p, pattern, what) {
  const file = absolute(p, what);
  if (pattern && !pattern.test(path.basename(file))) {
    throw new Refused(what + ' has a name this host does not handle: ' + path.basename(file));
  }
  let st;
  try {
    st = fs.lstatSync(file);
  }
  catch (e) {
    throw new Refused(what + ' not found: ' + file);
  }
  if (!st.isFile()) {
    throw new Refused(what + ' is not a regular file: ' + file);
  }
  return file;
}

function stringArray(a, what, max) {
  if (!Array.isArray(a) || a.length > max || a.some(s => typeof s !== 'string' || s.indexOf('\0') !== -1)) {
    throw new Refused(what + ' must be a list of at most ' + max + ' strings');
  }
  return a;
}

// FFmpeg executables on the PATH of this process
function whichFFmpeg() {
  const names = isWin ? ['ffmpeg.exe'] : ['ffmpeg'];
  const found = [];
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    if (!dir || !path.isAbsolute(dir)) {
      continue;
    }
    for (const name of names) {
      const file = path.join(dir, name);
      try {
        if (fs.statSync(file).isFile()) {
          if (!isWin) {
            fs.accessSync(file, fs.constants.X_OK);
          }
          if (found.indexOf(file) === -1) {
            found.push(file);
          }
        }
      }
      catch (e) {}
    }
  }
  return found;
}

// only an executable called "ffmpeg..." ("ffmpeg", "ffmpeg.exe", "ffmpeg7"...), given as an
// absolute path or as a bare "ffmpeg" / "ffmpeg.exe" looked up on the PATH
function ffmpegExecutable(command) {
  if (typeof command !== 'string' || command === '' || command.indexOf('\0') !== -1) {
    throw new Refused('no FFmpeg path');
  }
  if (/^ffmpeg(\.exe)?$/i.test(command)) {
    const found = whichFFmpeg();
    if (!found.length) {
      throw new Refused('FFmpeg is not on the PATH');
    }
    return found[0];
  }
  const base = path.basename(command);
  if (!/^ffmpeg/i.test(base) || (isWin && !/\.exe$/i.test(base))) {
    throw new Refused('only FFmpeg can be run by this host (got "' + base + '")');
  }
  const file = absolute(command, 'FFmpeg');
  let st;
  try {
    st = fs.statSync(file); // links are fine here (e.g. WinGet "Links", Homebrew)
  }
  catch (e) {
    throw new Refused('FFmpeg not found: ' + file);
  }
  if (!st.isFile()) {
    throw new Refused('FFmpeg path is not a file: ' + file);
  }
  return file;
}

function tail(s) {
  return s.length > MAX_TAIL ? s.slice(-MAX_TAIL) : s;
}

// --- commands -----------------------------------------------------------------

const commands = {
  version() {
    return {code: 0, version: meta.version, name: meta.name, node: process.versions.node};
  },

  spec() {
    const env = {};
    for (const k of ENV_KEYS) {
      if (process.env[k]) {
        env[k] = process.env[k];
      }
    }
    return {
      code: 0,
      version: meta.version,
      platform: process.platform,
      separator: path.sep,
      tmpdir: os.tmpdir(),
      env
    };
  },

  stat(msg) {
    const p = absolute(msg.path, 'path');
    try {
      const s = fs.statSync(p);
      return {code: 0, exists: true, file: s.isFile(), dir: s.isDirectory()};
    }
    catch (e) {
      return {code: 0, exists: false, error2: e.code || e.message};
    }
  },

  dir(msg) {
    const p = absolute(msg.path, 'path');
    const contains = typeof msg.contains === 'string' ? msg.contains : '';
    let files = fs.readdirSync(p);
    if (contains) {
      files = files.filter(n => n.indexOf(contains) !== -1);
    }
    return {code: 0, files: files.slice(0, MAX_FILES), truncated: files.length > MAX_FILES};
  },

  // append the parts to the target (the first part, already on disk), 16 MB at a time,
  // then delete the parts
  join(msg) {
    const target = regularFile(msg.target, MEDIA, 'target');
    const parts = stringArray(msg.parts, 'parts', 10000).map(p => regularFile(p, CHUNK, 'part'));
    if (parts.indexOf(target) !== -1) {
      throw new Refused('a part cannot be the target');
    }
    const buffer = Buffer.alloc(16 * 1024 * 1024);
    const out = fs.openSync(target, 'a');
    try {
      for (const part of parts) {
        const fd = fs.openSync(part, 'r');
        try {
          let n;
          while ((n = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
            let written = 0;
            while (written < n) {
              written += fs.writeSync(out, buffer, written, n - written);
            }
          }
        }
        finally {
          fs.closeSync(fd);
        }
      }
    }
    finally {
      fs.closeSync(out);
    }
    for (const part of parts) {
      try {
        fs.unlinkSync(part);
      }
      catch (e) {}
    }
    return {code: 0, target};
  },

  remove(msg) {
    const errors = [];
    for (const f of stringArray(msg.files, 'files', 100)) {
      try {
        fs.unlinkSync(regularFile(f, MEDIA, 'file'));
      }
      catch (e) {
        errors.push(e.message);
      }
    }
    return errors.length ? {code: 1, error: errors.join('; ')} : {code: 0};
  },

  ffmpeg(msg) {
    const file = ffmpegExecutable(msg.command);
    const args = ffmpegArguments(stringArray(msg.arguments || [], 'arguments', MAX_ARGS));
    return new Promise(resolve => {
      let stdout = '';
      let stderr = '';
      let done = false;
      const finish = r => {
        if (!done) {
          done = true;
          children.delete(sp);
          resolve(r);
        }
      };
      // no shell: the arguments reach FFmpeg as they are
      const sp = spawn(file, args, {windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
      children.add(sp);
      sp.stdout.setEncoding('utf8');
      sp.stderr.setEncoding('utf8');
      sp.stdout.on('data', d => stdout = tail(stdout + d));
      sp.stderr.on('data', d => stderr = tail(stderr + d));
      sp.on('error', e => finish({code: 1007, error: e.message}));
      sp.on('close', (code, signal) => finish({
        code: code === null ? 1 : code,
        signal: signal || undefined,
        stdout,
        stderr
      }));
    });
  },

  'which-ffmpeg'() {
    return {code: 0, files: whichFFmpeg()};
  }
};

async function handle(msg) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
    return {code: -1, error: 'invalid message'};
  }
  const command = Object.prototype.hasOwnProperty.call(commands, msg.cmd) ? commands[msg.cmd] : null;
  if (!command) {
    return {code: -1006, cmd: msg.cmd, error: 'This host does not support the "' + msg.cmd + '" command.'};
  }
  try {
    return await command(msg);
  }
  catch (e) {
    return {code: e instanceof Refused ? -1008 : 1, cmd: msg.cmd, error: e.message};
  }
}

// --- native messaging framing --------------------------------------------------

function frame(obj) {
  let body = Buffer.from(JSON.stringify(obj), 'utf8');
  if (body.length > MAX_REPLY) {
    body = Buffer.from(JSON.stringify({code: -1, error: 'reply too large'}), 'utf8');
  }
  const len = Buffer.alloc(4);
  len.writeUInt32LE(body.length, 0);
  return Buffer.concat([len, body]);
}

// `refusal` (callerRefusal): when set, every message gets it as answer, nothing else is done
function start(input, output, refusal = null) {
  let buf = Buffer.alloc(0);
  let queue = Promise.resolve();

  input.on('data', chunk => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (buf.length < 4) {
        return;
      }
      const len = buf.readUInt32LE(0);
      if (len > MAX_IN) {
        // the stream cannot be resynchronised: answer, then stop
        input.pause();
        output.write(frame({code: -1, error: 'message too large'}), () => process.exit(1));
        return;
      }
      if (buf.length < 4 + len) {
        return;
      }
      const body = buf.subarray(4, 4 + len);
      buf = buf.subarray(4 + len);
      let msg;
      try {
        msg = JSON.parse(body.toString('utf8'));
      }
      catch (e) {
        msg = undefined;
      }
      // one message at a time, replies in order
      queue = queue.then(() => refusal ? {code: -1009, error: refusal} : handle(msg)).then(r => output.write(frame(r)));
    }
  });

  // the browser closed the connection: stop FFmpeg too, then exit
  input.on('end', () => {
    for (const sp of children) {
      try {
        sp.kill();
      }
      catch (e) {}
    }
    process.exit(0);
  });
}

if (require.main === module) {
  start(process.stdin, process.stdout, callerRefusal(process.argv));
}

module.exports = {handle, frame, start, whichFFmpeg, ffmpegArguments, callerRefusal, MEDIA, CHUNK};
