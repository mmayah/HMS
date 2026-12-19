/* net.js — طبقة الاتصال بالسيرفر (نسخة المستشفى بالسيرفر)
   بتحمّل قبل app.js وبتدي البرنامج: قراءة البيانات من السيرفر، حفظ بتأكيد من السيرفر،
   وحالة اتصال واضحة. مفيش أي نسخة من بيانات المرضى على الجهاز. */
(function () {
  'use strict';
  var TK = 'nh.tk', DEVK = 'nh.dev', SKEY = 'nahhas.session';
  var S = null, USERS = { ver: 1, users: [] }, VER = 0, SLOT = 0, NEEDSETUP = false, DEVREADY = false, HELLOUSERS = 0;
  var LAN = [], SPORT = 0;
  var TOKEN = localStorage.getItem(TK) || '';
  var BASE = new Map(), MB = { cfg: 'null', govs: 'null', ids: 'null' };
  /* 0.36.196: SBASE = نسخة السجل وقت آخر تأكيد من السيرفر (بمثابة «اللي المستخدم شافه»)
     ومش بتتحدث مع السحب في الخلفية — بيها نعرف الحقول اللي المستخدم عدّلها بنفسه فعلًا */
  var SBASE = new Map();
  /* 0.34.0: المجموعات اللي السيرفر بعتها في الجلسة دي. أي مجموعة مش هنا ممنوع نحذف منها — */
  /* كده مستخدم مش من حقه يشوف مجموعة مستحيل يمسحها، ومفيش مسح بالغلط لو السيرفر رجّع بيانات أقل. */
  var SEEN = {};
  var sending = false, frozen = null, failN = 0, mode = 'boot', lastOkAt = 0;
  var SAVE_DIRTY = false; /* 0.36.234: علم حفظ بدل مسح كل السجلات في hasPending مع كل poll */
  var saveT = null, retryT = null, pollT = null, booted = false;
  /* مؤشر المزامنة التفاضلية: آخر seq شفناه من السيرفر + epoch/sig للتحقق.
     المؤشر ما بيتحركش غير بسحب (delta/full/bootstrap) — الحفظ لوحده ما بيقدّمهوش. */
  var SEQ = null, EPOCH = null, SIG = null;
  var GEN = 0;              /* بيزيد مع الخروج/تبديل المستخدم — أي رد سحب قديم بيترمي */
  var pullBusy = null, pullQueued = null, pullQueuedMode = null, pullReqN = 0;
  /* 0.36.232 stability/lazy: heavy history does NOT load at login at all.
     DEFERRED = lazy collections not yet loaded (only today's slice present).
     A page loads its collections on open via NH.ensure(). While lazy:
     new/edited known rows may save, deletes are suppressed (partial view
     can never delete unseen history). */
  var DEFERRED = new Set(), LOADING = false, LOADP = null, LOADPCT = 0, LOADCOLL = '';
  var LAZY_COUNTS = {}, ENSURE_P = {};
  var pullFailN = 0, pullRetryT = null, nextPullAt = 0, verBusy = null, pollFailN = 0, nextPollAt = 0, lastFocusCheck = 0;

  /* ---------- أدوات ---------- */
  var ARRS = ['patients', 'appts', 'invoices', 'pays', 'items', 'moves', 'expenses', 'closings', 'clinics', 'doctors', 'orCats', 'orOps', 'docRates', 'docPays', 'docSettles', 'services', 'govs', 'departments', 'ors', 'beds', 'admissions', 'er', 'surgeries', 'orders', 'suppliers', 'purchases', 'purInv', 'poRecvs', 'maintOrders', 'rfqs', 'rfqQuotes', 'preqs', 'supPays', 'employees', 'att', 'payrolls', 'payers', 'compPays', 'advances', 'accounts', 'banks', 'jrnl', 'labTests', 'claims', 'rxs', 'returns', 'leaves', 'ot', 'pen', 'units', 'empDocs', 'audit', 'costCenters', 'expCats', 'counts', 'custody', 'periods', 'refunds', 'insPays', 'apprReq', 'prepays', 'assets', 'assetCounts', 'disposals', 'locations', 'honor', 'petty', 'pettyTx', 'quality', 'shiftAssign', 'shiftSwap', 'attPunch', 'auths', 'charges', 'allergies', 'medHist', 'dxs', 'plans', 'consents', 'incidents', 'chatGroups', 'msgs', 'instrs', 'mktItems', 'mktTasks', 'ctTerms', 'ctTypes', 'subs', 'mealTpl', 'meals', 'soap', 'shareholders', 'shAcc', 'shDiv', 'shareTx', 'bmMembers', 'bmMeetings', 'bmActs', 'jobDesc', 'nursingCalls', 'shifts', 'eiDocs', 'maintenance', 'calibration', 'incubators', 'morgue', 'ambulance', 'infection', 'waLog', 'shiftHandovers', 'bloodUnits', 'bloodIssues', 'cssdCycles', 'transportReqs', 'safetyEvents'];  /* نفس قايمة ARR في app.js — لو زادت مجموعة هناك لازم تزيد هنا */
  function colls() { try { return ARR; } catch (e) { return ARRS; } }
  var WRITABLE;   /* 0.36.130: من /api/state — undefined = لسه ما وصلتش (مفيش إرسال)، null = مدير (كل حاجة) */
  function uid() { var a = new Uint8Array(16); crypto.getRandomValues(a); return Array.from(a).map(function (x) { return x.toString(16).padStart(2, '0'); }).join('') + Date.now().toString(36); }
  function hhmm() { var d = new Date(); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function timeout(ms) { var c = new AbortController(); setTimeout(function () { c.abort(); }, ms); return c; }
  async function req(url, opt) {
    opt = opt || {};
    var h = opt.headers || {};
    if (TOKEN) h['Authorization'] = 'Bearer ' + TOKEN;
    try { var _dfp = localStorage.getItem('nahhas.dev.fp') || ''; if (_dfp) h['x-nh-dev'] = _dfp; } catch (e) {}
    if (opt.body) h['Content-Type'] = 'application/json';
    var r = await fetch(url, { method: opt.method || 'GET', headers: h, body: opt.body, cache: 'no-store', signal: timeout(opt.timeout || 20000).signal });
    var j = null; try { j = await r.json(); } catch (e) {}
    if (!r.ok) { var er = new Error((j && (j.msg || j.error)) || ('HTTP ' + r.status)); er.status = r.status; er.body = j; throw er; }
    return j || {};
  }

  /* ---------- شريط الحالة ---------- */
  function css() {
    if (document.getElementById('nh-css')) return;
    var s = document.createElement('style'); s.id = 'nh-css';
    s.textContent = [
      '#nh-bar{position:fixed;inset-inline:0;bottom:0;z-index:99999;display:flex;align-items:center;gap:10px;',
      '@media print{#nh-bar{display:none!important}}',
      'padding:6px 14px;font:600 13px/1.5 Cairo,system-ui,Tahoma,Arial,sans-serif;direction:rtl;',
      'box-shadow:0 -2px 10px rgba(0,0,0,.12);transition:background .2s}',
      '#nh-bar .nh-dot{width:9px;height:9px;border-radius:50%;background:#fff;flex:0 0 auto}',
      '#nh-bar .nh-txt{flex:1 1 auto}',
      '#nh-bar .nh-addr{opacity:.85;font-weight:600;white-space:nowrap}',
      '#nh-bar .nh-btn{background:rgba(255,255,255,.22);color:#fff;border:0;border-radius:6px;padding:3px 10px;',
      'font:inherit;cursor:pointer;display:none}',
      '#nh-bar.nh-bad{background:#B42318;color:#fff}#nh-bar.nh-bad .nh-btn{display:inline-block}',
      '#nh-bar.nh-ok{background:#1F7A3F;color:#fff}',
      '#nh-bar.nh-work{background:#2C58B7;color:#fff}',
      '#nh-bar.nh-boot{background:#5a6478;color:#fff}',
      '#nh-bar.nh-idle{background:#5a6478;color:#fff}',
      'body{padding-bottom:34px!important}',
      '@media print{#nh-bar{display:none!important}body{padding-bottom:0!important}}',
      '.nh-gate{max-width:560px;margin:12vh auto;padding:28px;border-radius:14px;background:#fff;',
      'box-shadow:0 10px 30px rgba(0,0,0,.12);font:600 15px/1.9 Cairo,system-ui,Tahoma,Arial,sans-serif;',
      'direction:rtl;text-align:center;color:#1c2333}',
      '.nh-gate h2{margin:0 0 6px;font-size:20px;color:#B42318}',
      '.nh-gate code{background:#eef2f9;padding:3px 8px;border-radius:6px;direction:ltr;display:inline-block}',
      '.nh-gate button{margin-top:14px;background:#2C58B7;color:#fff;border:0;border-radius:8px;padding:10px 22px;font:inherit;cursor:pointer}'
    ].join('');
    document.head.appendChild(s);
  }
  function bar() {
    var d = document.getElementById('nh-bar');
    if (d) return d;
    d = document.createElement('div'); d.id = 'nh-bar'; d.className = 'nh-boot';
    d.innerHTML = '<span class="nh-dot"></span><span class="nh-txt">بيدور على السيرفر…</span>' +
      '<button class="nh-btn" onclick="nhRetry()">حاول تاني</button>' +
      '<span class="nh-addr">' + esc2(location.host || '') + '</span>';
    document.body.appendChild(d);
    return d;
  }
  function setBar(kind, txt) {
    mode = kind;
    var d = bar();
    d.className = 'nh-' + kind;
    d.style.display = '';
    var t = d.querySelector('.nh-txt'); if (t) t.textContent = txt;
  }
  /* 0.36.97: قبل تسجيل الدخول مفيش «انقطاع» — الشريط بيتخفي بدل ما يخض الموظف */
  function hideBar() { try { mode = 'idle'; var d = bar(); d.className = 'nh-idle'; d.style.display = 'none'; } catch (e) {} }
  /* 0.36.229: شريط تقدم تحميل ظاهر دايمًا فوق — نسبة + المرحلة الحالية */
  var COLL_AR={patients:'المرضى',appts:'المواعيد',admissions:'التنويم',er:'الطوارئ',surgeries:'العمليات',invoices:'الفواتير',pays:'المدفوعات',orders:'طلبات المعمل والأشعة',rxs:'الروشتات',moves:'حركات المخزون',expenses:'المصروفات',charges:'الخدمات',claims:'المطالبات',att:'الحضور',attPunch:'البصمات',eiDocs:'الفواتير الإلكترونية',audit:'سجل التدقيق'};
  function prog(pct,stage){
    css();
    var d=document.getElementById('nh-prog');
    if(!d){d=document.createElement('div');d.id='nh-prog';
      d.style.cssText='position:fixed;top:0;inset-inline:0;z-index:100000;background:#0b2a5b;color:#fff;padding:8px 14px;font:700 14px/1.6 Cairo,system-ui,Tahoma,Arial,sans-serif;direction:rtl;box-shadow:0 2px 10px rgba(0,0,0,.25)';
      d.innerHTML='<div id=nh-prog-txt></div><div style="height:10px;background:rgba(255,255,255,.25);border-radius:6px;overflow:hidden;margin-top:4px"><div id=nh-prog-fill style="height:100%;width:0;background:#22c55e;transition:width .2s"></div></div>';
      document.body.appendChild(d)}
    d.style.display='';
    var t=document.getElementById('nh-prog-txt'),f=document.getElementById('nh-prog-fill');
    if(t)t.textContent='بيحمّل البيانات… '+pct+'%'+(stage?' — '+stage:'');
    if(f)f.style.width=pct+'%';
    if(pct>=100)setTimeout(function(){try{d.style.display='none'}catch(e){}},1200);
  }
  /* 0.36.229: كاش الجهاز IndexedDB — الفتح اللي بعد كده من الكاش + دلتا بس */
  function idb(){return new Promise(function(res,rej){
    var rq=indexedDB.open('hms-device-cache',1);
    rq.onupgradeneeded=function(){rq.result.createObjectStore('kv')};
    rq.onsuccess=function(){res(rq.result)};rq.onerror=function(){rej(rq.error)}})}
  async function cachePut(key,val){try{var db=await idb();
    await new Promise(function(res,rej){var tx=db.transaction('kv','readwrite');tx.objectStore('kv').put(val,key);tx.oncomplete=res;tx.onerror=function(){rej(tx.error)}});
    db.close()}catch(e){}}
  async function cacheGet(key){try{var db=await idb();
    var v=await new Promise(function(res,rej){var rq=db.transaction('kv').objectStore('kv').get(key);rq.onsuccess=function(){res(rq.result)};rq.onerror=function(){rej(rq.error)}});
    db.close();return v}catch(e){return null}}
  function cacheKey(){try{var u=(JSON.parse(localStorage.getItem(SKEY)||'{}').u)||'';
    return location.origin+'|'+u}catch(e){return location.origin}}
  var CACHE_SAVED={};
  async function cacheSave(){
    if(!S)return;
    try{
      var _HEAVYC=['patients','appts','admissions','er','surgeries','invoices','pays','orders','rxs','moves','expenses','charges','claims','att','attPunch','eiDocs','audit'];
      var plan=colls().filter(function(c){return _HEAVYC.indexOf(c)<0&&Array.isArray(S[c])&&S[c].length}); /* 0.36.235: الكاش للخفيف بس — الثقيل ما يتخزنش ولا يتفك على الجهاز */
      var rest={};Object.keys(S).forEach(function(k){if(colls().indexOf(k)<0&&k.charAt(0)!=='_')rest[k]=S[k]});
      var meta={seq:SEQ,epoch:EPOCH,sig:SIG,ver:VER,users:USERS,writable:WRITABLE,at:Date.now(),
        colls:plan,lazy:[...DEFERRED],seen:Object.keys(SEEN),counts:LAZY_COUNTS,rest:JSON.stringify(rest)};
      /* الميتا أولًا: الخروج في النص ما يضيّعش الكاش كله — مجموعة ناقصة ترجع كسولة */
      await cachePut(cacheKey()+'|meta',meta);
      for(var i=0;i<plan.length;i++){var c=plan[i];
        var stamp=S[c].length+'|'+SEQ;
        if(CACHE_SAVED[c]===stamp)continue;
        await cachePut(cacheKey()+'|'+c,JSON.stringify(S[c]));
        CACHE_SAVED[c]=stamp;await sleep(0)}
    }catch(e){}
  }
  try{
    document.addEventListener('visibilitychange',function(){if(document.hidden)cacheSave()});
    window.addEventListener('beforeunload',function(){cacheSave()});
  }catch(e){}
  function okBar() { lastOkAt = Date.now(); if (LOADING) { setBar('work', 'بيحمّل باقي البيانات في الخلفية… ' + LOADPCT + '%'); prog(LOADPCT, LOADCOLL ? 'بيحمّل '+(COLL_AR[LOADCOLL]||LOADCOLL) : 'بيحمّل باقي البيانات'); return; } setBar('ok', 'متصل بالسيرفر · محفوظ ' + hhmm()); }

  /* ---------- قواعد البيانات في الذاكرة ---------- */
  function setBase(remote, keepBase) {
    var oldBase = BASE;
    BASE = new Map();
    SEEN = {};
    Object.keys(remote || {}).forEach(function (k) { SEEN[k] = 1; });
    colls().forEach(function (c) {
      var m = new Map();
      var sb = SBASE.get(c); if (!sb) { sb = new Map(); SBASE.set(c, sb); }
      (remote[c] || []).forEach(function (r) { m.set(+r.id, JSON.stringify(r)); if (!sb.has(+r.id)) sb.set(+r.id, JSON.stringify(r)); });
      /* 0.36.196: سطر كان متسخ قبل الدمج (تعديل لسه ما اتحفظش) — أساسه القديم يفضل زي ما هو،
         عشان السحب في الخلفية ما يخليش الفورم القديم يبان «معدّل» في حقول ما لمسهاش.
         الاتساخ بيتحسب قبل الدمج في mergeRemote وبيوصل هنا في keepBase — حسابه بعد الدمج
         كان بيخلي أي سطر نضيف اتحدث من السيرفر يبان متسخ ويتبعت تاني في الحفظ اللي بعده. */
      var ob = oldBase && oldBase.get(c);
      var keep = keepBase && keepBase.get(c);
      if (ob && keep) keep.forEach(function (id) { if (ob.has(id)) m.set(id, ob.get(id)); });
      BASE.set(c, m);
    });
    MB = {
      cfg: JSON.stringify(remote.cfg || null),
      govs: JSON.stringify(remote.govs || null),
      ids: JSON.stringify(remote._id || null)
    };
  }

  function applyAcked(p) {
    for (const coll in p.ops) {
      let m = BASE.get(coll); if (!m) { m = new Map(); BASE.set(coll, m); }
      let sb = SBASE.get(coll); if (!sb) { sb = new Map(); SBASE.set(coll, sb); }
      for (const r of p.ops[coll]) { m.set(+r.id, JSON.stringify(r)); sb.set(+r.id, JSON.stringify(r)); }
    }
    for (const coll in p.del) {
      const m = BASE.get(coll); if (!m) continue;
      for (const id of p.del[coll]) { m.delete(+id); const sb = SBASE.get(coll); if (sb) sb.delete(+id); }
    }
    if (p.meta.cfg !== undefined) MB.cfg = JSON.stringify(p.meta.cfg);
    if (p.meta.govs !== undefined) MB.govs = JSON.stringify(p.meta.govs);
    if (p.meta.ids !== undefined) MB.ids = JSON.stringify(p.meta.ids);
  }

  function buildPayload() {
    if (!S) return null;

    var ops = {}, del = {}, newIds = {}, bases = {}, patches = {};
    /* 0.36.130: مفيش إرسال لمجموعة المستخدم مش من حقه يكتبها — كانت بترجع 403/409 وتضيّع الحفظ كله */
    var _wr = WRITABLE;
    colls().forEach(function (c) {
      /* 0.36.130: نبعت المجموعات المسموح بيها بس. لو القايمة لسه ما وصلتش، نبعت اللي السيرفر بعتهالنا فعلاً —
         كده البيانات الافتراضية المحلية لمجموعات ممنوعة (حسابات/بنوك/بنود مصروف) ما تتبعتش وتضيّع الحفظ. */
      var _lazy = DEFERRED.has(c);   /* كسول: حفظ جديد/معدّل معروف مسموح، حذف ممنوع */
      if (_wr === undefined) { if (!SEEN[c]) return; }
      else if (_wr && _wr.indexOf(c) < 0) return;
      var b = BASE.get(c) || new Map();
      var cur = new Map();
      (S[c] || []).forEach(function (r) { cur.set(+r.id, JSON.stringify(r)); });
      /* 0.7.5 soft delete: tombstones live in S._del and must stay as rows, never as deletes */
      ((S._del && S._del[c]) || []).forEach(function (r) { if (r && r.id != null) cur.set(+r.id, JSON.stringify(r)); });
      cur.forEach(function (j, id) {
        /* سطر ما اتلمسش: نفس نص الأساس بالحرف = أكيد مش متغير، من غير parse ولا مقارنة norm.
           (المقارنة الكاملة تحت بتفضل هي الحكم لأي سطر نصه اختلف.) */
        if (b.get(id) === j) return;
        var row0; try { row0 = JSON.parse(j); } catch (e) { row0 = {}; }
        if (normJ(b.get(id)) !== norm(row0)) {
          var row = row0;
          /* 0.36.83: كل سجل بياخد rev متزايد — السيرفر بيرفض الحفظ الأقدم */
          var prevJ = b.get(id), prevRev = 0;
          if (prevJ) { try { prevRev = +(JSON.parse(prevJ).rev || 0); } catch (e) {} }
          if (!(+row.rev > prevRev)) row.rev = prevRev + 1;
          /* 0.36.195: بنبعت نسخة الأساس اللي الجهاز فتحها — بيها السيرفر يعرف
             هل السجل اتغير من جهاز تاني، ويدمج الحقول المختلفة بدل ما يغطيها.
             الأساس في ماب منفصل مش جوه الصف: الصف بيتخزن في BASE بعد الحفظ،
             فلو الأساس جواه هيفضل يبان «متغير» ويعمل حلقة حفظ لا نهائية. */
          if (prevJ) { try { bases[c + '|' + id] = JSON.parse(prevJ); } catch (e) { } }
          /* 0.36.196: بنبعت الحقول اللي المستخدم عدّلها بنفسه بس مع قيمتها الأصلية اللي شافها.
             الحقل بيتحسب «معدّل» لو مختلف عن SBASE (آخر نسخة المستخدم شافها) ومختلف عن BASE (حالة السيرفر الحالية):
             كده فورم مفتوح من زمان بقيمه قديمة مش بيبعت الحقول اللي ما لمسهاش، ومستحيل يمحو شغل جهاز تاني. */
          if (prevJ) {
            try {
              var _sb = SBASE.get(c), _sbj = _sb && _sb.get(id), _seen = null;
              try { _seen = _sbj ? JSON.parse(_sbj) : null; } catch (e) { _seen = null; }
              var _b0 = JSON.parse(prevJ), _fl = {};
              Object.keys(row).forEach(function (k) {
                if (BOOK[k] || k === '_wn' || k === '_base') return;
                var _sv = row[k], _fb = _seen ? _seen[k] : undefined, _cb = _b0[k];
                if (JSON.stringify(_sv) === JSON.stringify(_fb)) return;   /* المستخدم ما عدّلش الحقل ده */
                if (JSON.stringify(_sv) === JSON.stringify(_cb)) return;   /* نفس قيمة السيرفر أصلًا */
                _fl[k] = { v: _sv, b: (_fb === undefined ? null : _fb) };
              });
              if (Object.keys(_fl).length) patches[c + '|' + id] = _fl;
              /* سطر قديم مالوش ولا حقل معدّل = مفيش حاجة تتكتب — بنبعتهوش خالص */
              if (!Object.keys(_fl).length) return;
            } catch (e) { }
          }
          (ops[c] = ops[c] || []).push(row);
          if (!b.has(id)) (newIds[c] = newIds[c] || []).push(id);
        }
      });
      var rm = [];
      if (_lazy) { if (rm.length) del[c] = rm; return; }   /* مفيش حذف من عرض جزئي أبدًا */
      /* 0.34.0: مسح سطور مسموح بس للمجموعات اللي السيرفر بعتهالنا في الجلسة دي.
         كده مستخدم مش من حقه يشوف مجموعة مستحيل يمسحها، والسيرفر لو رجّع بيانات أقل مفيش مسح بالغلط. */
      if (SEEN[c]) b.forEach(function (v, id) { if (!cur.has(id)) rm.push(id); });
      if (rm.length) del[c] = rm;
    });
    /* 0.36.143: المستندات اللي لسه من غير رقم — السيرفر بيدّيها رقم مسلسل ذري */
    var wantNos = [];
    Object.keys(ops).forEach(function (c) {
      ops[c].forEach(function (r) { if (r && r._wn && !r.no) wantNos.push({ coll: c, id: +r.id, code: String(r._wn), date: String(r.date || r.dateIn || '') }); });
    });
    var meta = {};
    if (JSON.stringify(S.cfg || null) !== MB.cfg) meta.cfg = S.cfg;
    if (JSON.stringify(S.govs || null) !== MB.govs) meta.govs = S.govs;
    if (JSON.stringify(S._id || null) !== MB.ids) meta.ids = S._id;
    if (!Object.keys(ops).length && !Object.keys(del).length && !Object.keys(meta).length) return null;
    var out = { saveId: uid(), ops: ops, del: del, newIds: newIds, meta: meta, baseVersion: VER };
    if (wantNos.length) out.wantNos = wantNos;
    if (Object.keys(bases).length) out.bases = bases;
    if (Object.keys(patches).length) out.patches = patches;
    return out;
  }

  function busyUI() {
    var ae = document.activeElement;
    if (ae && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName)) return true;
    if (document.querySelector('.swal2-container,.nh-gate')) return true;
    return false;
  }
  /* 0.36.87: لو السيرفر فتح قاعدة فاضية وفيه قاعدة تانية فيها بيانات — تحذير أحمر ثابت فوق الشاشة */
  function dbWarnHtml(w) {
    /* 0.36.146: غير المدير بيشوف رسالة عامة بس — مفيش مسارات ولا أحجام قواعد */
    if (w.msg && !w.others && !w.expected) return '<span dir=rtl>' + esc2(w.msg) + '</span>';
    var others = (w.others || []).map(function (o) { return esc2(o.file) + ' — ' + (+o.rows || 0) + ' سجل'; }).join(' · ');
    var head = (w.kind === 'after-update')
      ? '⚠ بعد التحديث البرنامج فتح قاعدة بيانات فاضية — كان متوقع ' + (+((w.expected && w.expected.rows)) || 0) + ' سجل.'
      : '⚠ البرنامج شغال على قاعدة بيانات فاضية.';
    return '<span dir=rtl>' + head
      + (others ? '<br><small>فيه قاعدة بيانات تانية فيها بيانات: ' + others + '</small>' : '')
      + '<br><small>متسجلش أي بيانات جديدة قبل ما تراجع. الانسحاب: زر «رجوع للنسخة السابقة» في الإعدادات، أو رجّع ملف nahhas.db من نسخة احتياطية.</small></span>';
  }
  function showDbWarn(w) {
    var el = document.getElementById('nh-dbwarn');
    if (!w) { if (el) el.remove(); return; }
    if (!el) {
      el = document.createElement('div'); el.id = 'nh-dbwarn'; el.className = 'noprint';
      el.style.cssText = 'position:sticky;top:0;z-index:9999;background:#B42318;color:#fff;padding:10px 14px;text-align:center;font-weight:700;box-shadow:0 2px 8px rgba(0,0,0,.25)';
      document.body.insertBefore(el, document.body.firstChild);
    }
    el.innerHTML = dbWarnHtml(w);
  }
  function safeRender() {
    if (typeof window.render === 'function' && !document.hidden && !busyUI()) { try { window.render(); } catch (e) { console.warn(e); } }
  }

  /* ---------- مقارنة تفصيلية بين نسختي ونسخة السيرفر ---------- */
  var FLBL = { name: 'الاسم', no: 'الرقم', patient: 'المريض', date: 'التاريخ', amt: 'المبلغ', paid: 'المدفوع',
    price: 'السعر', qty: 'الكمية', net: 'الصافي', desc: 'البيان', kind: 'النوع', notes: 'ملاحظات', total: 'الإجمالي',
    disc: 'الخصم', vat: 'الضريبة', payer: 'الجهة', compShare: 'حصة التأمين', items: 'البنود', bed: 'السرير',
    status: 'الحالة', by: 'بواسطة', month: 'الشهر', method: 'طريقة الدفع', ref: 'المرجع', reason: 'السبب',
    updated_at: 'آخر تحديث', updatedAt: 'آخر تحديث', at: 'الوقت', sec: 'الثانية', section: 'الشاشة', detail: 'التفاصيل',
    invId: 'الفاتورة', uses: 'الاستخدام', canceled: 'ملغي', op: 'العملية', val: 'القيمة', act: 'الإجراء', user: 'المستخدم' };
  var FHIDE = { rev: 1, updatedAt: 1, updatedBy: 1, updated_at: 1, sec: 1, _del: 1, _wn: 1, savedAt: 1, _savedAt: 1, lastSavedAt: 1 };
  /* 0.36.119: المقارنة بتتجاهل حقول الحفظ — من غير كده السجل اللي ما اتغيرش كان بيتبعت كل حفظة
     ورقم rev بتاعه بيزيد، فبتحصل تعارضات وهمية وحلقة حفظ مستمرة */
  var BOOK = { rev: 1, updatedAt: 1, updatedBy: 1, updated_at: 1, _base: 1, _wn: 1, savedAt: 1, _savedAt: 1, lastSavedAt: 1 };
  function norm(o) { try { var c = {}; Object.keys(o || {}).forEach(function (k) { if (BOOK[k]) return; if (k === 'docs' && Array.isArray(o[k]) && !o[k].length) return; /* 0.36.234: docs:[] تطبيع محلي مش تعديل — من غير ده أي حفظ بعد تحميل المرضى بيبعت 22 ألف سجل ويقطع الاتصال */ c[k] = o[k]; }); return JSON.stringify(c); } catch (e) { return JSON.stringify(o); } }
  var _normCache = new Map();
  function normJ(j) {
    if (j == null) return String(j);
    var hit = _normCache.get(j);
    if (hit !== undefined) return hit;
    var v; try { v = norm(JSON.parse(j)); } catch (e) { v = String(j); }
    if (_normCache.size > 30000) _normCache.clear();
    _normCache.set(j, v);
    return v;
  }
  /* السطر «متسخ» لو مختلف عن أساس السيرفر (من غير حقول الحفظ). تطابق النص بالحرف اختصار آمن بس. */
  function isDirty(baseJ, row) {
    if (baseJ == null) return true;
    if (row && baseJ === JSON.stringify(row)) return false;
    return normJ(baseJ) !== norm(row);
  }
  function esc2(x) { return String(x == null ? '' : x).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function sval(v) {
    if (v == null) return '';
    if (Array.isArray(v)) {
      if (v.length && v[0] && typeof v[0] === 'object' && ('price' in v[0] || 'name' in v[0])) {
        var t = v.slice(0, 6).map(function (x) { return (x.name || '') + ' ' + (x.price != null ? x.price : '') + ((x.qty && +x.qty !== 1) ? ' × ' + x.qty : ''); }).join(' · ');
        if (v.length > 6) t += ' … +' + (v.length - 6);
        return t;
      }
    }
    if (typeof v === 'object') { try { v = JSON.stringify(v); } catch (e) { v = String(v); } }
    v = String(v); return v.length > 90 ? v.slice(0, 90) + '…' : v;
  }
  function diffTable(c) {
    var local = ((S && S[c.coll]) || []).filter(function (r) { return +r.id === +c.id; })[0];
    var theirs = c.rec;
    if (!local || !theirs) return '';
    var keys = [];
    Object.keys(theirs).forEach(function (k) { if (!FHIDE[k]) keys.push(k); });
    Object.keys(local).forEach(function (k) { if (!FHIDE[k] && keys.indexOf(k) < 0) keys.push(k); });
    var rows = '';
    keys.forEach(function (k) {
      var a = sval(local[k]), b = sval(theirs[k]);
      if (a === b) return;
      rows += '<tr><td style="padding:3px 6px;border-bottom:1px solid #eee;font-weight:700;white-space:nowrap">' + esc2(FLBL[k] || k)
        + '</td><td dir=auto style="padding:3px 6px;border-bottom:1px solid #eee;background:#eef7ee;word-break:break-word">' + esc2(a)
        + '</td><td dir=auto style="padding:3px 6px;border-bottom:1px solid #eee;background:#fdf0f0;word-break:break-word">' + esc2(b) + '</td></tr>';
    });
    if (!rows) rows = '<tr><td colspan=3 style="padding:4px">القيم متطابقة — الفرق بس في وقت الحفظ</td></tr>';
    return '<div style="margin:6px 0"><b>' + esc2(c.coll) + ' #' + esc2(c.id)
      + (c.label ? ' — ' + esc2(c.label) : '') + '</b>'
      + '<table dir=rtl style="width:100%;border-collapse:collapse;font-size:12px;margin-top:3px">'
      + '<tr><th style="padding:3px 6px;border-bottom:1px solid #ccc">الحقل</th>'
      + '<th style="padding:3px 6px;border-bottom:1px solid #ccc">نسختي</th>'
      + '<th style="padding:3px 6px;border-bottom:1px solid #ccc">نسختهم</th></tr>' + rows + '</table>'
      + (c.by ? '<small>آخر تعديل عندهم: ' + esc2(c.by) + (c.at ? ' · ' + esc2(c.at) : '') + '</small>' : '')
      + '</div>';
  }
  /* جدول الحقول المتعارضة — أسماء الحقول والقيم جاية من بيانات مستخدمين، لازم تتهرب قبل innerHTML */
  function conflictFieldsHtml(cf) {
    var fld = '';
    (cf || []).forEach(function (c) {
      if (!c.fields || !c.fields.length) return;
      var rows = '';
      c.fields.forEach(function (k) {
        var mv = '', tv = '';
        (c.mineVals || []).forEach(function (x) { if (x.k === k) mv = x.v; });
        (c.theirVals || []).forEach(function (x) { if (x.k === k) tv = x.v; });
        /* 0.36.196: الحقول اللي القيمة فيها متطابقة مش تعارض — متتعرضش */
        if (JSON.stringify(mv == null ? null : mv) === JSON.stringify(tv == null ? null : tv)) return;
        rows += '<tr><td style="border:1px solid #ddd;padding:4px">' + esc2(FLBL[k] || k) + '</td>'
          + '<td dir=auto style="border:1px solid #ddd;padding:4px;word-break:break-word">' + esc2(mv == null ? '—' : sval(mv)) + '</td>'
          + '<td dir=auto style="border:1px solid #ddd;padding:4px;word-break:break-word">' + esc2(tv == null ? '—' : sval(tv)) + '</td></tr>';
      });
      if (!rows) return;
      fld += '<table dir=rtl style="width:100%;border-collapse:collapse;margin:6px 0;font-size:12px">'
        + '<tr><th style="border:1px solid #ddd;padding:4px">الحقل</th><th style="border:1px solid #ddd;padding:4px">عندك</th><th style="border:1px solid #ddd;padding:4px">عندهم</th></tr>'
        + rows + '</table>';
    });
    return fld;
  }
  /* 0.36.84: خد نسخة السيرفر للسجل المتعارض — الشاشة تعرض الحقيقة مش التعديل المرفوض */
  function takeTheirs(c) {
    if (!c || !c.rec || !S) return;
    var arr = S[c.coll] || [], i;
    for (i = 0; i < arr.length; i++) if (+arr[i].id === +c.id) { arr[i] = JSON.parse(JSON.stringify(c.rec)); break; }
    var b = BASE.get(c.coll) || new Map();
    b.set(+c.id, JSON.stringify(c.rec)); BASE.set(c.coll, b);
  }
  /* 0.36.219: تعارض وهمي = نسختي ونسخة السيرفر متطابقين في المضمون والفرق بس
     rev/وقت حفظ/مين حفظ — بيتداوى بصمت (ناخد نسخة السيرفر) ومفيش نافذة أبدًا.
     بيحصل لما نفس المستخدم فاتح تبويبين أو التحديث فتح تبويب تاني. */
  function phantomConflict(c) {
    if (!c || !c.rec || !S) return false;
    var local = ((S[c.coll] || []).concat((S._del && S._del[c.coll]) || []))
      .filter(function (r) { return +r.id === +c.id; })[0];
    if (!local) return false;
    return norm(local) === norm(c.rec);
  }
  /* ---------- الحفظ ---------- */
  function flush(ms) {
    clearTimeout(saveT);
    saveT = setTimeout(doFlush, ms == null ? 120 : ms);
  }
  async function doFlush() {
    if (sending || !S) return;
    if (!frozen) frozen = buildPayload();
    if (!frozen) { SAVE_DIRTY = false; if (mode !== 'ok') okBar(); return; }
    sending = true;
    setBar('work', 'بيتحفظ على السيرفر…');
    var p = frozen;
    try {
      var r = await req('/api/save', { method: 'POST', body: JSON.stringify(p) });
      frozen = null; sending = false; failN = 0;
      applyAcked(p);
      VER = +r.version || VER;
      /* 0.36.130: لو السيرفر خطّى كوليكشنز مش من حق المستخدم، بنقوله — والباقي بيتحفظ عادي */
      /* 0.36.130: كوليكشنز مش من حق المستخدم بتتخطى بصمت (بيانات داخلية زي الحسابات والبنوك)
         — الحفظ بيكمل عادي، والمنع الحقيقي للأفعال الحساسة بيرجع 403 برسالة واضحة. */
      if (r.skipped && r.skipped.length) { try { console.warn('skipped (not permitted): ' + r.skipped.join(', ')); } catch (e) {} }
      /* 0.36.143: أرقام المستندات اللي السيرفر دّاها — بتتثبت محليًا وتتشال علامة الانتظار */
      if (r.nos && r.nos.length) {
        r.nos.forEach(function (a) {
          var row = (S[a.coll] || []).filter(function (x) { return +x.id === +a.id; })[0];
          if (row) { row.no = a.no; try { delete row._wn; } catch (e) { } }
        });
        if (typeof render === 'function') { try { render(); } catch (e) { } }
      }
      if (r.fixed && r.fixed.length) {
        r.fixed.forEach(function (f) {
          var inv = (S.invoices || []).filter(function (v) { return +v.id === +f.id; })[0];
          if (inv) inv.no = f.no;
        });
        if (typeof toast === 'function') toast('رقم فاتورة كان مستخدم على جهاز تاني — اتسجل برقم ' + r.fixed[0].no);
      }
      /* 0.36.195: السيرفر دمج حقول تانية — بناخد نسخته للسجلات المدمجة */
      /* 0.36.196: السيرفر بيرجّع كل سطر اتكتب (merged) عشان نتبنى نسخته — التوست بس لما دمج حصل فعلًا */
      if (r.merged && r.merged.length) {
        var _didMerge = false;
        r.merged.forEach(function (m) {
          var arr = S[m.coll] || [];
          for (var i = 0; i < arr.length; i++) if (+arr[i].id === +m.id) { arr[i] = m.row; break; }
          var bb = BASE.get(m.coll); if (bb) bb.set(+m.id, JSON.stringify(m.row));
          var sbb = SBASE.get(m.coll); if (!sbb) { sbb = new Map(); SBASE.set(m.coll, sbb); } sbb.set(+m.id, JSON.stringify(m.row));
          if (m.merged) _didMerge = true;
        });
        if (_didMerge && typeof toast === 'function') toast('حد تاني كان بيعدل نفس السجل — اتدمجت تعديلاتكم');
        safeRender();
      }
      var again = buildPayload();
      if (again) { okBar(); setBar('work', 'بيتحفظ على السيرفر…'); frozen = again; sending = false; doFlush(); return; }
      SAVE_DIRTY = false;
      okBar();
      /* المؤشر (seq/epoch/sig) ما بيتحركش بالحفظ — بنسحب delta من آخر مؤشر شفناه،
         كده بناخد نسخة السيرفر النهائية لشغلنا + أي شغل جهاز تاني حصل في النص،
         والمؤشر بيتحرك بس لما السحب ينجح. سيرفر قديم من غير مؤشر: فحص نسخة زي زمان. */
      if (SEQ != null && EPOCH != null && SIG != null) pull(true);
      else req('/api/version').then(function (v) { if (+v.version > VER) pollNow(); }).catch(function () {});
    } catch (e) {
      sending = false;
      /* 0.36.171: رفض من حماية التزامن (مخزون/حجز) — رسالة واضحة + سحب الحقيقة من السيرفر */
      if (e.status === 409 && e.body && e.body.guard) {
        frozen = null;
        var _gm = e.body.error || 'العملية اترفضت — حد تاني سبقك';
        /* 0.36.196: إقفال مكرر — بنشيل الإقفالة المحلية المكررة عشان ما نفضلش نحاول نحفظها */
        if (e.body.guard === 'closing' && e.body.closing && S && S.closings) {
          try {
            S.closings = S.closings.filter(function (c) {
              if (!c || c.canceled) return true;
              if (String(c.date || '').slice(0, 10) !== String(e.body.closing.date)) return true;
              return String(c.scope || 'day') !== String(e.body.closing.scope);
            });
          } catch (err) { }
        }
        setBar('bad', _gm);
        if (typeof toast === 'function') toast(_gm);
        pull(false).then(function () { safeRender(); }).catch(function () { });
        return;
      }
      if (e.status === 409) {
        var _b = e.body || {};
        var _cfAll = _b.conflicts || [];
        var _phantom = _cfAll.filter(phantomConflict);
        var _cf = _cfAll.filter(function (c) { return !phantomConflict(c); });
        if (_phantom.length && !_cf.length) {
          /* كلها تعارضات وهمية: ناخد نسخة السيرفر ونكمل من غير أي نافذة */
          frozen = null;
          _phantom.forEach(takeTheirs);
          pull(false).then(function () { safeRender(); okBar(); });
          return;
        }
        _phantom.forEach(takeTheirs);
        if (_b.hard) {
          frozen = null;
          var _txt = _cf.slice(0, 5).map(function (c) {
            return (c.coll || '') + ' #' + c.id + (c.by ? ' — آخر تعديل: ' + c.by + (c.at ? ' · ' + c.at : '') : '');
          }).join('\n');
          var _det = _cf.filter(function (c) { return c.coll !== 'audit'; }).slice(0, 6).map(diffTable).join('');
          _cf.forEach(takeTheirs);
          pull(false).then(function () {
            safeRender();
            setBar('bad', 'حركة مالية متعارضة — اترفضت بالكامل.\n' + _txt);
            if (window.Swal) Swal.fire({ title: 'تعارض في حركة مالية', html: '<div dir=rtl>السجل ده اتعدل من جهاز تاني بعد ما فتحته.<br><b>مفيش دمج للحركات المالية</b> — البيانات اتحدّثت من السيرفر، ابدأ الحركة من جديد.</div>' + _det + '<small dir=rtl style="white-space:pre-wrap">' + esc2(_txt) + '</small>', icon: 'error', confirmButtonText: 'تمام' });
          });
          return;
        }
        /* تعارض عادي: مقارنة وقرار */
        var _p = frozen; frozen = null;
        var _lines = _cf.slice(0, 6).map(function (c) {
          return (c.coll || '') + ' #' + c.id + ' — عندك نسخة ' + (c.mine || 0) + ' · عندهم ' + (c.theirs || 0) + (c.by ? ' (' + c.by + ')' : '');
        }).join('\n');
        var _mine = function () {
          var req2 = [];
          _cf.forEach(function (c) {
            var coll = c.coll, id = +c.id;
            var inOps = ((_p && _p.ops && _p.ops[coll]) || []).filter(function (r) { return +r.id === id; })[0];
            if (inOps) {
              inOps.rev = (+c.theirs || 0) + 1;
              try { delete inOps._base; } catch (e) { }
              /* 0.36.195: «استخدم نسختي» = مفيش دمج — بنمسح الأساس عشان السيرفر ياخد نسختنا زي ما هي */
              if (_p.bases) { try { delete _p.bases[coll + '|' + id]; } catch (e) { } }
              req2.push(coll + ':' + id);
            }
          });
          if (!req2.length) { setBar('bad', 'مش قادر أفرض نسختك — حدّث الصفحة وجرب تاني'); return; }
          frozen = _p; sending = false; doFlush();
        };
        var _det2 = _cf.filter(function (c) { return c.coll !== 'audit'; }).slice(0, 6).map(diffTable).join('');
        /* 0.36.195: لو نفس الحقل اتغير من الاتنين — مقارنة حقل بحقل (مهربّة: قيم مستخدمين) */
        var _fld = conflictFieldsHtml(_cf);
        var _theirs = function () { _cf.forEach(takeTheirs); pull(false).then(function () { safeRender(); setBar('ok', 'اتاخدت نسخة السيرفر — راجع الشاشة قبل أي تعديل جديد'); }); };
        if (window.Swal) {
          Swal.fire({ title: 'تعارض: السجل اتعدل من جهاز تاني',
            html: '<div dir=rtl>حد تاني عدّل نفس الملف بعد ما فتحته. الحقول اللي اتغيرت في الاتنين:</div>' + (_fld || _det2)
              + (_fld ? '' : '<small dir=rtl style="white-space:pre-wrap">' + esc2(_lines) + '</small>'),
            width: 720,
            icon: 'warning', showCancelButton: true, confirmButtonText: 'استخدم نسختي', cancelButtonText: 'استخدم نسختهم' })
            .then(function (r) { if (r.isConfirmed) _mine(); else _theirs(); });
        } else { _mine(); }
        return;
      }
      if (e.status === 401) {
        frozen = null;
        setBar('bad', 'الجلسة انتهت — سجّل دخول تاني');
        return;
      }
      if (e.status === 400) {
        /* 0.36.234: رفض دائم من السيرفر مش انقطاع — إعادة المحاولة للأبد كانت بتثبّت
           شريط «مفيش اتصال» والسيرفر شغال. بنوقف ونعرض السبب الحقيقي. */
        frozen = null; SAVE_DIRTY = false;
        var m400 = (e.body && (e.body.error || e.body.msg)) || e.message || '';
        setBar('bad', 'السيرفر رفض الحفظة: ' + m400);
        if (typeof toast === 'function') toast('السيرفر رفض الحفظة: ' + m400);
        return;
      }
      if (e.status === 403) {
        /* 0.34.0: ممنوع تعديل — مفيش فايدة من إعادة المحاولة، والرسالة لازم تكون واضحة */
        frozen = null;
        var m403 = (e.body && (e.body.error || e.body.msg)) || e.message || '';
        setBar('bad', 'ليس لديك صلاحية تعديل البيانات دي — ' + m403);
        if (typeof toast === 'function') toast('ليس لديك صلاحية تعديل البيانات دي: ' + m403);
        return;
      }
      failN++;
      setBar('bad', 'مفيش اتصال بالسيرفر — اللي كتبته لسه مش محفوظ');
      clearTimeout(retryT);
      retryT = setTimeout(function () { doFlush(); }, Math.min(15000, 1500 * Math.pow(2, Math.min(failN, 4))));
    }
  }
  function hasPending() {
    /* 0.36.118: من غير جلسة مسجّلة مفيش شغل «مستني يتحفظ» — كان بينبّه غلط على شاشة الدخول */
    if (!TOKEN) return false;
    /* 0.36.234: ممنوع buildPayload هنا — كان بيمسح JSON كل سجل (200 ألف+) مع كل فحص
       اتصال فيجمّد الشاشة ويخلي الـpoll يفشل بمهلته فيظهر «مفيش اتصال» والسيرفر شغال.
       الحفظ بيعدي دايمًا على NH.save فالعلم ده هو الحقيقة. */
    return !!(sending || frozen || SAVE_DIRTY);
  }
  window.nhSaving = function () { return !!sending; };

  /* ---------- السحب من السيرفر ---------- */
  /* الميتا «متسخة» لو نسختنا مختلفة عن أساس السيرفر — بتتحسب قبل أي دمج */
  function metaDirtyOf() {
    return {
      cfg: JSON.stringify((S && S.cfg) || null) !== MB.cfg,
      govs: JSON.stringify((S && S.govs) || null) !== MB.govs,
      ids: JSON.stringify((S && S._id) || null) !== MB.ids
    };
  }
  function plainObj(x) { return !!x && typeof x === 'object' && !Array.isArray(x); }
  function validId(id) {
    return (typeof id === 'number' || typeof id === 'string') && String(id).trim() !== '' && Number.isInteger(+id);
  }
  function setCursor(r) {
    if (r && Number.isFinite(+r.seq) && r.epoch != null && r.epoch !== '' && r.sig != null && r.sig !== '') {
      SEQ = +r.seq; EPOCH = r.epoch; SIG = r.sig;
    } else { SEQ = null; EPOCH = null; SIG = null; }
  }
  /* رد الحالة الكاملة: state متداخلة (الشكل القديم) أو منشورة على الرد نفسه */
  function stateOf(r) {
    if (!r || typeof r !== 'object') return null;
    if (plainObj(r.state)) return r.state;
    var st = {}, any = false;
    colls().concat(['cfg', '_id']).forEach(function (k) { if (k in r) { st[k] = r[k]; any = true; } });
    return any ? st : null;
  }

  function mergeRemote(remote) {
    Object.keys(remote || {}).forEach(function (k) { SEEN[k] = 1; DEFERRED.delete(k); });
    if (!S) { S = remote; setBase(remote); return true; }
    var md = metaDirtyOf();
    var oldMB = { cfg: MB.cfg, govs: MB.govs, ids: MB.ids };
    var keepBase = new Map();
    var changed = false;
    colls().forEach(function (c) {
      var b = BASE.get(c) || new Map();
      var local = new Map();
      /* الشواهد (_del) جزء من المحلي: حذف ناعم لسه ما اتحفظش ما يرجعش حي بالسحب */
      (S[c] || []).concat((S._del && S._del[c]) || []).forEach(function (r) { local.set(+r.id, r); });
      var dirty = new Set();
      local.forEach(function (r, id) { if (isDirty(b.get(id), r)) dirty.add(id); });
      keepBase.set(c, dirty);
      var rem = remote[c] || [];
      var remIds = new Set(rem.map(function (r) { return +r.id; }));
      var out = [];
      rem.forEach(function (r) {
        var id = +r.id;
        if (dirty.has(id)) { out.push(local.get(id)); changed = true; }
        else {
          var old = local.get(id);
          if (!old || norm(old) !== norm(r)) changed = true;
          out.push(r);
        }
      });
      local.forEach(function (r, id) {
        if (remIds.has(id)) return;
        if (dirty.has(id)) { out.push(r); changed = true; }
        else changed = true;   /* اتمسح نضيف من السيرفر — الشاشة لازم تتحدث */
      });
      S[c] = out;
    });
    /* 0.7.5 soft delete: after a pull keep tombstones out of the live arrays */
    if (!S._del || typeof S._del !== 'object') S._del = {};
    colls().forEach(function (c) {
      var live = [], dead = [];
      (S[c] || []).forEach(function (r) { (r && r.deleted) ? dead.push(r) : live.push(r); });
      S[c] = live; S._del[c] = dead;
    });
    /* الميتا بنفس قاعدة السطور: النضيفة بتاخد نسخة السيرفر، والمتسخة بتفضل بتاعتنا
       وأساسها القديم يفضل زي ما هو عشان تتبعت في الحفظ الجاي (مش تتغطى بصمت). */
    if (plainObj(remote.cfg) && !md.cfg) {
      if (JSON.stringify(S.cfg || null) !== JSON.stringify(remote.cfg)) changed = true;
      S.cfg = remote.cfg;
    }
    if (Array.isArray(remote.govs) && !md.govs) {
      var _gBefore = JSON.stringify(S.govs || null);
      S.govs = remote.govs.filter(function (r) { return !(r && r.deleted); });
      S._del.govs = remote.govs.filter(function (r) { return r && r.deleted; });
      if (_gBefore !== JSON.stringify(S.govs)) changed = true;
    }
    if (plainObj(remote._id) && !md.ids) {
      if (JSON.stringify(S._id || null) !== JSON.stringify(remote._id)) changed = true;
      S._id = remote._id;
    }
    setBase(remote, keepBase);
    if (md.cfg || !plainObj(remote.cfg)) MB.cfg = oldMB.cfg;
    if (md.govs || !Array.isArray(remote.govs)) MB.govs = oldMB.govs;
    if (md.ids || !plainObj(remote._id)) MB.ids = oldMB.ids;
    checkUnsynced();
    return changed;
  }

  /* فحص شكل رد الـdelta قبل أي لمس للبيانات — أي شذوذ = سحب كامل بدل التخمين */
  function validateDelta(r) {
    if (!plainObj(r) || r.delta !== true) return 'shape';
    if (!Number.isFinite(+r.version) || !Number.isFinite(+r.seq)) return 'cursor';
    if (SEQ == null || EPOCH == null || SIG == null) return 'no-cursor';
    if (r.epoch == null || String(r.epoch) !== String(EPOCH)) return 'epoch';
    if (r.sig == null || r.sig === '') return 'sig';
    if (+r.seq < SEQ) return 'seq-back';
    if (+r.version < VER) return 'version-back';
    var ops = r.ops == null ? {} : r.ops, del = r.del == null ? {} : r.del, meta = r.meta == null ? {} : r.meta;
    if (!plainObj(ops) || !plainObj(del) || !plainObj(meta)) return 'shape';
    var known = {};
    colls().forEach(function (c) { known[c] = 1; });
    var bad = null;
    Object.keys(ops).concat(Object.keys(del)).forEach(function (c) {
      if (bad) return;
      if (!known[c]) { bad = 'unknown-coll:' + c; return; }
      var ids = new Set();
      if (ops[c] != null) {
        if (!Array.isArray(ops[c])) { bad = 'ops-shape:' + c; return; }
        for (var i = 0; i < ops[c].length; i++) {
          var row = ops[c][i];
          if (!plainObj(row) || !validId(row.id)) { bad = 'row-shape:' + c; return; }
          if (ids.has(+row.id)) { bad = 'dup:' + c; return; }
          ids.add(+row.id);
        }
      }
      if (del[c] != null) {
        if (!Array.isArray(del[c])) { bad = 'del-shape:' + c; return; }
        for (var j = 0; j < del[c].length; j++) {
          if (!validId(del[c][j])) { bad = 'del-id:' + c; return; }
          if (ids.has(+del[c][j])) { bad = 'dup:' + c; return; }
          ids.add(+del[c][j]);
        }
      }
    });
    if (bad) return bad;
    var metaKeys = Object.keys(meta);
    for (var k = 0; k < metaKeys.length; k++) {
      var mk = metaKeys[k];
      if (mk === 'cfg' || mk === '_id') { if (!plainObj(meta[mk])) return 'meta-shape:' + mk; }
      else if (mk === 'govs') {
        if (!Array.isArray(meta.govs)) return 'meta-shape:govs';
        var gids = new Set();
        for (var g = 0; g < meta.govs.length; g++) {
          if (!plainObj(meta.govs[g]) || !validId(meta.govs[g].id) || gids.has(+meta.govs[g].id)) return 'meta-shape:govs';
          gids.add(+meta.govs[g].id);
        }
      } else return 'meta-unknown:' + mk;
    }
    return null;
  }

  /* تطبيق delta بنفس دلالات mergeRemote بس على السطور الملموسة:
     متسخ يفضل + أساسه القديم يفضل، نضيف يتبدل/يتدخل، مسح نضيف يتشال، مسح متسخ يفضل،
     الشواهد بتتفصل في _del، الميتا بنفس القاعدة، SBASE للجديد بس.
     المؤشر بيتحرك هنا بس (وبالسحب الكامل/bootstrap) — مش بالحفظ. */
  function applyDelta(r) {
    var bad = validateDelta(r);
    if (bad) return { ok: false, reason: bad };
    if (!S) return { ok: false, reason: 'no-state' };
    var md = metaDirtyOf();
    var ops = r.ops || {}, del = r.del || {}, meta = r.meta || {};
    var changed = false;
    if (!S._del || typeof S._del !== 'object') S._del = {};
    var touched = {};
    Object.keys(ops).concat(Object.keys(del)).forEach(function (c) { touched[c] = 1; });
    Object.keys(touched).forEach(function (c) {
      SEEN[c] = 1;
      var b = BASE.get(c); if (!b) { b = new Map(); BASE.set(c, b); }
      var sb = SBASE.get(c); if (!sb) { sb = new Map(); SBASE.set(c, sb); }
      var opMap = new Map();
      (ops[c] || []).forEach(function (row) { opMap.set(+row.id, row); });
      var delSet = new Set((del[c] || []).map(function (x) { return +x; }));
      var seenLocal = new Set();
      var live = [], dead = [];
      (S[c] || []).concat(S._del[c] || []).forEach(function (row) {
        var id = +row.id;
        seenLocal.add(id);
        if (opMap.has(id)) {
          var rem = opMap.get(id);
          if (isDirty(b.get(id), row)) {
            (row && row.deleted ? dead : live).push(row);
            changed = true;
            if (!b.has(id)) b.set(id, JSON.stringify(rem));   /* جديد عندنا واتعمل عندهم: الأساس نسختهم زي setBase */
          } else {
            if (norm(row) !== norm(rem)) changed = true;
            (rem.deleted ? dead : live).push(rem);
            b.set(id, JSON.stringify(rem));
          }
          if (!sb.has(id)) sb.set(id, JSON.stringify(rem));
        } else if (delSet.has(id)) {
          if (isDirty(b.get(id), row)) {
            (row && row.deleted ? dead : live).push(row);
            changed = true;   /* الأساس القديم يفضل — الحفظ الجاي هيبعت تعديلنا */
          } else {
            changed = true;
            b.delete(id);
          }
        } else {
          (row && row.deleted ? dead : live).push(row);
        }
      });
      opMap.forEach(function (rem, id) {
        if (seenLocal.has(id)) return;
        changed = true;
        (rem.deleted ? dead : live).push(rem);
        b.set(id, JSON.stringify(rem));
        if (!sb.has(id)) sb.set(id, JSON.stringify(rem));
      });
      delSet.forEach(function (id) { if (!seenLocal.has(id)) b.delete(id); });
      S[c] = live; S._del[c] = dead;
    });
    if ('cfg' in meta) {
      SEEN.cfg = 1;
      if (!md.cfg) {
        if (JSON.stringify(S.cfg || null) !== JSON.stringify(meta.cfg)) changed = true;
        S.cfg = meta.cfg; MB.cfg = JSON.stringify(meta.cfg);
      }
    }
    if ('govs' in meta) {
      SEEN.govs = 1;
      if (!md.govs) {
        var _gBefore = JSON.stringify(S.govs || null);
        S.govs = meta.govs.filter(function (row) { return !row.deleted; });
        S._del.govs = meta.govs.filter(function (row) { return !!row.deleted; });
        var gb = new Map(), gsb = SBASE.get('govs');
        if (!gsb) { gsb = new Map(); SBASE.set('govs', gsb); }
        meta.govs.forEach(function (row) {
          gb.set(+row.id, JSON.stringify(row));
          if (!gsb.has(+row.id)) gsb.set(+row.id, JSON.stringify(row));
        });
        BASE.set('govs', gb);
        MB.govs = JSON.stringify(meta.govs);
        if (_gBefore !== JSON.stringify(S.govs)) changed = true;
      }
    } else if (touched.govs && !md.govs) {
      /* govs اتغيرت بسطور بس من غير ميتا: حدّث الأساس عشان ما نرجّعش نفس الميتا في الحفظ الجاي */
      MB.govs = JSON.stringify(S.govs || null);
    }
    if ('_id' in meta) {
      SEEN._id = 1;
      if (!md.ids) {
        if (JSON.stringify(S._id || null) !== JSON.stringify(meta._id)) changed = true;
        S._id = meta._id; MB.ids = JSON.stringify(meta._id);
      }
    }
    VER = +r.version; SEQ = +r.seq; EPOCH = r.epoch; SIG = r.sig;
    checkUnsynced();
    return { ok: true, changed: changed };
  }
  /* 0.36.196: أي مجموعة فيها بيانات ومش داخلة في المزامنة — الشريط ما يقولش «محفوظ» عليها */
  function checkUnsynced() {
    try {
      if (!S) return;
      var known = {};
      colls().forEach(function (c) { known[c] = 1; });
      var bad = Object.keys(S).filter(function (k) {
        return !known[k] && k.charAt(0) !== '_' && k !== 'cfg' && k !== 'govs' && k !== 'users' && Array.isArray(S[k]) && S[k].length;
      });
      if (bad.length) setBar('bad', 'بيانات مش بتتحفظ على السيرفر: ' + bad.join(' · '));
      return bad;
    } catch (e) { return []; }
  }

  function schedulePullRetry() {
    if (pullRetryT || !TOKEN) return;
    var delay = Math.min(60000, 2000 * Math.pow(2, Math.min(pullFailN, 5))) + Math.floor(Math.random() * 500);
    nextPullAt = Date.now() + delay;
    pullRetryT = setTimeout(function () {
      pullRetryT = null;
      if (TOKEN && !sending && !frozen) pull(true);
    }, delay);
  }

  async function doPull(how, forceFull) {
    var gen = GEN, myReq = ++pullReqN;
    var useDelta = !forceFull && !!S && SEQ != null && EPOCH != null && SIG != null;
    var url = useDelta
      ? '/api/state?since=' + encodeURIComponent(SEQ) + '&epoch=' + encodeURIComponent(EPOCH) + '&sig=' + encodeURIComponent(SIG) + '&lazy=1'
      : '/api/state';
    try {
      /* السحب الكامل على بيانات كبيرة بياخد وقت — مهلته أطول بكتير من طلب عادي */
      var r = await req(url, { timeout: useDelta ? 30000 : 180000 });
      if (gen !== GEN || myReq !== pullReqN) return true;   /* رد قديم/جلسة اتبدلت — يترمي */
      var changed = false;
      if (r && r.needBootstrap) {
        /* المؤشر/التوقيع اتغير: bootstrap خفيف + كسول، مش حالة كاملة تجمّد الصفحة */
        await NH.loadState(); safeRender(); return true;
      }
      if (r && r.delta === true) {
        var res = applyDelta(r);
        if (!res.ok) {
          try { console.warn('delta anomaly (' + res.reason + ') — full pull'); } catch (e) {}
          return await doPull(how, true);
        }
        changed = res.changed;
      } else {
        var st = stateOf(r);
        if (!st) { var er = new Error('رد حالة مش مفهوم من السيرفر'); er.anomaly = true; throw er; }
        VER = +r.version || 0;
        setCursor(r);
        changed = mergeRemote(st);
      }
      if (r.lan && r.lan.length) LAN = r.lan;
      if (+r.port) SPORT = +r.port;
      if ('writable' in r) WRITABLE = (r.writable === undefined) ? undefined : r.writable;
      pullFailN = 0; nextPullAt = 0;
      if (pullRetryT) { clearTimeout(pullRetryT); pullRetryT = null; }
      if (changed && how !== false) safeRender();
      if (changed && how === 'poll') {
        setBar('work', 'فيه تحديث جديد من جهاز تاني — اتحدّث على الشاشة');
        if (typeof toast === 'function') toast('فيه تحديث جديد من جهاز تاني');
      }
      if (mode === 'bad') okBar();
      return true;
    } catch (e) {
      if (gen !== GEN) return false;
      if (e.status === 401) { setBar('bad', 'الجلسة انتهت — سجّل دخول تاني'); return false; }
      pullFailN++;
      setBar('bad', 'مفيش اتصال بالسيرفر' + (hasPending() ? ' — اللي كتبته لسه مش محفوظ' : ''));
      schedulePullRetry();
      return false;
    }
  }
  /* سحب واحد في المرة: اللي ييجي ولسه فيه سحب شغال بيتلخص في سحب واحد بعده،
     مش طلبات متوازية ترد بترتيب غلط ولا عاصفة طلبات مع كل focus/poll. */
  function pull(how) {
    if (LOADING && LOADP) return LOADP.then(function () { return pull(how); });
    if (pullBusy) {
      if (how !== 'poll' || pullQueuedMode == null) pullQueuedMode = how;
      if (!pullQueued) {
        pullQueued = pullBusy.then(function () {
          var m = pullQueuedMode; pullQueued = null; pullQueuedMode = null;
          return pull(m);
        }, function () {
          var m = pullQueuedMode; pullQueued = null; pullQueuedMode = null;
          return pull(m);
        });
      }
      return pullQueued;
    }
    var p = doPull(how, false);
    pullBusy = p;
    var clear = function () { if (pullBusy === p) pullBusy = null; };
    p.then(clear, clear);
    return p;
  }
  function pollNow() { pull(true); }
  /* فحص نسخة رخيص الأول: مفيش سحب غير لو النسخة/المؤشر اتحركوا فعلًا */
  function checkAndPull(how) {
    if (verBusy) return verBusy;
    var p = (async function () {
      try {
        var v = await req('/api/version', { timeout: 8000 });
        pollFailN = 0; nextPollAt = 0;
        var moved = +v.version > VER
          || (SEQ != null && v.seq != null && (+v.seq !== SEQ || String(v.epoch) !== String(EPOCH)));
        /* السحب نفسه فشل قبل كده ولسه في فترة التراجع: الـpoll ما يخبطش عليه كل ثانيتين */
        if (moved && how === 'poll' && Date.now() < nextPullAt) return true;
        if (moved) return await pull(how);
        if (mode === 'bad') { okBar(); if (hasPending()) doFlush(); }
        return true;
      } catch (e) {
        var _st = e && e.status;
        var _logged = false; try { _logged = !!(typeof curUser === 'function' && curUser()); } catch (x) {}
        if (_st === 401 || _st === 403 || !_logged) { hideBar(); return false; }   /* مش مسجل دخول ≠ السيرفر وقع */
        pollFailN++;
        nextPollAt = Date.now() + Math.min(60000, 2000 * Math.pow(2, Math.min(pollFailN, 5))) + Math.floor(Math.random() * 500);
        if (hasPending()) setBar('bad', 'مفيش اتصال بالسيرفر — اللي كتبته لسه مش محفوظ');
        else setBar('bad', 'مفيش اتصال بالسيرفر');
        return false;
      }
    })();
    verBusy = p;
    var clear = function () { if (verBusy === p) verBusy = null; };
    p.then(clear, clear);
    return p;
  }
  /* رجوع التركيز للشاشة = فحص نسخة فوري، والسحب بس لو فيه جديد فعلًا */
  try {
    var _focusCheck = function () {
      if (sending || frozen || !TOKEN) return;
      var now = Date.now();
      if (now - lastFocusCheck < 1000) return;   /* focus + visibility بييجوا مع بعض */
      lastFocusCheck = now;
      checkAndPull(true);
    };
    window.addEventListener('focus', _focusCheck);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) _focusCheck(); });
  } catch (e) { }
  function startPoll() {
    clearInterval(pollT);
    pollT = setInterval(function () {
      if (document.hidden || sending || frozen) return;
      if (Date.now() < nextPollAt) return;   /* تراجع تدريجي وقت الانقطاع بدل خبط كل ثانيتين */
      checkAndPull('poll');
    }, 2000);
  }

  /* ---------- شاشة مفيش اتصال ---------- */
  function offlineScreen(msg) {
    css();
    document.body.innerHTML = '<div class="nh-gate"><h2>مفيش اتصال بالسيرفر</h2>' +
      '<p>البرنامج بيقرا ويكتب على السيرفر، فمش بيفتح من غير اتصال — ومفيش نسخة على الجهاز عشان البيانات ما تتفرقش.</p>' +
      '<p>اتأكد إن جهاز السيرفر شغال، وإن الجهاز ده على نفس شبكة المستشفى.<br>العنوان: <code>' + esc2(location.origin || '') + '</code></p>' +
      '<p style="font-size:13px;opacity:.85">لو السيرفر على جهاز المستشفى ومش شغال: افتح البرنامج من <code>start.cmd</code>، أو فعّل «التشغيل التلقائي مع ويندوز» من الإعدادات مرة واحدة عشان يقوم لوحده كل مرة.</p>' +
      '<p style="opacity:.7;font-weight:600">' + esc2(msg || '') + '</p>' +
      '<button onclick="location.reload()">حاول تاني</button></div>';
  }

  /* تحميل مجموعة كسولة واحدة عند فتح صفحتها — دفعات 1000 بتنازل، شريط تقدم،
     دمج من غير ما يغطي تعديل محلي، وبعد الاكتمال بس تبقى قابلة للحذف. */
  /* 0.36.235 phase-2 radical: a heavy collection is NEVER loaded whole.
     ensure() fetches one bounded working window (recent/open rows) through
     /api/list and merges it as known records; the collection stays DEFERRED
     forever, so deletes from a partial view remain impossible and search /
     detail / totals go to the server. */
  var WINDOWED = {};
  var WINDOW_SIZE = { patients: 300, invoices: 300, appts: 500, orders: 300, rxs: 300, admissions: 300,
    er: 200, surgeries: 200, pays: 300, moves: 300, expenses: 200, charges: 300, claims: 200,
    att: 500, attPunch: 500, eiDocs: 200, audit: 200 };
  function mergeKnown(coll, rows) {
    if (!S) return 0;
    if (!Array.isArray(S[coll])) S[coll] = [];
    var have = new Map(S[coll].map(function (x) { return [+x.id, x]; }));
    var b = BASE.get(coll); if (!b) { b = new Map(); BASE.set(coll, b); }
    var sb = SBASE.get(coll); if (!sb) { sb = new Map(); SBASE.set(coll, sb); }
    var n = 0;
    (rows || []).forEach(function (row) {
      var id = +row.id, j = JSON.stringify(row);
      if (!b.has(id)) b.set(id, j);
      if (!sb.has(id)) sb.set(id, j);
      if (!have.has(id)) { S[coll].push(row); have.set(id, row); n++; }
    });
    /* hard cap: browser working set stays bounded even after many searches */
    var cap = (WINDOW_SIZE[coll] || 300) * 4;
    if (S[coll].length > cap) {
      /* evict clean known rows only — dirty/new rows are never dropped */
      var excess = S[coll].length - cap, kept = [];
      for (var i = 0; i < S[coll].length; i++) {
        var row = S[coll][i], id = +row.id;
        if (excess > 0 && b.has(id) && b.get(id) === JSON.stringify(row)) { excess--; b.delete(id); sb.delete(id); continue; }
        kept.push(row);
      }
      S[coll] = kept;
    }
    return n;
  }
  function loadColl(coll, gen) {
    if (!DEFERRED.has(coll)) return Promise.resolve(true);
    if (WINDOWED[coll]) return Promise.resolve(true);
    if (ENSURE_P[coll]) return ENSURE_P[coll];
    ENSURE_P[coll] = (async function () {
      LOADING = true; LOADCOLL = coll; LOADPCT = 30;
      setBar('work', 'بيحمّل ' + (COLL_AR[coll] || coll) + '…'); prog(30, 'بيحمّل ' + (COLL_AR[coll] || coll));
      try {
        var r = await req('/api/list?coll=' + encodeURIComponent(coll) + '&page=1&size=' + (WINDOW_SIZE[coll] || 300), { timeout: 30000 });
        if (gen !== GEN || !TOKEN) return false;
        mergeKnown(coll, r.rows || []);
        if (r.total != null) LAZY_COUNTS[coll] = +r.total;
        WINDOWED[coll] = 1;
        LOADPCT = 100; LOADCOLL = '';
        prog(100, 'جاهز ✅'); okBar();
        return true;
      } catch (e) {
        LOADCOLL = '';
        setBar('bad', 'تحميل ' + (COLL_AR[coll] || coll) + ' وقف — حاول تاني من نفس الصفحة');
        return false;
      } finally { delete ENSURE_P[coll]; if (!Object.keys(ENSURE_P).length) { LOADING = false; LOADP = null; } }
    })();
    LOADP = ENSURE_P[coll];
    return ENSURE_P[coll];
  }
  function startDeferredLoad(deferred, gen) {
    /* 0.36.232: ما عادش تحميل تلقائي لكل الثقيل — تسجيل الكسول بس */
    (deferred || []).forEach(function (d) { LAZY_COUNTS[d.coll] = +d.count || 0; });
    return Promise.resolve(true);
  }
  /* مسح حالة الجلسة من الذاكرة: بيانات وأساسات وصلاحيات ومؤشر — المستخدم الجاي يبدأ من السيرفر نضيف */
  function resetSessionState() {
    S = null; BASE = new Map(); SBASE = new Map(); SEEN = {}; VER = 0; DEFERRED = new Set(); LAZY_COUNTS = {}; ENSURE_P = {}; LOADING = false; LOADP = null; LOADPCT = 0; LOADCOLL = '';
    SEQ = null; EPOCH = null; SIG = null; WRITABLE = undefined; frozen = null; SAVE_DIRTY = false; WINDOWED = {};
    MB = { cfg: 'null', govs: 'null', ids: 'null' };
    pullFailN = 0; pollFailN = 0; nextPollAt = 0; nextPullAt = 0;
    if (pullRetryT) { clearTimeout(pullRetryT); pullRetryT = null; }
    GEN++;   /* أي سحب لسه طاير من الجلسة القديمة رده بيترمي */
  }
  /* ---------- الواجهة اللي البرنامج بيستخدمها ---------- */
  var NH = window.NH = {
    state: function () { return S; },
    init: function (s) { S = s; if (!BASE.size) setBase({}); },
    users: function () { return USERS; },
    session: function () { try { return JSON.parse(localStorage.getItem(SKEY)); } catch (e) { return null; } },
    setSession: function (u) { var n = Date.now(); localStorage.setItem(SKEY, JSON.stringify({ u: u, t: n, last: n })); },
    clearSession: function () {
      /* الخروج بيتبعت بالتوكن قبل ما يتمسح — كان بيتمسح الأول فالطلب بيروح من غير توكن
         والجلسة بتفضل عايشة على السيرفر. */
      var _tok = TOKEN;
      if (_tok) {
        try { req('/api/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + _tok } }).catch(function () {}); } catch (e) {}
      }
      localStorage.removeItem(SKEY); localStorage.removeItem(TK); TOKEN = '';
      resetSessionState();
    },
    slot: function () { return SLOT; },
    needSetup: function () { return NEEDSETUP; },
    usersCount: function () { return HELLOUSERS; },
    /* 0.36.96: خانة إنشاء حساب المطور — السيرفر هو اللي بيقول هل مسموح (loopback + مفيش حساب مطور) */
    devSetup: function () { return !!DEVREADY; },
    devInit: async function (pass) {
      try {
        var r = await req('/api/dev/init', { method: 'POST', body: JSON.stringify({ p: String(pass || '') }) });
        DEVREADY = false;
        return { ok: true, u: (r && r.u) || 'gama' };
      } catch (e) { return { ok: false, msg: (e.body && e.body.error) || e.message || 'مش عارف أعمل الحساب' }; }
    },
    version: function () { return VER; },
    pending: hasPending,
    online: function () { return mode === 'ok' || mode === 'work'; },

    save: function (s) { if (s) S = s; SAVE_DIRTY = true; flush(120); },
    /* 0.36.134: قفل السجل المفتوح للتعديل */
    lock: function (coll, id) { return req('/api/lock', { method: 'POST', body: JSON.stringify({ coll: coll, id: id }) }).catch(function () { return null; }); },
    unlock: function (coll, id) { return req('/api/unlock', { method: 'POST', body: JSON.stringify({ coll: coll, id: id }) }).catch(function () { return null; }); },
    /* حضور الشات: [{u,name,role,empId,chatId,last}] لجلسات آخر ١٥٠ ثانية — [] عند أي خطأ/أوفلاين */
    presence: async function () { try { var r = await req('/api/presence', { timeout: 8000 }); return (r && r.users) || []; } catch (e) { return []; } },

    /* 0.10.0 — تحديث البرنامج */
    hello: async function () { return await req('/api/hello', { timeout: 6000 }); },
    updateCheck: async function () {
      try { return await req('/api/update/check', { method: 'POST', body: '{}', timeout: 30000 }); }
      catch (e) { return { ok: false, error: (e && e.message) || 'خطأ' }; }
    },
    updateInfo: async function () { try { return await req('/api/update/info', { timeout: 20000 }); } catch (e) { return { ok: false, error: (e && e.message) || 'خطأ' }; } },
    updateFromFile: async function (file, sha256) {
      try {
        var _h = { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/zip' };
        try { var _dfp2 = localStorage.getItem('nahhas.dev.fp') || ''; if (_dfp2) _h['x-nh-dev'] = _dfp2; } catch (e) {}
        if (sha256) _h['x-nh-sha256'] = String(sha256).trim().toLowerCase();
        const r = await fetch('/api/update/file', { method: 'POST', headers: _h, body: file });
        const j = await r.json().catch(function () { return {}; });
        if (!r.ok) return { ok: false, error: (j && (j.error || j.msg)) || ('HTTP ' + r.status) };
        return j;
      } catch (e) { return { ok: false, error: (e && e.message) || 'خطأ' }; }
    },
    backupVerify: async function () { try { return await req('/api/backup/verify', { method: 'POST', body: '{}', timeout: 60000 }); } catch (e) { return { ok: false, error: (e && e.message) || 'خطأ' }; } },
    devices: async function () { try { return await req('/api/devices'); } catch (e) { return { ok: false, error: (e && (e.body && e.body.error)) || e.message }; } },
    devAction: async function (fp, action, on, limit) {
      var _me = ''; try { _me = localStorage.getItem('nahhas.dev.fp') || ''; } catch (e) {}
      try { return await req('/api/devices/action', { method: 'POST', body: JSON.stringify({ fp: fp || _me, action: action, on: !!on, limit: limit }) }); } catch (e) { return { ok: false, error: (e && (e.body && e.body.error)) || e.message }; } },
    diag: async function () { try { return await req('/api/diag', { timeout: 15000 }); } catch (e) { return { ok: false, error: (e && e.message) || 'خطأ' }; } },
    serviceStatus: async function () { try { return await req('/api/service/status', { timeout: 20000 }); } catch (e) { return { ok: false, error: (e && e.message) || 'خطأ' }; } },
    serviceInstall: async function () { try { return await req('/api/service/install', { method: 'POST', body: '{}', timeout: 60000 }); } catch (e) { return { ok: false, error: (e && e.message) || 'خطأ' }; } },
    serviceRemove: async function () { try { return await req('/api/service/remove', { method: 'POST', body: '{}', timeout: 60000 }); } catch (e) { return { ok: false, error: (e && e.message) || 'خطأ' }; } },
    updateApply: async function () {
      try { return await req('/api/update/apply', { method: 'POST', body: '{}', timeout: 180000 }); }
      catch (e) { return { ok: false, error: (e && e.message) || 'خطأ' }; }
    },
    updateRollback: async function () {
      try { return await req('/api/update/rollback', { method: 'POST', body: '{}', timeout: 180000 }); }
      catch (e) { return { ok: false, error: (e && e.message) || 'خطأ' }; }
    },

    /* 0.36.197: توليد UUID للفاتورة الإلكترونية — السيرفر هو اللي بيقرر، والجهاز بياخد نتيجته */
    eiIssue: async function (inv, serial) {
      return await req('/api/ei/issue', { method: 'POST', body: JSON.stringify({ inv: +inv, serial: String(serial || '') }) });
    },
    /* 0.36.197: سحب فوري بعد عملية على السيرفر عشان الشاشة تعرض الحقيقة */
    refresh: async function () { return await pull(true); },
    login: async function (u, p) {
      try {
        /* 0.36.83: بصمة جهاز ثابتة (مش IP) للحد الأقصى 14 جهاز وللحجب والطرد */
        var _fp = '';
        try {
          _fp = localStorage.getItem('nahhas.dev.fp') || '';
          if (!_fp || _fp.length < 32) { var _a = new Uint8Array(32); crypto.getRandomValues(_a); _fp = 'fp-' + Array.from(_a).map(function (x) { return x.toString(16).padStart(2, '0'); }).join(''); localStorage.setItem('nahhas.dev.fp', _fp); }
        } catch (e) {}
        var _dn = '';
        try { _dn = localStorage.getItem('nahhas.dev.name') || ''; } catch (e) {}
        var r = await req('/api/login', { method: 'POST', body: JSON.stringify({ u: u, p: p, dev: _fp, devName: _dn, agent: navigator.userAgent || '' }) });
        /* تبديل مستخدم من غير خروج: جلسة القديم بتتقفل وحالته بتتمسح قبل ما الجديد يبدأ */
        var _oldTok = TOKEN;
        if (_oldTok && _oldTok !== r.token) {
          try { req('/api/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + _oldTok } }).catch(function () {}); } catch (e) {}
        }
        resetSessionState();
        TOKEN = r.token; localStorage.setItem(TK, TOKEN);
        USERS = { ver: 1, users: r.users || [] };
        await NH.loadState();
        okBar();
        return { ok: true, u: r.u };
      } catch (e) {
        return { ok: false, msg: (e.body && e.body.msg) || e.message || 'مش عارف أسجل دخول' };
      }
    },

    /* 0.36.107: تنزيل نسخة احتياطية مشفرة من السيرفر (المفتاح على السيرفر — مفيش باسورد على المستخدم) */
    backupFile: async function () {
      var h = {}; if (TOKEN) h['Authorization'] = 'Bearer ' + TOKEN; try { var _d3 = localStorage.getItem('nahhas.dev.fp') || ''; if (_d3) h['x-nh-dev'] = _d3; } catch (e) {}
      var r = await fetch('/api/backup', { method: 'GET', headers: h, cache: 'no-store' });
      if (!r.ok) { var j = null; try { j = await r.json(); } catch (e) {} throw new Error((j && (j.error || j.msg)) || ('HTTP ' + r.status)); }
      var b = await r.blob();
      var cd = r.headers.get('content-disposition') || '';
      var m = /filename="([^"]+)"/.exec(cd);
      return { blob: b, name: (m && m[1]) || ('nahhas-backup-' + Date.now() + '.nhbak'), size: b.size };
    },
    /* 0.36.107: استرجاع ملف نسخة مشفرة — بمفاتيح السيرفر، أو بمفتاح الاسترجاع لو المستخدم لصقه */
    restoreUpload: async function (buf, reckey) {
      var h = { 'Content-Type': 'application/octet-stream' };
      if (TOKEN) h['Authorization'] = 'Bearer ' + TOKEN;
      try { var _d4 = localStorage.getItem('nahhas.dev.fp') || ''; if (_d4) h['x-nh-dev'] = _d4; } catch (e) {}
      if (reckey) h['x-nh-reckey'] = String(reckey);
      var r = await fetch('/api/restore', { method: 'POST', headers: h, body: buf, cache: 'no-store' });
      var j = null; try { j = await r.json(); } catch (e) {}
      if (!r.ok || !(j && j.ok)) {
        var er = new Error((j && (j.error || j.msg)) || ('HTTP ' + r.status));
        er.status = r.status; er.body = j; er.needKey = !!(j && j.needKey);
        throw er;
      }
      return j;
    },
    /* 0.36.112: جدول النسخ الاحتياطي */
    bkSched: async function () { try { return await req('/api/bk/sched'); } catch (e) { return null; } },
    bkSchedSave: async function (c) {
      try { return await req('/api/bk/sched', { method: 'POST', body: JSON.stringify(c) }); }
      catch (e) { return { ok: false, error: (e.body && e.body.error) || e.message }; }
    },
    bkRun: async function (what) {
      try { return await req('/api/bk/run', { method: 'POST', body: JSON.stringify({ what: what }) }); }
      catch (e) { return { ok: false, error: (e.body && e.body.error) || e.message }; }
    },

    bkKeyStatus: async function () { try { return await req('/api/bk/key'); } catch (e) { return null; } },
    bkKeyShow: async function () {
      try { return await req('/api/bk/key/show', { method: 'POST', body: '{}' }); }
      catch (e) { return { ok: false, error: (e.body && e.body.error) || e.message }; }
    },
    bkKeyRegen: async function (word) {
      try { return await req('/api/bk/key/regen', { method: 'POST', body: JSON.stringify({ confirm: String(word || '') }) }); }
      catch (e) { return { ok: false, error: (e.body && e.body.error) || e.message }; }
    },

    /* 0.36.106: أحداث السيرفر (تحديث/رجوع/فتح قاعدة) لمركز النشاط */
    srvAudit: async function () {
      try { var r = await req('/api/audit'); return (r && r.rows) || []; } catch (e) { return null; }
    },

    /* 0.36.105: تغيير كلمة سر حساب المطور من صفحته */
    devPass: async function (oldP, newP) {
      try {
        var r = await req('/api/dev/password', { method: 'POST', body: JSON.stringify({ old: String(oldP || ''), new: String(newP || '') }) });
        return { ok: !!(r && r.ok), relogin: !!(r && r.relogin) };
      } catch (e) { return { ok: false, msg: (e.body && e.body.error) || 'مش عارف أغيّر كلمة السر' }; }
    },

    verify: async function (pass) {
      try { var r = await req('/api/verify', { method: 'POST', body: JSON.stringify({ p: String(pass) }) }); return !!r.ok; }
      catch (e) { return false; }
    },

    saveUsers: function (x) {
      USERS = x;
      /* 0.36.220: بنرجع Promise بالنتيجة — إنشاء أول مدير لازم يستنى الحفظ قبل الدخول، والخطأ يظهر مش يضيع */
      return req('/api/users', { method: 'POST', body: JSON.stringify({ users: x.users }) }).then(function (r) {
        if (r && r.users) USERS = { ver: 1, users: r.users };
        NEEDSETUP = false;
        return { ok: true };
      }).catch(function (e) {
        var msg = (e.body && e.body.error) || 'مش عارف أحفظ المستخدمين على السيرفر';
        if (typeof warn === 'function') warn(msg, 'المستخدمين');
        return { ok: false, msg: msg };
      });
    },

    loading: function () { return LOADING; },
    lazy: function () { return [...DEFERRED]; },
    lazyCounts: function () { return Object.assign({}, LAZY_COUNTS); },
    loaded: function (c) { return !DEFERRED.has(c); },
    ensure: async function (colls) {
      var need = (colls || []).filter(function (c) { return DEFERRED.has(c); });
      if (!need.length || !S) return true;
      var gen = GEN, okAll = true;
      for (var i = 0; i < need.length; i++) { if (!await loadColl(need[i], gen)) okAll = false; }
      return okAll;
    },
    list: async function (coll, o) {
      o = o || {};
      var qs = '?coll=' + encodeURIComponent(coll) + '&page=' + (+o.page || 1) + '&size=' + (+o.size || 30)
        + (o.q ? '&q=' + encodeURIComponent(o.q) : '') + (o.from ? '&from=' + o.from : '')
        + (o.to ? '&to=' + o.to : '') + (o.status ? '&status=' + encodeURIComponent(o.status) : '')
        + (o.patient != null ? '&patient=' + (+o.patient) : '')
        + (o.gov ? '&gov=' + encodeURIComponent(o.gov) : '') + (o.markaz ? '&markaz=' + encodeURIComponent(o.markaz) : '')
        + (o.clinic != null && o.clinic !== '' ? '&clinic=' + encodeURIComponent(o.clinic) : '')
        + (o.doctor != null && o.doctor !== '' ? '&doctor=' + encodeURIComponent(o.doctor) : '')
        + (o.emp != null && o.emp !== '' ? '&emp=' + encodeURIComponent(o.emp) : '')
        + (o.invoice != null && o.invoice !== '' ? '&invoice=' + encodeURIComponent(o.invoice) : '')
        + (o.sort ? '&sort=' + encodeURIComponent(o.sort) : '') + (o.agg ? '&agg=1' : '');
      var r = await req('/api/list' + qs, { timeout: 30000 });
      if (r && r.rows) mergeKnown(coll, r.rows);
      if (r && r.total != null) LAZY_COUNTS[coll] = +r.total;
      return r;
    },
    record: async function (coll, id) {
      var r = await req('/api/record?coll=' + encodeURIComponent(coll) + '&id=' + (+id), { timeout: 30000 });
      if (r && r.row) mergeKnown(coll, [r.row]);
      return r && r.row;
    },
    agg: async function (kind, month) {
      var d = new Date(), ds = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
      var r = await req('/api/agg?kind=' + encodeURIComponent(kind || 'reports') + '&month=' + encodeURIComponent(month || ds.slice(0, 7)) + '&date=' + ds, { timeout: 30000 });
      window.__NH_AGG = (r && r.agg) || null;
      return window.__NH_AGG;
    },
    windowed: function () { return Object.keys(WINDOWED); },
    kpis: async function () {
      try {
        var d = new Date(), ds = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
        var r = await req('/api/home-kpis?date=' + ds, { timeout: 30000 });
        window.__NH_KPIS = (r && r.kpis) || null;
        return window.__NH_KPIS;
      } catch (e) { return null; }
    },
    loadState: async function () {
      var myGen = ++GEN;   /* تحميل كامل جديد بيبطل أي سحب لسه طاير من قبل */
      setBar('work', 'بيفتح البرنامج…'); prog(2,'الاتصال بالسيرفر');
      /* كاش الجهاز: لو فيه نسخة محفوظة لنفس المستخدم والسيرفر، نفتح منها فورًا
         وبعدين دلتا التغييرات بس — مفيش تحميل كامل كل مرة */
      try{
        var _meta=await cacheGet(cacheKey()+'|meta');
        if(_meta&&_meta.epoch){
          var _v=await req('/api/version',{timeout:8000}).catch(function(){return null});
          if(_v&&_v.epoch===_meta.epoch&&+_v.seq>=+(_meta.seq||0)){
            prog(10,'بيانات محفوظة على الجهاز، جاري تحديث التغييرات');
            var _S=JSON.parse(_meta.rest||'{}');
            var _HEAVY=['patients','appts','admissions','er','surgeries','invoices','pays','orders','rxs','moves','expenses','charges','claims','att','attPunch','eiDocs','audit'];
            var _oldCache=!Array.isArray(_meta.lazy);
            for(var _i=0;_i<(_meta.colls||[]).length;_i++){var _c=_meta.colls[_i];
              if(_oldCache&&_HEAVY.indexOf(_c)>=0){_S[_c]=[];continue}   /* كاش قديم كامل: الثقيل ما يتفكش عند الدخول */
              var _rows=await cacheGet(cacheKey()+'|'+_c);
              _S[_c]=_rows?JSON.parse(_rows):[];
              prog(10+Math.floor(80*(_i+1)/Math.max(1,_meta.colls.length)),'بيفتح '+(COLL_AR[_c]||_c)+' من الجهاز');
              await sleep(0)}
            S=_S;USERS=_meta.users||{ver:1,users:[]};VER=+_meta.ver||0;
            WRITABLE=_meta.writable;SEQ=_meta.seq;EPOCH=_meta.epoch;SIG=_meta.sig;
            BASE=new Map();SBASE=new Map();SEEN={};
            /* كاش جزئي (كسول) لازم يرجع جزئي — مجموعة ما اتحملتش ما تبقاش SEEN */
            var _lazyArr=Array.isArray(_meta.lazy)?_meta.lazy:null;
            var _seenArr=Array.isArray(_meta.seen)?_meta.seen:null;
            for(var _j=0;_j<colls().length;_j++){var _cc=colls()[_j];
              if(!_seenArr||_seenArr.indexOf(_cc)>=0)SEEN[_cc]=1;
              var _m=new Map(),_sb=new Map();
              (S[_cc]||[]).forEach(function(r){var j=JSON.stringify(r);_m.set(+r.id,j);_sb.set(+r.id,j)});
              BASE.set(_cc,_m);SBASE.set(_cc,_sb);await sleep(0)}
            MB={cfg:JSON.stringify(S.cfg||null),govs:JSON.stringify(S.govs||null),ids:JSON.stringify(S._id||null)};
            DEFERRED=new Set(_lazyArr||_HEAVY);LAZY_COUNTS=_meta.counts||{};LOADING=false;
            prog(95,'بيحدّث التغييرات من السيرفر');
            NH.kpis().then(function(){safeRender()});
            pull(true).then(function(){prog(100,'جاهز ✅');cacheSave()}).catch(function(){prog(100,'جاهز ✅')});
            return {ok:true,cached:true,version:VER};
          }
        }
      }catch(e){}
      var _bd = new Date(), _bds = _bd.getFullYear() + '-' + String(_bd.getMonth() + 1).padStart(2, '0') + '-' + String(_bd.getDate()).padStart(2, '0');
      var r = await req('/api/bootstrap?date=' + _bds, { timeout: 180000 });
      VER = +r.version || 0;
      setCursor(r);
      if (r.lan && r.lan.length) LAN = r.lan;
      if (+r.port) SPORT = +r.port;
      /* 0.36.195: لازم نعرف المجموعات المسموح بيها من أول تحميل — كانت بتتعرف بس جوه pull،
         وأول حفظ على قاعدة فاضية كان بيتخطى كله بصمت */
      WRITABLE = (r.writable === undefined) ? undefined : r.writable;
      S = r.state && Object.keys(r.state).length ? r.state : null;
      USERS = { ver: 1, users: r.users || [] };
      /* أساسات نضيفة: اللي شايفه المستخدم دلوقتي هو اللي وصل في التحميل ده بالظبط */
      BASE = new Map(); SBASE = new Map(); SEEN = {};
      setBase(S || {});
      if (!S) { S = (typeof emptyState === 'function') ? emptyState() : {}; flush(50); }
      /* المجموعات الثقيلة: فاضية دلوقتي وبتتملى دفعات في الخلفية بعد ما الشاشة تفتح */
      var deferred = Array.isArray(r.deferred) ? r.deferred : [];
      DEFERRED = new Set(deferred.map(function (d) { return d.coll; }));
      deferred.forEach(function (d) { if (!Array.isArray(S[d.coll])) S[d.coll] = []; delete SEEN[d.coll]; });
      startDeferredLoad(deferred, myGen);   /* تسجيل الكسول بس — مفيش تحميل تاريخ عند الدخول */
      /* شريحة اليوم: شغل النهاردة بس (مواعيد/فواتير/مرضاهم) عشان الرئيسية والاستقبال */
      if (r.today && typeof r.today === 'object') {
        Object.keys(r.today).forEach(function (c) {
          if (!Array.isArray(S[c])) S[c] = [];
          var have = new Set(S[c].map(function (x) { return +x.id; }));
          var b = BASE.get(c); if (!b) { b = new Map(); BASE.set(c, b); }
          var sb = SBASE.get(c); if (!sb) { sb = new Map(); SBASE.set(c, sb); }
          (r.today[c] || []).forEach(function (row) {
            var j = JSON.stringify(row);
            if (!b.has(+row.id)) b.set(+row.id, j);
            if (!sb.has(+row.id)) sb.set(+row.id, j);
            if (!have.has(+row.id) && !row.deleted) { S[c].push(row); have.add(+row.id); }
          });
        });
      }
      prog(100, 'جاهز ✅ — التاريخ بيتحمّل عند فتح صفحته');
      NH.kpis().then(function () { safeRender(); });
      cacheSave();
      if (!localStorage.getItem(DEVK)) {
        try { var d = await req('/api/device', { method: 'POST' }); localStorage.setItem(DEVK, String(d.slot)); } catch (e) {}
      }
      SLOT = +(localStorage.getItem(DEVK) || 0) || 0;
      return r;
    },

    /* 0.36.111: نفس ملف .nhbak المشفر المضغوط اللي بتيجي من السيرفر — فورمات واحد في كل حاجة.
       (قبل كده كانت الدالة دي بتقرا رد /api/backup كأنه JSON، والرد بقى ملف خام، فكانت بتنزّل ملف فاضي) */
    backupDownload: async function () {
      try {
        var r = await NH.backupFile();
        var a = document.createElement('a'); a.href = URL.createObjectURL(r.blob); a.download = r.name;
        document.body.appendChild(a); a.click();
        setTimeout(function () { try { URL.revokeObjectURL(a.href); a.remove(); } catch (e) {} }, 2500);
        try { localStorage.setItem('nahhas.backup.at', String(Date.now())); } catch (e) {}
        return r.name;
      } catch (e) {
        if (typeof warn === 'function') warn((e.body && e.body.error) || e.message || 'مش عارف أجيب النسخة من السيرفر', 'النسخة');
        return null;
      }
    },

    restore: async function (payload) {
      try {
        await req('/api/restore', { method: 'POST', body: JSON.stringify({ payload: payload }), timeout: 120000 });
        frozen = null;
        await NH.loadState();
        return { ok: true };
      } catch (e) { return { ok: false, msg: (e.body && e.body.error) || 'مش عارف أرجّع النسخة' }; }
    },

    boot: async function () {
      css(); bar();
      var hello = null;
      for (var i = 0; i < 4; i++) {
        try { hello = await req('/api/hello', { timeout: 6000 }); break; } catch (e) { await sleep(500); }
      }
      if (!hello) { offlineScreen(); return; }
      NEEDSETUP = !!hello.setup; HELLOUSERS = +hello.users || 0;
      DEVREADY = !!hello.devSetup;
      try { showDbWarn(hello.dbWarn); } catch (e) { }
      if (TOKEN) {
        try { await NH.loadState(); }
        catch (e) {
          if (e.status === 401) { TOKEN = ''; localStorage.removeItem(TK); resetSessionState(); }
          else { offlineScreen(e.message); return; }
        }
      }
      booted = true;
      try { if (typeof window.applyUI === 'function') window.applyUI(); } catch (e) {}
      try { if (typeof window.bootAuth === 'function') window.bootAuth(); } catch (e) { console.error(e); }
      if (!S) setBar('idle', 'مستنى تسجيل الدخول');
      else if (typeof curUser === 'function' && curUser()) okBar();
      else setBar('idle', 'مستنى تسجيل الدخول');
      startPoll();
    }
  };

  /* ---------- إضافات على الواجهة ---------- */
  window.nhRetry = function () { failN = 0; frozen = null; if (hasPending()) doFlush(); else pull(true); };
  window.nhPending = hasPending;
  /* خطاف اختبار بس — ما بيشتغلش غير لو الصفحة عرّفت العلم ده قبل تحميل الملف */
  if (window.__NH_TEST__) {
    NH._test = {
      applyDelta: applyDelta, mergeRemote: mergeRemote, buildPayload: buildPayload,
      esc2: esc2, norm: norm, phantomConflict: phantomConflict, conflictFieldsHtml: conflictFieldsHtml, dbWarnHtml: dbWarnHtml, colls: colls,
      setCtx: function (o) {
        S = o.S; BASE = o.BASE; SBASE = o.SBASE; MB = o.MB; SEEN = o.SEEN || {};
        VER = o.VER || 0; SEQ = o.SEQ == null ? null : o.SEQ;
        EPOCH = o.EPOCH == null ? null : o.EPOCH; SIG = o.SIG == null ? null : o.SIG;
        WRITABLE = o.WRITABLE;
        if (o.DEFERRED) DEFERRED = new Set(o.DEFERRED);
        if (o.LAZY_COUNTS) LAZY_COUNTS = o.LAZY_COUNTS;
      },
      getCtx: function () {
        return { S: S, BASE: BASE, SBASE: SBASE, MB: MB, SEEN: SEEN, VER: VER, SEQ: SEQ, EPOCH: EPOCH, SIG: SIG, WRITABLE: WRITABLE, DEFERRED: [...DEFERRED], LAZY_COUNTS: LAZY_COUNTS };
      }
    };
  }

  /* ---------- السحابة: نسخة يومية مشفّرة على Firebase ---------- */
  var CL = null;
  function clKb(n) { return n ? Math.round(n / 1024) + ' كيلو' : '—'; }
  function clDate(t) {
    if (!t) return '';
    try { var d = new Date(t); return d.toLocaleDateString('ar-EG') + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); }
    catch (e) { return ''; }
  }
  function clLine(c) {
    if (!c) return 'بحمّل الحالة…';
    if (!c.email || !c.hasPass || !c.hasPhrase) return 'مش مظبوطة — محتاجة إعداد مرة واحدة (الخطوات في CLOUD-SETUP-AR.txt).';
    if (!c.on) return 'الرفع الليلي متوقف.';
    if (c.todayDone) return 'تمام — نسخة النهاردة مرفوعة (' + clKb(c.lastSize) + ').';
    if (c.lastErr) return 'آخر محاولة فشلت: ' + esc2(c.lastErr) + ' — هيحاول تاني لوحده.';
    return 'مظبوطة — آخر نسخة مرفوعة: ' + esc2(c.lastDate || 'لسه مفيش') + '.';
  }
  function clBody() {
    var c = CL;
    var h = '<p class=hint>الحالة: <b>' + clLine(c) + '</b></p>';
    if (!c) return h;
    if (!c.email || !c.hasPass || !c.hasPhrase) {
      h += '<form onsubmit="return cloudSaveCfg(event)">' +
        '<input name=email type=email dir=ltr placeholder="إيميل حساب النسخ" value="' + esc2(c.email || '') + '" required>' +
        '<input name=pass type=password dir=ltr placeholder="كلمة سر حساب النسخ" required>' +
        '<input name=phrase type=password dir=ltr placeholder="كلمة سر التشفير — اكتبها واحفظها في مكان آمن" required>' +
        '<input name=keep type=number min=1 max=60 value="' + (+c.keep || 14) + '" placeholder="عدد الأيام على السحابة">' +
        '<button class=add>حفظ وتشغيل</button></form>' +
        '<p class=hint>كلمة سر التشفير هي مفتاح النسخ: من غيرها مفيش حد يقدر يفتح النسخة السحابية، ولا إحنا. لو ضاعت، النسخ القديمة مش هتتفتح.</p>';
      return h;
    }
    h += '<p class=hint>الحساب: <b dir=ltr>' + esc2(c.email) + '</b> · بتفضل على السحابة <b>' + (+c.keep || 0) + '</b> يوم · آخر رفع: <b>' + esc2(clDate(c.lastOk) || 'لسه مفيش') + '</b></p>';
    h += '<p><button class=add onclick="cloudNow()">⬆ ارفع نسخة دلوقتي</button> ' +
      '<button class="add grey" onclick="cloudList()">☁ النسخ اللي على السحابة</button> ' +
      '<button class="add grey" onclick="cloudTest()">اختبر الاتصال</button></p>';
    h += c.on
      ? '<p><button class="add grey" onclick="cloudToggle(0)">وقّف الرفع الليلي</button></p>'
      : '<p><button class=add onclick="cloudToggle(1)">شغّل الرفع الليلي</button></p>';
    h += '<div id="nh-cloud-list"></div>';
    return h;
  }
  function clPaint() {
    var b = document.getElementById('nh-cloud-body');
    if (b) b.innerHTML = clBody();
  }
  async function clLoad() {
    try { CL = await req('/api/cloud', { timeout: 15000 }); } catch (e) { CL = { on: false, lastErr: e.message }; }
    clPaint();
  }
  function clMsg(t) { try { toast(t); } catch (e) { alert(t); } }
  window.cloudSaveCfg = async function (ev) {
    ev.preventDefault();
    var f = new FormData(ev.target);
    var body = { email: String(f.get('email') || '').trim(), pass: String(f.get('pass') || ''), phrase: String(f.get('phrase') || ''), keep: +f.get('keep') || 14, on: true };
    try { var r = await req('/api/cloud/config', { method: 'POST', body: JSON.stringify(body), timeout: 30000 }); CL = r.status; clPaint(); clMsg('اتظبطت — الرفع الليلي شغال'); }
    catch (e) { clMsg(e.message); clLoad(); }
  };
  window.cloudToggle = async function (v) {
    try { var r = await req('/api/cloud/config', { method: 'POST', body: JSON.stringify({ on: !!v }), timeout: 30000 }); CL = r.status; clPaint(); }
    catch (e) { clMsg(e.message); }
  };
  window.cloudTest = async function () {
    clMsg('بجرب الاتصال…');
    try { var r = await req('/api/cloud/test', { method: 'POST', body: '{}', timeout: 40000 }); clMsg(r.msg || 'الاتصال شغال'); }
    catch (e) { clMsg('فشل: ' + e.message); }
    clLoad();
  };
  window.cloudNow = async function () {
    clMsg('برفع نسخة…');
    try { var r = await req('/api/cloud/now', { method: 'POST', body: '{}', timeout: 180000 }); CL = r.status; clPaint(); clMsg('اترفعت: ' + r.result.date + ' · ' + r.result.parts + ' قطعة'); }
    catch (e) { clMsg('فشل: ' + e.message); clLoad(); }
  };
  window.cloudList = async function () {
    var box = document.getElementById('nh-cloud-list');
    if (box) box.innerHTML = '<p class=hint>بحمّل…</p>';
    try {
      var r = await req('/api/cloud/list', { timeout: 40000 });
      var rows = (r.list || []).filter(function (x) { return /^[0-9][0-9-]*$/.test(String(x.date || '')); }).map(function (x) {
        return '<tr><td dir=ltr>' + esc2(x.date) + '</td><td>' + clKb(x.size) + '</td><td>' + (+x.parts || 0) + '</td>' +
          '<td><button class="add sm" onclick="cloudRestore(\'' + x.date + '\')">رجّع النسخة دي</button></td></tr>';
      }).join('');
      if (box) box.innerHTML = rows
        ? '<table class=grid><tr><th>التاريخ</th><th>الحجم</th><th>قطع</th><th></th></tr>' + rows + '</table>'
        : '<p class=hint>مفيش نسخ على السحابة لسه.</p>';
    } catch (e) { if (box) box.innerHTML = '<p class=hint>فشل: ' + esc2(e.message) + '</p>'; }
  };
  window.cloudRestore = async function (date) {
    var ok = confirm('هترجع بيانات السيرفر لنسخة يوم ' + date + '.\nكل اللي اتعمل بعد التاريخ ده هيتشال.\n\nخد نسخة محلية الأول لو مش متأكد. نكمل؟');
    if (!ok) return;
    clMsg('برجع من النسخة السحابية…');
    try {
      await req('/api/cloud/restore', { method: 'POST', body: JSON.stringify({ date: date }), timeout: 180000 });
      clMsg('رجعت — البرنامج هيعيد التحميل');
      setTimeout(function () { location.reload(); }, 800);
    } catch (e) { clMsg('فشل: ' + e.message); }
  };

  /* لوحة حالة السيرفر جوه الإعدادات (بدل لوحة السحابة القديمة) */  /* لوحة حالة السيرفر جوه الإعدادات (بدل لوحة السحابة القديمة) */
  /* ---------- لوحة النسخ الاحتياطي (نسخة السيرفر) ---------- */
  var BK = null;
  function clEsc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (m) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[m]; }); }
  function clKb(n) { n = +n || 0; return n < 1024 ? n + ' بايت' : (n < 1048576 ? (n / 1024).toFixed(0) + ' كيلو' : (n / 1048576).toFixed(1) + ' ميجا'); }
  function clDate(s) { try { return new Date(s).toLocaleString('ar-EG'); } catch (e) { return String(s || ''); } }
  function clOk(v) { return v ? '<b style="color:#1F7A3F">تمام ✅</b>' : '<b style="color:#B42318">فشل ⚠</b>'; }
  function hhmmOf(t) { var m = /^([0-2]?\d):([0-5]\d)$/.exec(String(t || '')); return m ? (m[1].length < 2 ? '0' + m[1] : m[1]) + ':' + m[2] : '23:00'; }

  /* لوحة الحالة: آخر نسخة محلية / آخر رفع خارجي / آخر خطأ */
  function bkBody() {
    var c = BK;
    if (!c) return '<p class=hint>بحمّل…</p>';
    var L = c.local || {}, M = c.mail || {}, E = c.enc || {}, V = c.verify || null;
    var rows = '';
    rows += '<tr><td>آخر نسخة محلية (على الجهاز)</td><td>' + (L.last ? clDate(L.last.at) + ' · ' + clKb(L.last.size) : 'لسه مفيش') + '</td></tr>';
    rows += '<tr><td>آخر نقل للمكان اللي انت اخترته</td><td>' + (L.copy && L.copy.day
      ? (L.copy.ok ? clOk(1) + ' · ' + clDate(L.copy.at) + ' · <span dir=ltr>' + clEsc(L.copy.dir || '') + '</span>' + (L.copy.enc ? ' · مشفّرة 🔒' : '')
        : clOk(0) + ' · ' + clDate(L.copy.at) + ' — ' + clEsc(L.copy.err || ''))
      : 'لسه مفيش') + '</td></tr>';
    /* 0.36.101: نجاح / غير مؤكد / فشل — مش كل timeout يبقى فشل */
    var mState = M.last ? (M.last.state || (M.last.ok ? 'ok' : 'failed')) : '';
    var mMark = mState === 'ok' ? clOk(1) : (mState === 'uncertain' ? '<b style="color:#B54708">⚠ غير مؤكد</b>' : clOk(0));
    rows += '<tr><td>آخر رفع على الإيميل</td><td>' + (M.last
      ? mMark + ' · ' + clDate(M.last.at) + ' · ' + (+M.last.parts || 1) + ' رسالة · ' + clKb(M.last.size)
        + (mState === 'uncertain' ? ' — السيرفر ماردش في الوقت المحدد، والرسالة اتبعتت على الأرجح — راجع بريدك' : '')
        + (mState === 'failed' && M.last.err ? ' — ' + clEsc(M.last.err) : '')
      : 'لسه مفيش') + '</td></tr>';
    var errs = [];
    if (L.lastErr && L.lastErr.err) errs.push('نسخة محلية: ' + clEsc(L.lastErr.err));
    if (L.copy && L.copy.day && !L.copy.ok) errs.push('نقل للمكان التاني: ' + clEsc(L.copy.err || ''));
    if (M.last && (M.last.state || (M.last.ok ? 'ok' : 'failed')) === 'failed') errs.push('إيميل: ' + clEsc(M.last.err || ''));
    rows += '<tr><td>آخر خطأ</td><td>' + (errs.length ? errs.join('<br>') : 'مفيش أخطاء') + '</td></tr>';
    rows += '<tr><td>التشفير</td><td>' + (E.on && E.hasPass ? 'مشغّل 🔒' : 'مقفول') + '</td></tr>';
    if (V && V.at) rows += '<tr><td>آخر تحقق من النسخة</td><td>' + clDate(V.at) + ' · ' + (V.ok ? clOk(1) + ' (' + (+((V.tables || {}).rec) || 0) + ' سجل)' : clOk(0) + ' — ' + clEsc(V.err || '')) + '</td></tr>';
    var h = '<table class=grid>' + rows + '</table>';
    h += '<div class=fbtns style="margin-top:10px"><button class="add" onclick="bkTestNow()">🧪 جرّب الآن (نسخة + رفع للإيميل)</button>'
      + '<button class="add grey" onclick="bkPrint()">🖨 طباعة حالة النسخ</button></div>'
      + '<div id=nh-bk-res class=hint style="margin-top:6px"></div>';
    h += '<p class=hint>«جرّب الآن» بيعمل نسخة فعلية، بينقلها للمكان اللي انت اختاره، ويرفعها على الإيميل — وبيقيس الملف ويتأكد إنه سليم.</p>';
    return h;
  }

  /* النسخة المحلية: المكان + الموعد اليومي + عدد النسخ المحفوظة */
  function lbBody() {
    var c = BK; if (!c) return '<p class=hint>بحمّل…</p>';
    var L = c.local || {};
    var h = '<p class=hint>السيرفر بيعمل نسخة كاملة من البيانات كل يوم لوحده (ملف قاعدة بيانات جاهز)، وبيحتفظ بآخر عدد انت تحدده.</p>';
    h += '<form onsubmit="return lbSave(event)">';
    h += '<p class=hint>مكان النسخة (فولدر على E: أو F: أو فلاشة):<br><input name=dir dir=ltr style="width:320px" placeholder="F:\\nahhas-backup" value="' + clEsc(L.dir || '') + '"></p>';
    h += '<p class=hint>ميعاد النسخة اليومي: <input type=time name=time dir=ltr value="' + hhmmOf(L.time) + '"> '
      + ' عدد النسخ المحفوظة: <input name=keep type=number min=1 max=60 style="width:70px" value="' + (+L.keep || 14) + '"></p>';
    h += '<p><button class=add>حفظ الإعدادات</button> <button type=button class=add grey onclick="lbNow()">💾 اعمل نسخة دلوقتي</button>'
      + ' <button type=button class=add grey onclick="bkPathCheck()">🔍 افحص المكان</button></p>';
    h += '</form>';
    h += '<div id="nh-pc-res" class=hint></div>';
    h += '<p class=hint>عدد النسخ الموجودة: <b>' + (+L.count || 0) + '</b>' + (L.last ? ' · آخرها ' + clDate(L.last.at) + ' · ' + clKb(L.last.size) : '') + '</p>';
    if (L.list && L.list.length) {
      h += '<table class=grid><tr><th>اليوم</th><th>الحجم</th></tr>'
        + L.list.slice().reverse().map(function (x) { return '<tr><td dir=ltr>' + clEsc(x.day || '') + '</td><td>' + clKb(x.size) + '</td></tr>'; }).join('') + '</table>';
    }
    if (L.lastErr && L.lastErr.err) h += '<p class=hint>⚠ آخر محاولة فشلت: ' + clEsc(L.lastErr.err) + '</p>';
    return h;
  }

  /* النسخة على الإيميل */
  function mlBody() {
    var c = BK; if (!c) return '<p class=hint>بحمّل…</p>';
    var M = c.mail || {};
    var h = '<p class=hint>السيرفر يبعت نسخة البيانات كل يوم على إيميل انت تحدده — عشان لو الجهاز أو الفلاشة ضاعوا تفضل البيانات موجودة برّه. لجيميل: لازم App Password (مش باسورد الإيميل العادي) من myaccount.google.com/apppasswords.</p>';
    h += '<form onsubmit="return mlSave(event)">';
    h += '<p class=hint>السيرفر: <input name=host dir=ltr style="width:200px" value="' + clEsc(M.host || 'smtp.gmail.com') + '"> البورت: <input name=port dir=ltr style="width:70px" value="' + clEsc(M.port || 465) + '"></p>';
    h += '<p class=hint>إيميل المرسل: <input name=user dir=ltr style="width:250px" value="' + clEsc(M.user || '') + '"></p>';
    h += '<p class=hint>App Password: <input name=pass type=password dir=ltr style="width:250px" placeholder="' + (M.hasPass ? 'محفوظ — سيبه فاضي لو مش عايز تغيره' : 'اكتب الـ App Password') + '"></p>';
    h += '<p class=hint>إيميل المستلم: <input name=to dir=ltr style="width:250px" value="' + clEsc(M.to || '') + '"> <span style="opacity:.7">(أكتر من واحد بفاصلة)</span></p>';
    h += '<p class=hint>ميعاد الإرسال: <input type=time name=time dir=ltr value="' + hhmmOf((M.hour == null ? 23 : (+M.hour < 10 ? '0' + M.hour : M.hour)) + ':' + (M.min == null ? '00' : (+M.min < 10 ? '0' + M.min : M.min))) + '"> '
      + ' عدد النسخ المحفوظة على الإيميل: <input name=keep type=number min=1 max=365 style="width:70px" value="' + (+M.keep || 30) + '"> '
      + '<label style="margin-inline-start:14px"><input type=checkbox name=on ' + (M.on ? 'checked' : '') + '> شغّل الإرسال اليومي</label></p>';
    h += '<p><button class=add>حفظ</button> <button type=button class=add grey onclick="mlTest()">📧 جرّب الإرسال</button></p>';
    h += '</form>';
    var l = M.last;
    h += l ? '<p class=hint>آخر إرسال: ' + clOk(l.ok) + ' · ' + clDate(l.at) + (l.ok ? (' · ' + ((+l.parts > 1) ? l.parts + ' رسايل' : 'رسالة واحدة') + ' · ' + clKb(l.size) + (l.enc ? ' · مشفّرة 🔒' : '')) : (' · ' + clEsc(l.err || ''))) + '</p>'
      : '<p class=hint>لسه مفيش إرسال.</p>';
    if (M.log && M.log.length) {
      h += '<table class=grid><tr><th>التاريخ</th><th>الحالة</th><th>الحجم</th><th>قطع</th></tr>'
        + M.log.slice().reverse().map(function (x) {
          return '<tr><td>' + clDate(x.at) + '</td><td>' + clOk(x.ok) + '</td><td>' + clKb(x.size) + '</td><td>' + (+x.parts || 1) + '</td></tr>';
        }).join('') + '</table>';
    }
    return h;
  }

  /* التشفير */
  function encBody() {
    var c = BK; if (!c) return '<p class=hint>بحمّل…</p>';
    var E = c.enc || {};
    var h = '<p class=hint>لو شغّلت التشفير، كل نسخة بتتكتب مشفّرة (AES-256) بكلمة سر انت تحددها. الملف المشفّر ميتفتحش غير بكلمة السر دي، فخليها في مكان آمن — لو ضاعت، النسخة مش هتترجع.</p>';
    h += '<form onsubmit="return encSave(event)">';
    h += '<p class=hint><label><input type=checkbox name=on ' + (E.on ? 'checked' : '') + '> شغّل تشفير النسخ</label></p>';
    h += '<p class=hint>كلمة السر: <input name=pass type=password dir=ltr style="width:250px" placeholder="' + (E.hasPass ? 'محفوظة — اكتب واحدة جديدة لو عايز تغيرها' : 'اكتب كلمة سر قوية') + '"></p>';
    h += '<p><button class=add>حفظ</button>' + (E.hasPass ? ' <button type=button class="add grey" onclick="encClear()">شيل كلمة السر</button>' : '') + '</p>';
    h += '</form>';
    h += '<p class=hint>الحالة: ' + (E.on && E.hasPass ? 'مشغّل 🔒' : (E.hasPass ? 'كلمة السر محفوظة بس التشفير مقفول' : 'مقفول')) + '</p>';
    return h;
  }

  /* الرجوع من نسخة */
  function restBody() {
    var h = '<p class=hint>بترجّع كل البيانات من ملف نسخة (من الفلاشة أو من الإيميل). البرنامج بياخد نسخة أمان من الوضع الحالي الأول، وبعدين يبدّل البيانات — الإعدادات (المكان، الإيميل، التشفير) بتفضل زي ما هي.</p>';
    h += '<form onsubmit="return restPath(event)">';
    h += '<p class=hint>ملف على الجهاز: <input name=path dir=ltr style="width:320px" placeholder="F:\\nahhas-backup\\nahhas-2026-12-10.db"> <button class=add>رجّع من الملف ده</button></p>';
    h += '<p class=hint>كلمة سر النسخة (لو مشفّرة): <input name=pass type=password dir=ltr style="width:200px" placeholder="لو مش مشفّرة سيبه فاضي"></p>';
    h += '</form>';
    h += '<p class=hint>أو اختار ملف من الجهاز (نفس الملف اللي نزّلته من الإيميل):</p>';
    h += '<p><label class=filebtn for=bk-file>📁 اختيار ملف النسخة</label><input type=file id=bk-file onchange="restUpload(this)" style="position:absolute;width:1px;height:1px;opacity:0;overflow:hidden;clip-path:inset(50%);inset-inline-start:0;top:0"> <span id=bk-fname class=hint>مفيش ملف مختار</span></p>';
    h += '<div id=nh-bk-rres class=hint></div>';
    return h;
  }

  var CL = null;
  async function bkLoad() {
    try { BK = await req('/api/bk/status', { timeout: 20000 }); }
    catch (e) { BK = { ok: false, local: {}, mail: { last: { at: new Date().toISOString(), ok: false, err: e.message } }, enc: {} }; }
    try { CL = await req('/api/close/status', { timeout: 20000 }); } catch (e2) { CL = { ok: false, cfg: {}, log: [] }; }
    bkPaint();
  }
  function bkPaint() {
    var a = document.getElementById('nh-bk-body'); if (a) a.innerHTML = bkBody();
    var b = document.getElementById('nh-lb-body'); if (b) b.innerHTML = lbBody();
    var c = document.getElementById('nh-ml-body'); if (c) c.innerHTML = mlBody();
    var d = document.getElementById('nh-enc-body'); if (d) d.innerHTML = encBody();
    var e2 = document.getElementById('nh-cl-body'); if (e2) e2.innerHTML = closeBody();
  }
  function bkLoadSoon(n) {
    Promise.resolve().then(function () {
      if (!document.getElementById('nh-bk-body')) { if ((n || 0) < 12) setTimeout(function () { bkLoadSoon((n || 0) + 1); }, 40); return; }
      bkLoad();
    });
  }
  function bkMsg(id, txt) { var e = document.getElementById(id || 'nh-bk-res'); if (e) e.innerHTML = txt; }

  window.bkTestNow = async function () {
    bkMsg('nh-bk-res', 'بجرب… (نسخة + نقل + رفع) — ممكن ياخد دقيقة');
    try {
      var r = await req('/api/bk/test', { method: 'POST', body: JSON.stringify({ what: 'all' }), timeout: 240000 });
      var L = r.local || {}, M = r.mail || {};
      var t = [];
      if (L.snap) t.push('النسخة: <b>' + clEsc(L.snap.day || '') + '</b> · ' + clKb(L.snap.size || 0));
      if (L.verify) t.push('التحقق: ' + (L.verify.ok ? clOk(1) + ' (' + (+L.verify.rows || 0) + ' سجل)' : clOk(0) + ' — ' + clEsc(L.verify.err || '')));
      if (L.copy) t.push('النقل: ' + (L.copy.ok ? clOk(1) + ' → <span dir=ltr>' + clEsc(L.copy.dir || '') + '</span> · ' + clKb(L.copy.size || 0) : clOk(0) + ' — ' + clEsc(L.copy.err || '') + ' <span style="opacity:.7">(ظبط مكان النسخة تحت)</span>'));
      if (M) t.push('الإيميل: ' + (M.ok ? clOk(1) + ' · ' + (+M.parts || 1) + ' رسالة · ' + clKb(M.size || 0) : clOk(0) + ' — ' + clEsc(M.err || '') + ' <span style="opacity:.7">(ظبط الإيميل تحت)</span>'));
      bkMsg('nh-bk-res', t.join('<br>'));
      await bkLoad();
    } catch (e) { bkMsg('nh-bk-res', 'فشلت التجربة: ' + clEsc(e.message)); }
  };
  /* ---------- فحص مكان النسخة ---------- */
  window.bkPathCheck = async function () {
    var box = document.getElementById('nh-pc-res');
    var inp = document.querySelector('#nh-lb-body input[name=dir]');
    var dir = inp ? String(inp.value || '').trim() : '';
    if (box) box.innerHTML = 'بفحص المكان…';
    try {
      var r = await req('/api/backup/pathcheck', { method: 'POST', body: JSON.stringify({ dir: dir }), timeout: 20000 });
      var t = [];
      if (r.err) t.push(clOk(0) + ' ' + clEsc(r.err));
      else {
        t.push(clOk(1) + ' المكان موجود' + (r.created ? ' (اتعمل دلوقتي)' : ''));
        t.push(r.writable ? (clOk(1) + ' مكتوب عليه فعلًا') : (clOk(0) + ' مش قادر أكتب عليه'));
        if (r.free) t.push('المساحة الفاضية: <b>' + clKb(r.free) + '</b>');
      }
      if (r.systemDrive) t.push('<span style="color:#b3261e"><b>⚠ المكان على درايف النظام (C:) — لو الجهاز باظ أو الويندوز اتمسح، النسخة دي بتضيع معاه. الأفضل درايف تاني أو فلاشة.</b></span>');
      if (box) box.innerHTML = t.join('<br>');
    } catch (e) { if (box) box.innerHTML = clOk(0) + ' فشل الفحص: ' + clEsc(e.message); }
  };

  /* ---------- عند إغلاق السيرفر: نسخة + فلاشة + إيميل ---------- */
  function closeBody() {
    var c = CL || {};
    var cfg = c.cfg || {};
    var h = '<p class=hint>لما السيرفر يتقفل (زرار الإغلاق أو قفل النافذة أو إطفاء الكمبيوتر)، بيعمل نسخة النهاردة، وينسخها على أول فلاشة موصولة، ويبعتها على الإيميل — كل ده لو مفعّل. لو أي حاجة فشلت بتتسجل هنا والبرنامج بيكمّل عادي.</p>';
    h += '<p class=hint>'
      + '<label style="margin-inline-start:12px"><input type=checkbox id=cl-snap ' + (cfg.on !== false ? 'checked' : '') + '> نسخة محلية</label>'
      + '<label style="margin-inline-start:12px"><input type=checkbox id=cl-usb ' + (cfg.usb !== false ? 'checked' : '') + '> نسخ على الفلاشة</label>'
      + '<label style="margin-inline-start:12px"><input type=checkbox id=cl-mail ' + (cfg.mail !== false ? 'checked' : '') + '> إرسال على الإيميل</label>'
      + '</p>';
    h += '<p><button type=button class=add onclick="clSave()">حفظ</button> '
      + '<button type=button class=add grey onclick="clNow()">🧪 جرّب تسلسل الإغلاق دلوقتي</button></p>';
    h += '<div id="nh-cl-res" class=hint></div>';
    var d = (c.drives || []);
    h += '<p class=hint>الفلاشات الموصولة دلوقتي: <b>' + (d.length ? d.map(function (x) { return clEsc(x.root + (x.label ? ' (' + x.label + ')' : '')); }).join(' · ') : 'مفيش') + '</b></p>';
    var u = c.usb || null;
    if (u) h += '<p class=hint>آخر نسخ على فلاشة: ' + (u.ok ? clOk(1) + ' · ' + clEsc(u.drive || '') + ' · ' + clEsc(u.file || '') : clOk(0) + ' — ' + clEsc(u.err || '')) + ' · ' + clDate(u.at) + '</p>';
    var lg = (c.log || []);
    if (lg.length) {
      h += '<table class=grid><tr><th>الوقت</th><th>الخطوة</th><th>النتيجة</th><th>التفاصيل</th></tr>'
        + lg.slice().reverse().map(function (x) {
          return '<tr><td>' + clDate(x.at) + '</td><td>' + clEsc(x.step || '') + '</td><td>' + clOk(x.ok) + '</td><td style="font-size:12px">' + clEsc(x.detail || '') + '</td></tr>';
        }).join('') + '</table>';
    } else h += '<p class=hint>لسه مفيش إغلاق اتسجل.</p>';
    return h;
  }
  window.clSave = async function () {
    var g = function (id) { var e = document.getElementById(id); return e ? !!e.checked : true; };
    var body = { on: g('cl-snap'), usb: g('cl-usb'), mail: g('cl-mail') };
    try { await req('/api/close/cfg', { method: 'POST', body: JSON.stringify(body), timeout: 20000 }); await bkLoad(); bkMsg('nh-cl-res', clOk(1) + ' اتحفظ'); }
    catch (e) { bkMsg('nh-cl-res', clOk(0) + ' ' + clEsc(e.message)); }
  };
  window.clNow = async function () {
    bkMsg('nh-cl-res', 'بجرّب تسلسل الإغلاق… (نسخة + فلاشة + إيميل)');
    try {
      var r = await req('/api/close/now', { method: 'POST', body: '{}', timeout: 180000 });
      var res = (r && r.result) || {};
      var t = (res.steps || []).map(function (st) {
        var nm = st.step === 'snapshot' ? 'نسخة محلية' : (st.step === 'usb' ? 'الفلاشة' : 'الإيميل');
        if (st.ok && st.skipped) return nm + ': ' + clOk(1) + ' نسخة النهاردة موجودة';
        if (st.ok) return nm + ': ' + clOk(1) + ' ' + clEsc(st.drive || st.name || st.file || '');
        return nm + ': ' + clOk(0) + ' ' + clEsc(st.err || '');
      });
      await bkLoad();
      bkMsg('nh-cl-res', t.join('<br>') + (res.ms != null ? '<br><span style="opacity:.7">(' + (+res.ms || 0) + ' مللي ثانية)</span>' : ''));
    } catch (e) { bkMsg('nh-cl-res', clOk(0) + ' ' + clEsc(e.message)); }
  };

  window.bkPrint = function () {
    var c = BK; if (!c) return;
    var L = c.local || {}, M = c.mail || {}, E = c.enc || {};
    var rows = [
      ['آخر نسخة محلية', L.last ? clDate(L.last.at) + ' — ' + clKb(L.last.size) : 'لسه مفيش'],
      ['مكان النسخة', L.dir || '—'],
      ['ميعاد النسخة اليومي', hhmmOf(L.time)],
      ['عدد النسخ المحفوظة', String(+L.keep || 0)],
      ['آخر نقل للمكان التاني', (L.copy && L.copy.day) ? (L.copy.ok ? 'تمام — ' + clDate(L.copy.at) : 'فشل — ' + (L.copy.err || '')) : 'لسه مفيش'],
      ['آخر رفع على الإيميل', M.last ? (((M.last.state || (M.last.ok ? 'ok' : 'failed')) === 'ok' ? 'تمام' : ((M.last.state === 'uncertain') ? 'غير مؤكد — راجع بريدك' : 'فشل')) + ' — ' + clDate(M.last.at) + ' — ' + (+M.last.parts || 1) + ' رسالة') : 'لسه مفيش'],
      ['إيميل المستلم', M.to || '—'],
      ['التشفير', (E.on && E.hasPass) ? 'مشغّل' : 'مقفول']
    ];
    var body = '<table class=grid><tr><th>البند</th><th>الحالة</th></tr>'
      + rows.map(function (r) { return '<tr><td>' + clEsc(r[0]) + '</td><td>' + clEsc(r[1]) + '</td></tr>'; }).join('') + '</table>';
    try { accPrint(PRINT.doc({ title: 'حالة النسخ الاحتياطي', sub: 'سجل حالة النسخ — للصيانة', body: body, signs: ['مسؤول النظام', 'مدير المستشفى'] }), 'حالة النسخ الاحتياطي'); }
    catch (e) { alert('تعذرت الطباعة: ' + e.message); }
  };

  window.lbSave = async function (ev) {
    ev.preventDefault();
    var f = new FormData(ev.target);
    try {
      await req('/api/local', { method: 'POST', body: JSON.stringify({ dir: String(f.get('dir') || '').trim(), keep: +f.get('keep') || 14, time: String(f.get('time') || '23:00') }), timeout: 60000 });
      await bkLoad(); clMsg('اتحفظت إعدادات النسخة');
    } catch (e) { clMsg(e.message); bkLoad(); }
  };
  window.lbNow = async function () {
    clMsg('بعمل نسخة…');
    try { var r = await req('/api/local/now', { method: 'POST', body: '{}', timeout: 180000 }); await bkLoad(); clMsg('اتعملت نسخة ' + ((r.snap && r.snap.day) || '')); }
    catch (e) { clMsg('فشل: ' + e.message); }
  };
  window.mlSave = async function (ev) {
    ev.preventDefault();
    var f = new FormData(ev.target);
    var t = /^([0-2]?\d):([0-5]\d)$/.exec(String(f.get('time') || ''));
    var body = { host: f.get('host'), port: +f.get('port'), secure: (+f.get('port') === 465), user: f.get('user'), to: f.get('to'), on: !!f.get('on'), keep: +f.get('keep') || 30 };
    if (t) { body.hour = +t[1]; body.min = +t[2]; }
    var pw = String(f.get('pass') || '').trim();
    if (pw) body.pass = pw;
    try { await req('/api/mail', { method: 'POST', body: JSON.stringify(body), timeout: 60000 }); await bkLoad(); clMsg('اتحفظ'); }
    catch (e) { clMsg(e.message); bkLoad(); }
  };
  window.mlTest = async function () {
    clMsg('ببعت تجربة…');
    try { var r = await req('/api/mail/test', { method: 'POST', body: '{}', timeout: 120000 }); clMsg(r.ok ? 'التجربة اتبعتت — بص على الإيميل' : 'فشلت: ' + (r.error || '')); await bkLoad(); }
    catch (e) { clMsg('فشلت: ' + e.message); bkLoad(); }
  };
  window.encSave = async function (ev) {
    ev.preventDefault();
    var f = new FormData(ev.target);
    var body = { on: !!f.get('on') };
    var pw = String(f.get('pass') || '').trim();
    if (pw) body.pass = pw;
    if (body.on && !pw && !(BK && BK.enc && BK.enc.hasPass)) { clMsg('اكتب كلمة السر الأول'); return false; }
    try { var r = await req('/api/bk/enc', { method: 'POST', body: JSON.stringify(body), timeout: 60000 }); await bkLoad(); clMsg('اتحفظ التشفير: ' + (r.on ? 'شغّال' : 'مقفول')); }
    catch (e) { clMsg(e.message); }
    return false;
  };
  window.encClear = async function () {
    if (!confirm('هتشيل كلمة سر التشفير؟ النسخ الجديدة هتتكتب من غير تشفير.')) return;
    try { await req('/api/bk/enc', { method: 'POST', body: JSON.stringify({ on: false, clearPass: true }), timeout: 60000 }); await bkLoad(); clMsg('اتشالت كلمة السر'); }
    catch (e) { clMsg(e.message); }
  };
  window.restPath = async function (ev) {
    ev.preventDefault();
    var f = new FormData(ev.target);
    var p = String(f.get('path') || '').trim();
    if (!p) { clMsg('اكتب مسار الملف'); return false; }
    if (!confirm('هترجع كل البيانات من الملف:\n' + p + '\n\nالبرنامج هياخد نسخة أمان من الوضع الحالي الأول.\nالبيانات اللي اتكتبت بعد تاريخ النسخة هتتشال.\n\nنكمل؟')) return false;
    bkMsg('nh-bk-rres', 'برجع…');
    try {
      var r = await req('/api/bk/restore', { method: 'POST', body: JSON.stringify({ path: p, pass: String(f.get('pass') || '') }), timeout: 300000 });
      if (!r.ok) { bkMsg('nh-bk-rres', 'فشل: ' + clEsc(r.error || '')); return false; }
      bkMsg('nh-bk-rres', 'رجعت ✅ (' + (r.kind === 'db' ? (+r.rows || 0) + ' سجل · ' + (+r.users || 0) + ' مستخدم' : 'نسخة JSON') + ') — نسخة الأمان: <span dir=ltr>' + clEsc(r.safety || '') + '</span> — بعيد التحميل…');
      setTimeout(function () { location.reload(); }, 1500);
    } catch (e) { bkMsg('nh-bk-rres', 'فشل: ' + clEsc(e.message)); }
    return false;
  };
  window.restUpload = async function (inp) {
    var f = inp.files && inp.files[0];
    if (!f) return;
    var nm = document.getElementById('bk-fname'); if (nm) nm.textContent = f.name + ' · ' + clKb(f.size);
    if (!confirm('هترجع كل البيانات من الملف:\n' + f.name + '\n\nالبرنامج هياخد نسخة أمان من الوضع الحالي الأول.\nنكمل؟')) { inp.value = ''; return; }
    var pw = '';
    try { var e = document.getElementById('bk-file-pass'); if (e) pw = String(e.value || ''); } catch (_) {}
    if (!pw) { pw = prompt('لو الملف مشفّر اكتب كلمة السر (لو مش مشفّر سيبه فاضي):') || ''; }
    bkMsg('nh-bk-rres', 'برفع الملف وبرجع… (' + clKb(f.size) + ')');
    try {
      var _rh = { 'Authorization': 'Bearer ' + TOKEN, 'Content-Type': 'application/octet-stream', 'x-bk-pass': encodeURIComponent(pw) };
      try { var _d5 = localStorage.getItem('nahhas.dev.fp') || ''; if (_d5) _rh['x-nh-dev'] = _d5; } catch (_) {}
      var r = await fetch('/api/bk/restore-upload', { method: 'POST', headers: _rh, body: f });
      var j = null; try { j = await r.json(); } catch (_) {}
      if (!j || !j.ok) { bkMsg('nh-bk-rres', 'فشل: ' + clEsc((j && j.error) || ('HTTP ' + r.status))); return; }
      bkMsg('nh-bk-rres', 'رجعت ✅ (' + (j.kind === 'db' ? (+j.rows || 0) + ' سجل · ' + (+j.users || 0) + ' مستخدم' : 'نسخة JSON') + ') — نسخة الأمان: <span dir=ltr>' + clEsc(j.safety || '') + '</span> — بعيد التحميل…');
      setTimeout(function () { location.reload(); }, 1500);
    } catch (e) { bkMsg('nh-bk-rres', 'فشل: ' + clEsc(e.message)); }
  };

  window.cloudPanel = function () {
    var st = mode;
    var txt = st === 'bad' ? '⚠ مفيش اتصال بالسيرفر' : (hasPending() ? 'بيتحفظ…' : 'متصل · كل حاجة محفوظة');
    var ips = location.host || '';
    var h = '<h3>🖥 السيرفر</h3><div class="panel">' +
      '<p class=hint>البرنامج شغال من السيرفر، وكل الأجهزة بتقرا وتكتب عليه. مفيش نسخة من بيانات المرضى على الأجهزة.</p>' +
      '<p class=hint>عنوان السيرفر على الجهاز ده: <b dir=ltr>' + esc2(ips) + '</b></p>' +
      '<p class=hint>افتح من أي جهاز على نفس الشبكة: <b dir=ltr id="nh-lan">' + (lanUrls() || '…') + '</b><br>نفس العنوان مكتوب كمان في ملف data\\addresses.txt جنب البرنامج.</p>' +
      '<p class=hint>الحالة: <b>' + txt + '</b>' + (lastOkAt ? ' · آخر حفظ ' + hhmm() : '') + '</p>' +
      '<p class=hint>رقم آخر تعديل على البيانات: <b>' + VER + '</b></p>' +
      '</div>' +
      '<h3>💾 حالة النسخ الاحتياطي</h3><div class="panel"><div id="nh-bk-body">' + bkBody() + '</div></div>' +
      '<h3>🗂 النسخة المحلية اليومية</h3><div class="panel"><div id="nh-lb-body">' + lbBody() + '</div></div>' +
      '<h3>🔌 عند إغلاق السيرفر</h3><div class="panel"><div id="nh-cl-body">' + closeBody() + '</div></div>' +
      '<h3>📧 النسخة اليومية على الإيميل</h3><div class="panel"><div id="nh-ml-body">' + mlBody() + '</div></div>' +
      '<h3>🔒 تشفير النسخ</h3><div class="panel"><div id="nh-enc-body">' + encBody() + '</div></div>' +
      '<h3>♻️ الرجوع من نسخة</h3><div class="panel">' + restBody() + '</div>' +
      '<h3>☁ النسخة اليومية على السحابة</h3><div class="panel">' +
      '<p class=hint>الأساس دايمًا: النسخة اللي بتنزل على فلاشة أو جهاز تاني (زرار «نزّل نسخة» تحت). اللي هنا نسخة زيادة برّه المكان — مشفّرة، وبتطلع لوحدها كل يوم بالليل على مشروع Firebase بتاعك.</p>' +
      '<div id="nh-cloud-body">' + clBody() + '</div></div>';
    clLoadSoon();
    lanLoad();
    bkLoadSoon();
    return h;
  };

  /* عنوان الشبكة: بنجيبه من السيرفر وبعدين نرسمه في مكانه (مش وقت بناء اللوحة) */
  function lanLoad(n) {
    Promise.resolve().then(async function () {
      if (!LAN.length) {
        try { var r = await req('/api/address', { timeout: 8000 }); if (r.lan && r.lan.length) LAN = r.lan; if (+r.port) SPORT = +r.port; } catch (e) {}
      }
      var el = document.getElementById('nh-lan');
      if (!el) { if ((n || 0) < 12) setTimeout(function () { lanLoad((n || 0) + 1); }, 40); return; }
      el.textContent = lanUrls() || 'لسه مش معروف — بص على الشباك الأسود';
    });
  }

  /* عناوين الشبكة اللي الأجهزة التانية تفتحها (بترجع من السيرفر) */
  function lanUrls() {
    if (!LAN.length) return '';
    var p = SPORT || location.port || 80;
    return LAN.map(function (ip) { return 'http://' + ip + ':' + p; }).join('   ·   ');
  }

  /* بنحمّل حالة السحابة بعد ما اللوحة تتحط في الصفحة — ميكروتاسك بدل التايمر */
  function clLoadSoon(n) {
    Promise.resolve().then(function () {
      if (!document.getElementById('nh-cloud-body')) { if ((n || 0) < 10) setTimeout(function () { clLoadSoon((n || 0) + 1); }, 40); return; }
      clLoad();
    });
  }

  window.addEventListener('beforeunload', function (e) {
    if (hasPending()) { e.preventDefault(); e.returnValue = 'لسه فيه شغل مش محفوظ على السيرفر'; return e.returnValue; }
  });
  window.addEventListener('online', function () { if (hasPending()) { failN = 0; doFlush(); } });
  window.addEventListener('offline', function () { if (hasPending()) setBar('bad', 'مفيش اتصال بالسيرفر — اللي كتبته لسه مش محفوظ'); });
  document.addEventListener('visibilitychange', function () { if (!document.hidden && hasPending()) { failN = 0; doFlush(); } });
})();
