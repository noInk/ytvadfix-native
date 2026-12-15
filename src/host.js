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
    const args = stringArray(msg.arguments || [], 'arguments', MAX_ARGS);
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

function start(input, output) {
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
      queue = queue.then(() => handle(msg)).then(r => output.write(frame(r)));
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
  start(process.stdin, process.stdout);
}

module.exports = {handle, frame, start, whichFFmpeg, MEDIA, CHUNK};
