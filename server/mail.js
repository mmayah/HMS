/* mail.js — إرسال إيميل بالنسخة اليومية عن طريق SMTP مباشرة (من غير أي مكتبات خارجية).
   بيشتغل مع جيميل: بورت 465 (SSL) أو 587 (STARTTLS) + App Password. */
'use strict';
const net = require('net');
const tls = require('tls');
const os = require('os');
const crypto = require('crypto');

function b64(s) { return Buffer.from(String(s), 'utf8').toString('base64'); }
function chunk76(buf) {
  const s = buf.toString('base64');
  const out = [];
  for (let i = 0; i < s.length; i += 76) out.push(s.slice(i, i + 76));
  return out.join('\r\n');
}

/* ---------- اتصال SMTP بسيط ---------- */
function makeConn(sock) {
  let buf = '';
  const waiters = [];
  const done = [];
  sock.setEncoding('utf8');
  sock.on('data', (d) => {
    buf += d;
    let idx;
    while ((idx = buf.indexOf('\r\n')) >= 0) {
      const line = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      done.push(line);
      flush();
    }
  });
  function flush() {
    while (waiters.length) {
      const w = waiters[0];
      const lines = [];
      let complete = false;
      for (let i = 0; i < done.length; i++) {
        const l = done[i];
        lines.push(l);
        if (/^\d{3} /.test(l)) { complete = true; done.splice(0, i + 1); break; }
        if (!/^\d{3}-/.test(l)) { done.splice(0, i + 1); complete = true; break; }
      }
      if (!complete) return;
      waiters.shift();
      const code = parseInt(lines[lines.length - 1].slice(0, 3), 10);
      w.resolve({ code: code, lines: lines });
    }
  }
  sock.on('error', (e) => { while (waiters.length) waiters.shift().reject(e); });
  sock.on('close', () => { while (waiters.length) waiters.shift().reject(new Error('connection closed')); });
  return {
    sock: sock,
    read: (ms) => new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('SMTP timeout')), ms || 30000);
      waiters.push({ resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (e) => { clearTimeout(t); reject(e); } });
      flush();
    }),
    write: (s) => sock.write(s),
    close: () => { try { sock.end(); } catch (_) {} try { sock.destroy(); } catch (_) {} }
  };
}

function connect(host, port, secure, ms) {
  return new Promise((resolve, reject) => {
    const opts = { host: host, port: port, servername: host };
    const sock = secure ? tls.connect(opts, () => resolve(sock)) : net.connect(opts, () => resolve(sock));
    /* 0.36.101: مؤقّت الاتصال بيتقفل أول ما نوصل — كان بيفضل شغال بعد ما الرسالة تتقبل،
       فيقطع الاتصال بعد 25 ثانية ويكتب «فشل» والرسالة تكون وصلت خلاص. */
    sock.setTimeout(ms || 30000, () => { try { sock.destroy(new Error('connect timeout')); } catch (_) {} });
    sock.once('connect', () => { try { sock.setTimeout(0); } catch (_) {} });
    sock.once('secureConnect', () => { try { sock.setTimeout(0); } catch (_) {} });
    sock.once('error', reject);
  });
}

function upgradeTls(sock, host) {
  return new Promise((resolve, reject) => {
    const s = tls.connect({ socket: sock, servername: host }, () => resolve(s));
    s.once('error', reject);
  });
}

function dotStuff(body) {
  return body.split('\r\n').map((l) => (l.charAt(0) === '.' ? '.' + l : l)).join('\r\n');
}

/* ---------- بناء الرسالة ---------- */
/* CRLF/header injection guard: every value that lands in a header or an SMTP
   command is validated before a socket is opened. */
const _noCrlf = v => !/[\r\n]/.test(String(v == null ? '' : v));
const _emailOk = v => _noCrlf(v) && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(String(v || '').trim());
function buildMessage(o) {
  if (!_emailOk(o.from) || !_noCrlf(o.subject) || !_noCrlf(o.fromName || '')) throw new Error('invalid mail header');
  for (const rc of String(o.to || '').split(/[,;]/)) if (rc.trim() && !_emailOk(rc.trim())) throw new Error('invalid recipient');
  for (const a of (o.attachments || [])) {
    if (!_noCrlf(a.filename) || /["\\]/.test(String(a.filename || ''))) throw new Error('invalid attachment filename');
  }
  const bnd = 'nh_' + crypto.randomBytes(10).toString('hex');
  const fromName = o.fromName || 'El-Nahas Server';
  const head = [
    'From: =?UTF-8?B?' + b64(fromName) + '?= <' + o.from + '>',
    'To: <' + o.to + '>',
    'Subject: =?UTF-8?B?' + b64(o.subject) + '?=',
    'Date: ' + new Date().toUTCString(),
    'MIME-Version: 1.0',
    'Message-ID: <' + crypto.randomBytes(12).toString('hex') + '@' + (String(o.from).split('@')[1] || 'localhost') + '>',
    'X-Mailer: El-Nahas-Server',
    'Content-Type: multipart/mixed; boundary="' + bnd + '"',
    '',
    '--' + bnd,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    chunk76(Buffer.from(String(o.text || ''), 'utf8'))
  ];
  for (const a of (o.attachments || [])) {
    head.push('--' + bnd);
    head.push('Content-Type: application/octet-stream; name="' + a.filename + '"');
    head.push('Content-Transfer-Encoding: base64');
    head.push('Content-Disposition: attachment; filename="' + a.filename + '"');
    head.push('');
    head.push(chunk76(a.data));
  }
  head.push('--' + bnd + '--');
  head.push('');
  return head.join('\r\n');
}

/* ---------- الإرسال ---------- */
async function sendMail(cfg, msg) {
  let accepted = false;
  const host = String(cfg.host || 'smtp.gmail.com').trim();
  const port = +cfg.port || 465;
  const secure = port === 465 || cfg.secure === true;
  const user = String(cfg.user || '').trim();
  const pass = String(cfg.pass || '');
  if (!user || !pass) return { ok: false, err: 'missing username or app password' };
  if (!msg.to) return { ok: false, err: 'missing recipient' };
  if (!_noCrlf(host) || /\s/.test(host) || !_emailOk(user) || !_noCrlf(msg.subject || '') || !_noCrlf(cfg.fromName || ''))
    return { ok: false, err: 'invalid mail settings (CRLF/header injection refused)' };
  for (const rc of String(msg.to).split(/[,;]/)) {
    if (rc.trim() && !_emailOk(rc.trim())) return { ok: false, err: 'invalid recipient: ' + rc.trim().slice(0, 60) };
  }
  let sock = null, c = null;
  try {
    sock = await connect(host, port, secure, 25000);
    c = makeConn(sock);
    let r = await c.read(25000);
    if (r.code !== 220) throw new Error('greeting: ' + r.lines.join(' '));

    const _ehlo = String(os.hostname() || 'nahhas').replace(/[^A-Za-z0-9._-]/g, '') || 'nahhas';
    c.write('EHLO ' + _ehlo + '\r\n');
    r = await c.read();
    let caps = r.lines.join('\n').toUpperCase();

    if (!secure) {
      if (!/STARTTLS/.test(caps)) throw new Error('server has no STARTTLS on port ' + port + ' - use 465');
      c.write('STARTTLS\r\n');
      r = await c.read();
      if (r.code !== 220) throw new Error('STARTTLS refused: ' + r.lines.join(' '));
      const plain = c.sock;
      sock = await upgradeTls(plain, host);
      c = makeConn(sock);
      c.write('EHLO ' + _ehlo + '\r\n');
      r = await c.read();
      caps = r.lines.join('\n').toUpperCase();
    }

    // تسجيل الدخول
    c.write('AUTH LOGIN\r\n');
    r = await c.read();
    if (r.code === 334) {
      c.write(b64(user) + '\r\n');
      r = await c.read();
      if (r.code !== 334) throw new Error('auth user: ' + r.lines.join(' '));
      c.write(b64(pass) + '\r\n');
      r = await c.read();
      if (r.code !== 235) throw new Error('login failed: ' + r.lines.join(' '));
    } else {
      c.write('AUTH PLAIN ' + b64('\u0000' + user + '\u0000' + pass) + '\r\n');
      r = await c.read();
      if (r.code !== 235) throw new Error('login failed: ' + r.lines.join(' '));
    }

    c.write('MAIL FROM:<' + user + '>\r\n');
    r = await c.read();
    if (r.code !== 250) throw new Error('MAIL FROM: ' + r.lines.join(' '));

    const rcpts = String(msg.to).split(/[,;]/).map((x) => x.trim()).filter(Boolean);
    for (const rc of rcpts) {
      c.write('RCPT TO:<' + rc + '>\r\n');
      r = await c.read();
      if (r.code !== 250 && r.code !== 251) throw new Error('RCPT ' + rc + ': ' + r.lines.join(' '));
    }

    c.write('DATA\r\n');
    r = await c.read();
    if (r.code !== 354) throw new Error('DATA: ' + r.lines.join(' '));

    const raw = buildMessage({
      from: user, fromName: cfg.fromName, to: rcpts.join(', '), subject: msg.subject,
      text: msg.text, attachments: msg.attachments
    });
    c.write(dotStuff(raw) + '\r\n.\r\n');
    r = await c.read(120000);
    if (r.code !== 250) throw new Error('rejected: ' + r.lines.join(' '));
    accepted = true;                      /* السيرفر قبل الرسالة — أي حاجة بعد كده مش فشل إرسال */
    try { c.write('QUIT\r\n'); } catch (_) {}
    try { c.close(); } catch (_) {}
    return { ok: true, accepted: true };
  } catch (e) {
    try { if (c) c.close(); } catch (_) {}
    if (accepted) return { ok: true, accepted: true, warn: 'sent-without-quit' };
    return { ok: false, accepted: false, err: e.message || String(e) };
  }
}

module.exports = { sendMail: sendMail, buildMessage: buildMessage };
