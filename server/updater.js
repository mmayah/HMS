'use strict';
/* updater.js — تحديث البرنامج من جوه البرنامج
   بيتحقق من آخر إصدار على GitHub، بينزّل الملف، بيتحقق من الحجم والبصمة،
   بيعمل نسخة احتياطية من data ومن ملفات البرنامج، وبعدين بيشغّل مساعد صغير
   (apply-update.js) بيستنى البرنامج يقفل، بيستبدل ملفات البرنامج بس، ويفتحه تاني.
   البيانات (data) عمرها ما بتتمسح. */
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { spawn } = require('child_process');


/* ---------- هوية المنتج ----------
   نفس ملفات التحديث بتشتغل مع أكتر من منتج (العيادة، المستشفى…).
   كل منتج بيحط product.json جنب server.js فيه:
   name, tagPrefix, assetPrefix, userAgent, requiredFiles, zipInner
   فأي تعديل هنا لازم يطلع إصدار جديد للمنتجين مع بعض. */
function loadProduct() {
  const f = path.join(__dirname, 'product.json');
  let p = {};
  try { p = JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')); }
  catch (e) { throw new Error('product.json مش موجود أو مش مقروء جنب updater.js — لازم يكون فيه اسم المنتج وإعداداته'); }
  if (!(p.tagPrefix || (Array.isArray(p.tagPrefixes) && p.tagPrefixes.length)) || !p.assetPrefix)
    throw new Error('product.json ناقص: tagPrefix / tagPrefixes / assetPrefix');
  return p;
}
const PRODUCT = loadProduct();
/* HMS updates come from the HMS repo (product.json may override with "repo").
   The old hardcoded salesflow repo would have offered the wrong product.
   NOTE (signing): no offline signing key exists yet, so authenticity rests on
   GitHub TLS + the release asset SHA-256 digest + the stable.txt marker.
   Deferred: detached signature verification once an offline key is provisioned. */
const REPO = String(PRODUCT.repo || 'mmayah/HMS');
const esc_re = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/* 0.36.187: أكتر من بادئة مقبولة للتاج — القديمة (nahhas-server-) والجديدة (v).
   ده اللي خلّى التحديث مايشوفش نسخ 0.36 خالص: product.json كان بيقول nahhas-server-
   وكل النشر بقى بتاج v. البادئتين مقبولين دلوقتي فمفيش نسخة بتضيع في أي اتجاه. */
const PREFIXES = (Array.isArray(PRODUCT.tagPrefixes) && PRODUCT.tagPrefixes.length)
  ? PRODUCT.tagPrefixes.map(String) : [String(PRODUCT.tagPrefix || 'v')];
const TAGRE = new RegExp('^(?:' + PREFIXES.map(esc_re).join('|') + ')(\\d+\\.\\d+\\.\\d+)$');
/* 0.36.187: ريلز ثابت واحد (latest) بيتحدث جواه كل مرة — عشان مفيش ريلز جديد لكل نسخة */
const FIXED_TAG = String(PRODUCT.fixedTag || 'latest');
const FIXED_RE = new RegExp('^' + esc_re(FIXED_TAG) + '$', 'i');
/* اسم الملف ممكن يكون <assetPrefix>1.2.3.zip أو <assetPrefix>1.2.3-full.zip */
const ASSETRE = new RegExp('^' + esc_re(PRODUCT.assetPrefix) + '(\\d+\\.\\d+\\.\\d+)(-full|-app)?\\.zip$');
/* 0.36.188e: مثبّت/نسخة كاملة كـEXE — النسخة المحزومة بتتحدّث بتبديل الملف نفسه */
const SETUPRE = new RegExp('^' + esc_re(PRODUCT.assetPrefix) + '(\\d+\\.\\d+\\.\\d+)-setup\\.exe$', 'i');
/* علامة الاستقرار: ملف اسمه stable.txt في الإصدار، جواه رقم/أرقام النسخ المعتمدة */
const STABLE_ASSET = /^stable\.txt$/i;
/* في حالة الاختبار المحلي بس: عنوان بديل لملف الإصدارات */
const API = process.env.NH_UPDATE_API || ('https://api.github.com/repos/' + REPO + '/releases?per_page=30');

/* كل الملفات المحلية اللي بيتعملها require من ملفات البرنامج (عشان نكشف ملف ناقص قبل التحديث) */
function requiredFiles(root) {
  const need = new Set();
  const seen = new Set();
  function walk(rel) {
    if (seen.has(rel)) return;
    seen.add(rel);
    let txt = '';
    try { txt = fs.readFileSync(path.join(root, rel), 'utf8'); } catch (e) { return; }
    const re = /require\(\s*['"]\.\/([^'"]+)['"]\s*\)/g;
    let m;
    while ((m = re.exec(txt))) {
      const p = m[1];
      const cands = [p, p + '.js', p + '.json', p + '/index.js'];
      const hit = cands.map(c => path.join(root, c)).find(f => { try { return fs.statSync(f).isFile(); } catch (e) { return false; } });
      if (!hit) { need.add(p); continue; }
      const r2 = path.relative(root, hit).split(path.sep).join('/');
      need.add(r2);
      if (/\.js$/i.test(r2)) walk(r2);
    }
  }
  for (const f of (PRODUCT.requiredFiles || ['server.js', 'apply-update.js', 'rollback.js', 'rollback-now.js', 'updater.js'])) {
    if (fs.existsSync(path.join(root, f))) walk(f);
  }
  return need;
}

function vnum(v) { return String(v || '0').split('.').map(x => +x || 0).concat([0, 0, 0]).slice(0, 3); }
function vcmp(a, b) {
  const x = vnum(a), y = vnum(b);
  for (let i = 0; i < 3; i++) { if (x[i] > y[i]) return 1; if (x[i] < y[i]) return -1; }
  return 0;
}

function _redirectOk(from, to) {
  try {
    const a = new URL(from), b = new URL(to, from);
    if (a.protocol === 'https:' && b.protocol !== 'https:') return false;
    return true;
  } catch (_) { return false; }
}
function getJson(url, hops) {
  hops = hops || 0;
  return new Promise((resolve, reject) => {
    const mod = String(url).startsWith('http://') ? http : https;
    const req = mod.get(url, { headers: { 'User-Agent': PRODUCT.userAgent || 'instinct-server', 'Accept': 'application/vnd.github+json' } }, res => {
      if ([301, 302, 307, 308].includes(res.statusCode) && res.headers.location && hops < 5) {
        if (!_redirectOk(url, res.headers.location)) { res.resume(); return reject(new Error('redirect downgrade refused')); }
        res.resume(); return resolve(getJson(res.headers.location, hops + 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
      let b = '';
      res.setEncoding('utf8');
      res.on('data', d => { b += d; if (b.length > 4e6) req.destroy(new Error('too big')); });
      res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(new Error('bad json')); } });
    });
    req.on('error', reject);
    req.setTimeout(20000, () => req.destroy(new Error('timeout')));
  });
}

/* بيقرا ملف نصي صغير (زي stable.txt) من على النت */
function getText(url, hops) {
  hops = hops || 0;
  return new Promise((resolve, reject) => {
    const mod = String(url).startsWith('http://') ? http : https;
    const req = mod.get(url, { headers: { 'User-Agent': PRODUCT.userAgent || 'instinct-server', 'Cache-Control': 'no-cache', 'Pragma': 'no-cache' } }, res => {
      if ([301, 302, 307, 308].includes(res.statusCode) && res.headers.location && hops < 5) {
        if (!_redirectOk(url, res.headers.location)) { res.resume(); return reject(new Error('redirect downgrade refused')); }
        res.resume(); return resolve(getText(res.headers.location, hops + 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
      let b = '';
      res.setEncoding('utf8');
      res.on('data', d => { b += d; if (b.length > 200000) req.destroy(new Error('too big')); });
      res.on('end', () => resolve(b));
    });
    req.on('error', reject);
    req.setTimeout(20000, () => req.destroy(new Error('timeout')));
  });
}

function download(url, dest, expectSize, expectSha, hops) {
  hops = hops || 0;
  return new Promise((resolve, reject) => {
    const mod = String(url).startsWith('http://') ? http : https;
    const part = dest + '.part';
    const req = mod.get(url, { headers: { 'User-Agent': PRODUCT.userAgent || 'instinct-server' } }, res => {
      if ([301, 302, 307, 308].includes(res.statusCode) && res.headers.location && hops < 5) {
        if (!_redirectOk(url, res.headers.location)) { res.resume(); return reject(new Error('redirect downgrade refused')); }
        res.resume(); return resolve(download(res.headers.location, dest, expectSize, expectSha, hops + 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
      const f = fs.createWriteStream(part);
      const h = crypto.createHash('sha256');
      let n = 0;
      res.on('data', d => { n += d.length; h.write(d); if (n > 400 * 1024 * 1024) req.destroy(new Error('too big')); });
      res.pipe(f);
      f.on('finish', () => {
        const sha = h.digest('hex');
        if (expectSize && n !== +expectSize) { try { fs.unlinkSync(part); } catch (_) {} return reject(new Error('size mismatch ' + n + '/' + expectSize)); }
        if (!expectSha || sha !== expectSha) { try { fs.unlinkSync(part); } catch (_) {} return reject(new Error(expectSha ? 'hash mismatch' : 'update has no sha256 digest — refused')); }
        try { fs.renameSync(part, dest); } catch (e) { return reject(e); }
        resolve({ bytes: n, sha });
      });
      f.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(120000, () => req.destroy(new Error('timeout')));
  });
}

/* ---------- فك الضغط (ZIP عادي: stored + deflate) بدون أي برنامج خارجي ---------- */
function unzip(zipFile, outDir) {
  const zlib = require('zlib');
  const buf = fs.readFileSync(zipFile);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 70000); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('zip not valid');
  const count = buf.readUInt16LE(eocd + 10);
  if (count > 20000) throw new Error('zip has too many files');
  let off = buf.readUInt32LE(eocd + 16);
  const files = 0;
  fs.mkdirSync(outDir, { recursive: true });
  let made = 0;
  for (let k = 0; k < count; k++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) break;
    const method = buf.readUInt16LE(off + 10);
    const csize = buf.readUInt32LE(off + 20);
    const usize = buf.readUInt32LE(off + 24);
    const nlen = buf.readUInt16LE(off + 28);
    const elen = buf.readUInt16LE(off + 30);
    const clen = buf.readUInt16LE(off + 32);
    const lho = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nlen).replace(/\\/g, '/');
    off += 46 + nlen + elen + clen;
    if (!name || name.endsWith('/')) continue;
    if (name.includes('..') || name.startsWith('/') || /^[a-zA-Z]:/.test(name)) throw new Error('zip path not allowed: ' + name);
    if (usize > 512 * 1024 * 1024) throw new Error('zip entry too big: ' + name);
    const lnlen = buf.readUInt16LE(lho + 26);
    const lelen = buf.readUInt16LE(lho + 28);
    const start = lho + 30 + lnlen + lelen;
    const raw = buf.subarray(start, start + csize);
    let data;
    if (method === 0) data = raw;
    else if (method === 8) data = zlib.inflateRawSync(raw, { maxOutputLength: 512 * 1024 * 1024 });
    else throw new Error('zip method ' + method);
    if (usize && data.length !== usize) throw new Error('zip size ' + name);
    const dst = path.normalize(path.join(outDir, name));
    const _root = path.normalize(outDir);
    if (dst !== _root && !dst.startsWith(_root + path.sep)) throw new Error('zip path escapes target: ' + name);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(dst, data);
    made++;
  }
  return made;
}

function copyDir(src, dst, skip) {
  skip = skip || [];
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (skip.includes(e.name)) continue;
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    if (e.isDirectory()) copyDir(s, d, skip);
    else if (e.isFile()) fs.copyFileSync(s, d);
  }
}

/* بيقرا رقم النسخة من زيب محلي (package.json جوه الملف) قبل ما نلمس أي حاجة */
function readZipVersion(file) {
  if (!fs.existsSync(file)) throw new Error('الملف مش موجود');
  const tmp = path.join(require('os').tmpdir(), 'nh-check-' + Date.now());
  try {
    const n = unzip(file, tmp);
    if (!n) throw new Error('الملف فاضي أو مش زيب');
    let root = tmp;
    if (!fs.existsSync(path.join(root, 'package.json'))) {
      const subs = fs.readdirSync(tmp, { withFileTypes: true }).filter(e => e.isDirectory());
      const hit = subs.map(e => path.join(tmp, e.name)).find(d => fs.existsSync(path.join(d, 'package.json')));
      if (hit) root = hit;
    }
    const pkgF = path.join(root, 'package.json');
    if (!fs.existsSync(pkgF)) throw new Error('الملف ده مش نسخة برنامج (مفيش package.json)');
    const pkg = JSON.parse(fs.readFileSync(pkgF, 'utf8').replace(/^\uFEFF/, ''));
    if (!fs.existsSync(path.join(root, 'server.js'))) throw new Error('الملف ناقص (server.js مش موجود)');
    if (!fs.existsSync(path.join(root, 'public', 'index.html'))) throw new Error('الملف ناقص (الواجهة مش موجودة)');
    return { ver: String(pkg.version || '0'), size: fs.statSync(file).size };
  } catch (e) {
    if (/zip|الملف/.test(e.message)) throw e;
    throw new Error('الملف تالف أو مش زيب صحيح (' + e.message + ')');
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
  }
}

/* Pick the update asset: packaged exe -> setup exe; engine already installed ->
   the small -app.zip; otherwise the -full.zip. Exported for tests. */
function pickAsset(assets, opts) {
  opts = opts || {};
  const all = assets || [];
  const zips = all.filter(a => ASSETRE.test(String(a.name || '')));
  const fullA = zips.find(a => /-full\.zip$/i.test(String(a.name || '')));
  const appA = zips.find(a => /-app\.zip$/i.test(String(a.name || '')));
  const setupA = all.find(a => SETUPRE.test(String(a.name || '')));
  if (opts.pkg) return setupA || null;
  if (opts.engine && appA) return appA;
  return fullA || appA || zips[0] || null;
}
function makeUpdater(ctx) {
  const { ROOT, DATA, APP_VER, log } = ctx;
  const UPD = path.join(DATA, 'update');
  /* المحرك (node.exe أو node.7z) موجود في فولدر البرنامج؟ */
  const enginePresent = () => { try { return fs.existsSync(path.join(ROOT, 'node.exe')) || fs.existsSync(path.join(ROOT, 'node.7z')); } catch (e) { return false; } };
  let busy = false;
  let last = null;

  /* علامة الاستقرار: الإصدار اللي عليه ملف stable.txt (جواه أرقام النسخ المعتمدة) هو بس اللي بيتعرض.
     المدير هو اللي بيحط العلامة، ومفيش أي إصدار بيتعرض من غيرها. */
  async function stableVers(list) {
    const cands = [];
    for (const r of list) {
      if (!r || r.draft) continue;
      /* علامة الاستقرار بتتحسب لإصدارات المنتج ده بس. المنتجين على نفس الريبو،
         فعلامة المنتج التاني مينفعش تحدد النسخة اللي بتتعرض. */
      const own = TAGRE.exec(String(r.tag_name || ''));
      if (!own) continue;
      const a = (r.assets || []).find(x => STABLE_ASSET.test(String(x.name || '')));
      if (a) cands.push({ r: r, a: a, at: String(r.published_at || ''), ver: own[1] });
    }
    if (!cands.length) return { vers: new Set(), at: '', err: '' };
    cands.sort((x, y) => y.at.localeCompare(x.at));
    /* من الأحدث للأقدم: أول علامة تتقرأ هي المعتمدة. كده لو علامة إصدار لسه
       مرتفعة على CDN أو مش ظاهرة، بنكمّل بالعلامة اللي قبلها بدل ما نقول «مفيش نسخة معتمدة». */
    const errs = [];
    for (const c of cands) {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const base = String(c.a.browser_download_url || '');
          const url = base + (base.indexOf('?') >= 0 ? '&' : '?') + 'cb=' + Date.now() + '-' + attempt;
          const txt = await getText(url);
          const vers = new Set(String(txt).match(/\d+\.\d+\.\d+/g) || []);
          if (vers.size && vers.has(c.ver)) return { vers: vers, at: c.at, err: '', tag: String(c.r.tag_name || '') };
          if (vers.size) { errs.push(String(c.r.tag_name || '') + ': العلامة مش بتاعة نفس الإصدار'); break; }
          errs.push(String(c.r.tag_name || '') + ': فاضي');
          break;
        } catch (e) {
          errs.push(String(c.r.tag_name || '') + ': ' + e.message);
          if (attempt === 0) await new Promise(r2 => setTimeout(r2, 900));
        }
      }
    }
    return { vers: new Set(), at: cands[0].at, err: 'علامة الاستقرار مش مقروءة (' + errs.join(' · ') + ')' };
  }

  /* الريلز الثابت: كل النسخ بتتحط في ريلز واحد اسمه latest.
     النسخة بتتقرا من stable.txt جواه، والملفات لازم تطابق نفس الرقم.
     لو أي حاجة ناقصة أو مش متسقة بيرجع null والمتصل بيكمّل بالطريقة القديمة (ريلز لكل نسخة). */
  async function checkFixed(rel) {
    const assets = rel.assets || [];
    const stA = assets.find(a => STABLE_ASSET.test(String(a.name || '')));
    if (!stA || !stA.browser_download_url) return null;
    const base = String(stA.browser_download_url);
    const txt = await getText(base + (base.indexOf('?') >= 0 ? '&' : '?') + 'cb=' + Date.now());
    const vers = new Set(String(txt).match(/\d+\.\d+\.\d+/g) || []);
    if (!vers.size) return null;
    /* 0.36.99: لو المحرك موجود عند المستخدم نزّل ملف الكود بس بدل الكامل */
    const pick = pickAsset(assets, { engine: enginePresent(), pkg: !!process.pkg });
    if (!pick) return null;
    const m = ASSETRE.exec(String(pick.name || '')) || SETUPRE.exec(String(pick.name || ''));
    const ver = (m && m[1]) || '';
    if (!ver || !vers.has(ver)) return null;
    return {
      current: APP_VER, latest: ver, newer: vcmp(ver, APP_VER) > 0, stable: true,
      url: pick.browser_download_url, size: pick.size,
      kind: /\.exe$/i.test(String(pick.name || '')) ? 'exe' : (/-app\.zip$/i.test(String(pick.name || '')) ? 'app' : 'full'),
      digest: pick.digest ? String(pick.digest).replace(/^sha256:/, '') : '',
      notes: String(rel.body || '').slice(0, 1200), at: rel.published_at || '',
      stableAt: rel.published_at || '', source: 'fixed'
    };
  }

  async function check() {
    const rel = await getJson(API);
    const list = Array.isArray(rel) ? rel : [rel];
    /* 0.36.187: الريلز الثابت الأول، ولو مش موجود أو مش متسق نرجع للطريقة القديمة */
    const fixed = list.find(r => r && !r.draft && FIXED_RE.test(String(r.tag_name || '')));
    if (fixed) {
      try {
        const fo = await checkFixed(fixed);
        if (fo) {
          last = fo;
          log('update check (fixed ' + FIXED_TAG + '):', APP_VER, '->', fo.latest, fo.newer ? 'NEW' : 'same');
          return fo;
        }
        log('fixed release present but unusable -> per-version releases');
      } catch (e) {
        log('fixed release check failed:', e.message, '-> per-version releases');
      }
    }
    const rels = [];
    for (const r of list) {
      if (!r || r.draft) continue;
      const m = TAGRE.exec(String(r.tag_name || ''));
      if (!m) continue;
      const allA = (r.assets || []);
      /* 0.36.99: لو المحرك موجود عند المستخدم نزّل ملف الكود بس (~1.6 ميجا) بدل الكامل (23 ميجا).
         0.36.188e: في النسخة المحزومة (exe) الكود جوّه الملف — التحديث = تبديل الـEXE نفسه. */
      const asset = pickAsset(allA, { engine: enginePresent(), pkg: !!process.pkg });
      rels.push({ ver: m[1], rel: r, asset: asset });
    }
    if (!rels.length) throw new Error('مفيش إصدارات للبرنامج على GitHub (لا ريلز ' + FIXED_TAG + ' ولا ريلز بالتاج ' + PREFIXES.join(' / ') + 'X.Y.Z)');
    const st = await stableVers(list);
    if (!st.vers.size) {
      const out = {
        current: APP_VER, latest: '', newer: false, stable: false,
        reason: st.err || 'مفيش نسخة معتمدة (مستقرة) للتنزيل — المدير لسه معلمش على نسخة جديدة',
        at: st.at || ''
      };
      last = out;
      log('update check: no stable marker -> nothing offered');
      return out;
    }
    const avail = rels.filter(x => x.asset && st.vers.has(x.ver));
    if (!avail.length) {
      const out = {
        current: APP_VER, latest: '', newer: false, stable: true,
        reason: 'النسخ المعتمدة ملقهاش ملف تحديث على GitHub', at: st.at || ''
      };
      last = out;
      log('update check: stable versions without asset');
      return out;
    }
    avail.sort((a, b) => vcmp(b.ver, a.ver));
    const best = avail[0];
    const out = {
      current: APP_VER, latest: best.ver, newer: vcmp(best.ver, APP_VER) > 0, stable: true,
      url: best.asset.browser_download_url, size: best.asset.size,
      kind: /\.exe$/i.test(String(best.asset.name || '')) ? 'exe'
        : (/-app\.zip$/i.test(String(best.asset.name || '')) ? 'app' : 'full'),
      digest: best.asset.digest ? String(best.asset.digest).replace(/^sha256:/, '') : '',
      notes: String(best.rel.body || '').slice(0, 1200), at: best.rel.published_at || '',
      stableAt: st.at || ''
    };
    last = out;
    log('update check:', APP_VER, '->', best.ver, out.newer ? 'NEW' : 'same');
    return out;
  }

  /* apply({port, who, file}) — file = مسار زيب محلي (تحديث من ملف/فلاشة) بدل التنزيل */
  async function apply(opts) {
    opts = opts || {};
    const port = opts.port, who = opts.who, file = opts.file;
    if (busy) throw new Error('فيه تحديث شغال بالفعل');
    busy = true;
    const steps = [];
    try {
      let info;
      if (file) {
        const wantSha = String(opts.sha256 || '').toLowerCase().trim();
        if (!/^[0-9a-f]{64}$/.test(wantSha)) throw new Error('تحديث الملف لازم معاه بصمة SHA-256 من مصدر الإصدار — من غيرها مرفوض');
        const gotSha = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
        if (gotSha !== wantSha) throw new Error('بصمة ملف التحديث مش مطابقة — الملف اترفض');
        /* تحديث من ملف: لازم نعرف رقم نسخة الملف قبل أي حاجة */
        info = readZipVersion(file);
        info.current = APP_VER;
        info.newer = vcmp(info.ver, APP_VER) > 0;
        if (!info.newer) {
          const same = vcmp(info.ver, APP_VER) === 0;
          throw new Error(same ? ('الملف ده نفس النسخة اللي عندك (' + APP_VER + ')')
            : ('الملف ده أقدم من اللي عندك (' + info.ver + ' — انت على ' + APP_VER + ')'));
        }
        info.latest = info.ver;
      } else {
        /* Re-check stable at apply time: a cached check could offer a version
           whose stable marker was withdrawn hours ago. */
        info = await check();
        if (!info.newer) throw new Error('انت على آخر إصدار (' + APP_VER + ')');
        if (!info.url) throw new Error('ملف التحديث مش موجود في الإصدار الجديد');
      }
      fs.mkdirSync(UPD, { recursive: true });

      /* 1) نسخة احتياطية من البيانات قبل أي حاجة */
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const dataBk = path.join(DATA, 'backups', 'pre-update-' + APP_VER + '-' + stamp);
      /* 0.36.227: تحديث ممنوع لو البيانات مش متأكدة — checkpoint للـWAL قبل النسخ،
         وعدّ الصفوف في النسخة الاحتياطية ومقارنتها بالحية، وأي نقص = إلغاء التحديث. */
      const _live = (ctx.dbCounts && ctx.dbCounts()) || null;
      if (ctx.checkpoint) ctx.checkpoint();
      copyDir(DATA, dataBk, ['backups', 'update']);
      if (_live && _live.rows > 0) {
        let _bk = null;
        try {
          const { DatabaseSync } = require('node:sqlite');
          const _d = new DatabaseSync(path.join(dataBk, 'nahhas.db'), { readOnly: true });
          _bk = { rows: _d.prepare('SELECT COUNT(*) c FROM rec').get().c, users: _d.prepare('SELECT COUNT(*) c FROM users').get().c };
          _d.close();
        } catch (e) { _bk = null; }
        if (!_bk || _bk.rows < _live.rows || _bk.users < _live.users)
          throw new Error('التحديث اتلغى: النسخة الاحتياطية قبل التحديث ناقصة (حية ' + _live.rows + ' سجل، احتياطية ' + (_bk ? _bk.rows : 'غير مقروءة') + ') — البيانات زي ما هي، جرّب تاني أو كلّم الدعم');
        steps.push('backup-verified:' + _bk.rows);
      }
      steps.push('backup:' + dataBk);

      /* 2) تجهيز الملف والتحقق */
      const isExeUpd = info.kind === 'exe';
      const zip = path.join(UPD, (PRODUCT.assetPrefix || 'App-') + info.latest + (isExeUpd ? '-setup.exe' : '.zip'));
      if (file) {
        fs.copyFileSync(file, zip);
        const sz = fs.statSync(zip).size;
        steps.push('file:' + sz);
        try { fs.unlinkSync(file); } catch (_) {}
      } else {
        const got = await download(info.url, zip, info.size, info.digest);
        steps.push('download:' + got.bytes);
      }

      /* 2ب) النسخة المحزومة (exe): مفيش فك ضغط ولا ملفات .js — التحديث هو تبديل الـEXE نفسه.
             البرنامج القديم بيفتح نسخة من نفسه بعلامة --apply-exe، وهي اللي بتستنى القديم يقفل،
             تحرّك الاسم القديم جانبًا، تحط الجديد مكانه، وتشغّل الجديد. */
      if (isExeUpd) {
        const logF2 = path.join(UPD, 'apply-log.txt');
        try { fs.writeFileSync(logF2, ''); } catch (_) { }
        const ch = spawn(process.execPath,
          ['--apply-exe', String(process.pid), zip, String(port), logF2, APP_VER, String(info.latest)],
          { cwd: ROOT, detached: true, stdio: 'ignore', windowsHide: true });
        ch.unref();
        steps.push('selfupdate:' + ch.pid);
        try {
          fs.writeFileSync(path.join(UPD, 'last-update.json'), JSON.stringify({ at: new Date().toISOString(), from: APP_VER, to: String(info.latest), dataBk: dataBk, port: port, mode: 'exe' }, null, 2), 'utf8');
        } catch (_) { }
        log('update: exe swap started pid', ch.pid, 'to', info.latest, 'by', who);
        return { ok: true, from: APP_VER, to: info.latest, port, backup: dataBk, helperPid: ch.pid, steps, kind: 'exe' };
      }

      /* 3) فك الضغط في مجلد مؤقت */
      const stage = path.join(UPD, 'stage');
      fs.rmSync(stage, { recursive: true, force: true });
      const n = unzip(zip, stage);
      steps.push('unzip:' + n);
      /* الزيب ممكن يكون جواه فولدر واحد (زي <zipInner>/) */
      let root = stage;
      if (!fs.existsSync(path.join(root, 'package.json'))) {
        const subs = fs.readdirSync(stage, { withFileTypes: true }).filter(e => e.isDirectory());
        const hit = subs.map(e => path.join(stage, e.name)).find(d => fs.existsSync(path.join(d, 'package.json')));
        if (hit) root = hit;
      }
      /* An update zip must never carry data/ — drop it before anything is applied. */
      try { fs.rmSync(path.join(root, 'data'), { recursive: true, force: true }); } catch (_) {}
      const pkgF = path.join(root, 'package.json');
      if (!fs.existsSync(pkgF)) throw new Error('الملف اللي اتنزل مش نسخة برنامج صحيحة');
      const pkg = JSON.parse(fs.readFileSync(pkgF, 'utf8').replace(/^\uFEFF/, ''));
      if (String(pkg.version) !== String(info.latest)) throw new Error('رقم النسخة جوه الملف مش مطابق (' + pkg.version + ')');
      if (!fs.existsSync(path.join(root, 'server.js'))) throw new Error('server.js مش موجود في التحديث');
      if (!fs.existsSync(path.join(root, 'public', 'index.html'))) throw new Error('ملفات الواجهة مش موجودة في التحديث');

      /* 3ب) فحص مبدئي قبل أي تغيير: كل ملف بيعمله require لازم يكون موجود، وكل ملف جافاسكريبت سليم */
      const needFiles = requiredFiles(root);
      const miss = [];
      for (const rel of needFiles) if (!fs.existsSync(path.join(root, rel))) miss.push(rel);
      if (miss.length) throw new Error('التحديث ناقص ملفات: ' + miss.slice(0, 6).join('، '));
      const badJs = [];
      for (const f of fs.readdirSync(root)) {
        if (!/\.js$/i.test(f)) continue;
        /* 0.36.219: windowsHide إجباري — من غيره كل فحص ملف كان بيومض نافذة Node */
        const r = require('child_process').spawnSync(process.execPath, ['--check', path.join(root, f)], { encoding: 'utf8', timeout: 30000, windowsHide: true });
        if (r.status !== 0) badJs.push(f);
      }
      if (badJs.length) throw new Error('ملفات فيها خطأ في التحديث: ' + badJs.join('، '));
      steps.push('preflight:' + needFiles.size);

      /* 4) نسخة احتياطية من ملفات البرنامج الحالية (للرجوع) */
      const progBk = path.join(UPD, 'prog-backup');
      fs.rmSync(progBk, { recursive: true, force: true });
      copyDir(ROOT, progBk, ['data', 'node.exe', 'node.exe.xz', 'node.7z', 'dist']);
      steps.push('progbackup');

      /* 5) مساعد خارجي: يستنى البرنامج يقفل، يستبدل، يفتح تاني */
      const helper = path.join(ROOT, 'apply-update.js');
      if (!fs.existsSync(helper)) throw new Error('مساعد التحديث مش موجود (apply-update.js)');
      const logF = path.join(UPD, 'apply-log.txt');
      try { fs.writeFileSync(logF, ''); } catch (_) {}
      const args = [helper, String(process.pid), ROOT, root, progBk, String(port), logF, APP_VER, String(info.latest)];
      const ch = spawn(process.execPath, args, { cwd: ROOT, detached: true, stdio: 'ignore', windowsHide: true });
      ch.unref();
      steps.push('helper:' + ch.pid);
      /* ملف صغير للرجوع اليدوي من غير البرنامج (rollback.cmd) */
      try {
        fs.writeFileSync(path.join(UPD, 'last-update.json'), JSON.stringify({ at: new Date().toISOString(), from: APP_VER, to: String(info.latest), progBk: progBk, dataBk: dataBk, port: port }, null, 2), 'utf8');
      } catch (_) {}
      /* نسجل النسخة السابقة + نسخة بياناتها عشان زرار «رجوع للنسخة السابقة» */
      try {
        if (ctx.metaSet) ctx.metaSet('updRollback', { at: new Date().toISOString(), from: APP_VER, to: info.latest, progBk: progBk, dataBk: dataBk, by: who });
      } catch (_) {}
      log('update: helper started pid', ch.pid, 'to', info.latest, 'by', who);
      return { ok: true, from: APP_VER, to: info.latest, port, backup: dataBk, helperPid: ch.pid, steps, kind: file ? 'file' : 'net' };
    } catch (e) {
      busy = false;
      log('update failed:', e.message);
      throw e;
    }
  }

  /* رجوع للنسخة السابقة: بيستنى البرنامج يقفل، بياخد نسخة أمان من البيانات الحالية،
     بيرجّع بيانات ما قبل التحديث، بيرجّع ملفات البرنامج القديمة، ويفتح البرنامج تاني. */
  async function rollback(opts) {
    opts = opts || {};
    const rec = ctx.metaGet ? ctx.metaGet('updRollback') : null;
    if (!rec || !rec.progBk || !rec.dataBk) throw new Error('مفيش نسخة سابقة مسجلة للرجوع');
    if (!fs.existsSync(rec.progBk)) throw new Error('ملفات النسخة السابقة مش موجودة');
    if (!fs.existsSync(rec.dataBk)) throw new Error('نسخة بيانات ما قبل التحديث مش موجودة');
    if (busy) throw new Error('فيه تحديث شغال بالفعل');
    busy = true;
    try {
      const helper = path.join(ROOT, 'rollback.js');
      if (!fs.existsSync(helper)) throw new Error('مساعد الرجوع مش موجود (rollback.js)');
      const logF = path.join(UPD, 'rollback-log.txt');
      try { fs.writeFileSync(logF, ''); } catch (_) {}
      const jobF = path.join(UPD, 'rollback-job.json');
      const job = { pid: process.pid, root: ROOT, data: DATA, progBk: rec.progBk, dataBk: rec.dataBk,
        port: opts.port || 0, log: logF, from: APP_VER, to: String(rec.from || ''), at: new Date().toISOString() };
      fs.writeFileSync(jobF, JSON.stringify(job, null, 2), 'utf8');
      const args = [helper, jobF];
      const ch = spawn(process.execPath, args, { cwd: ROOT, detached: true, stdio: 'ignore', windowsHide: true });
      ch.unref();
      log('rollback: helper started pid', ch.pid, 'to', rec.from, 'by', opts.who);
      return { ok: true, from: APP_VER, to: String(rec.from || ''), port: opts.port || 0, backup: rec.dataBk, helperPid: ch.pid, kind: 'rollback' };
    } catch (e) {
      busy = false;
      log('rollback failed:', e.message);
      throw e;
    }
  }

  return { check, apply, rollback, isBusy: () => busy, UPD };
}

module.exports = { makeUpdater, vcmp, unzip, readZipVersion, pickAsset, REPO };
