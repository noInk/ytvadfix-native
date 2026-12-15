/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Checks an installed host the way Firefox reaches it: reads the manifest,
 * checks its name and allowed extension, starts its "path" and sends
 * {cmd: 'version'}. Exit code 0 when the host answers.
 *
 *   node tools/call-host.js <manifest.json>
 */
'use strict';

const fs = require('fs');
const {spawn} = require('child_process');
const meta = require('../src/meta.json');

const file = process.argv[2];
const m = JSON.parse(fs.readFileSync(file, 'utf8'));
const fail = s => {
  console.error('FAIL: ' + s);
  process.exit(1);
};
if (m.name !== meta.name) {
  fail('manifest name ' + m.name);
}
if (JSON.stringify(m.allowed_extensions) !== JSON.stringify(meta.allowed_extensions)) {
  fail('allowed_extensions ' + JSON.stringify(m.allowed_extensions));
}
// Node.js does not start .bat files without cmd.exe (Firefox does)
const p = /\.bat$/i.test(m.path) ?
  spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', '"' + m.path + '"'], {windowsVerbatimArguments: true}) :
  spawn(m.path);
const timer = setTimeout(() => fail('no answer from ' + m.path), 20000);
let buf = Buffer.alloc(0);
p.on('error', e => fail(e.message));
p.stderr.on('data', d => process.stderr.write(d));
p.stdout.on('data', d => {
  buf = Buffer.concat([buf, d]);
  if (buf.length >= 4 && buf.length >= 4 + buf.readUInt32LE(0)) {
    clearTimeout(timer);
    const r = JSON.parse(buf.subarray(4, 4 + buf.readUInt32LE(0)).toString('utf8'));
    p.stdin.end();
    if (r.code !== 0 || r.name !== meta.name) {
      fail(JSON.stringify(r));
    }
    console.log('OK: ' + m.path + ' -> ' + JSON.stringify(r));
  }
});
const body = Buffer.from(JSON.stringify({cmd: 'version'}));
const len = Buffer.alloc(4);
len.writeUInt32LE(body.length, 0);
p.stdin.write(Buffer.concat([len, body]));
