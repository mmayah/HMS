#!/usr/bin/env node
/* Port identity: old salesflow server on the port must NOT be reused;
   HMS falls back. Same HMS instance (same data folder) IS reused. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, '..', 'server.js');
let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('✔ ' + name); }
  else { fail++; console.log('✖ ' + name + (extra ? ' — ' + extra : '')); }
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function hello(port) {
  try {
    const r = await fetch('http://127.0.0.1:' + port + '/api/hello');
    return await r.json();
  } catch (_) { return null; }
}
function startHms(data, port) {
  const child = spawn(process.execPath, [SERVER, '--no-open', '--port=' + port], {
    env: Object.assign({}, process.env, { NH_DATA_DIR: data, NH_HOST: '127.0.0.1' }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let out = '';
  child.stdout.on('data', d => { out += d; });
  child.stderr.on('data', d => { out += d; });
  return { child, out: () => out };
}
const exited = (child, ms) => new Promise(res => {
  let done = false;
  child.once('exit', code => { if (!done) { done = true; res(code); } });
  setTimeout(() => { if (!done) { done = true; res(null); } }, ms);
});
async function waitHms(ports, ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < (ms || 15000)) {
    for (const p of ports) {
      const h = await hello(p);
      if (h && h.hms === true) return { port: p, hello: h };
    }
    await sleep(250);
  }
  return null;
}
const FALLBACKS = [8081, 8082, 8085, 8083, 8084, 8086, 8087, 8088, 8089, 8090];

/* 1) Old salesflow occupant (hello without hms marker) -> fallback */
{
  const port = 19080 + Math.floor(Math.random() * 400);
  const old = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ app: 'nahhas-server', ver: '0.36.201', ok: true }));
  });
  await new Promise(r => old.listen(port, '127.0.0.1', r));
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'hms-old-'));
  const srv = startHms(data, port);
  const found = await waitHms(FALLBACKS);
  ok('old salesflow occupant: HMS falls back to another port', !!found && found.port !== port,
    found ? ('port ' + found.port) : srv.out().slice(-400));
  ok('hello carries hms marker + instance', !!(found && found.hello.hms === true && found.hello.instance));
  const stillOld = await hello(port);
  ok('old server untouched on its port', !!(stillOld && !stillOld.hms));
  srv.child.kill('SIGTERM');
  await exited(srv.child, 3000);
  old.close();
}

/* 2) Same HMS instance restarted -> reuse, exit 0, no second copy */
{
  const port = 19580 + Math.floor(Math.random() * 400);
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'hms-same-'));
  const first = startHms(data, port);
  const found = await waitHms([port]);
  ok('first HMS start serves hello with instance', !!(found && found.hello.instance));
  const second = startHms(data, port);
  const code = await exited(second.child, 15000);
  ok('same instance second start reuses and exits 0', code === 0, 'code=' + code + ' ' + second.out().slice(-300));
  const h = await hello(port);
  ok('original instance still serving after reuse', !!(h && found && h.instance === found.hello.instance));
  first.child.kill('SIGTERM');
  await exited(first.child, 3000);
}

/* 3) Different HMS copy (other data folder, same version) -> fallback, not reuse */
{
  const port = 20080 + Math.floor(Math.random() * 400);
  const dataA = fs.mkdtempSync(path.join(os.tmpdir(), 'hms-a-'));
  const dataB = fs.mkdtempSync(path.join(os.tmpdir(), 'hms-b-'));
  const a = startHms(dataA, port);
  const fa = await waitHms([port]);
  const b = startHms(dataB, port);
  const fb = await waitHms(FALLBACKS);
  ok('different HMS copy falls back instead of reusing', !!(fa && fb && fb.hello.instance !== fa.hello.instance),
    fb ? ('port ' + fb.port) : b.out().slice(-400));
  a.child.kill('SIGTERM'); b.child.kill('SIGTERM');
  await exited(a.child, 3000); await exited(b.child, 3000);
}

console.log('\nport-identity: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
