/* النسخة التجريبية الأونلاين: تحميل بيانات تجريبية تلقائيًا في نسخة الويب فقط.
   - السيرفر المحلي (localhost / 127.0.0.1) ما بيسيدش أبدًا.
   - لو فيه بيانات موجودة أصلًا، ما بنكتبش فوقها.
   - زر واحد في الشريط يمسح التجريبي ويفتح فاضي.
   - ?loadDemo=1 رابط صريح لتحميل البيانات الوهمية حتى لو الديمو مقفول/فاضي؛
     بيستبدل الموجود مرة واحدة وبيمسح الباراميتر من العنوان فورًا. */
(function () {
  var K = 'hms.v1.demo', UK = 'hms.users.demo', SK = 'hms.session.demo', OFF = 'hms.demo.off';
  var isPages = /\.github\.io$/i.test(location.hostname);
  if (!isPages) return;                       /* الويب المنشور بس */
  var forceLoad = /(?:^|[?&])loadDemo=1(?:&|$)/.test(location.search || '');
  var demoOff = false;
  try { demoOff = localStorage.getItem(OFF) === '1'; } catch (e) {}
  /* HMS load3: حالة الديمو كبيرة على localStorage المشترك لأصل github.io كله
     (ممكن يكون مليان ببيانات نسخة تانية)، فبنخزن مفاتيح الديمو في ذاكرة
     فورية + IndexedDB. التطبيق بيقرا/يكتب localStorage زي ما هو، والشيم
     بيحوّل مفاتيح الديمو بس؛ أي مفاتيح تانية (ومنها نسخة salesflow) ما بتتلمسش.
     الجلسة والمستخدمين صغيرين فبيتعملهم مرآة localStorage عشان تبديل الدور
     يفضل ثابت بعد reload حتى لو IndexedDB اتأخر. */
  var _LS = window.localStorage;
  var _proto = (window.Storage && _LS instanceof window.Storage) ? window.Storage.prototype : null;
  var _origGet = _proto ? _proto.getItem : _LS.getItem;
  var _origSet = _proto ? _proto.setItem : _LS.setItem;
  var _origRemove = _proto ? _proto.removeItem : _LS.removeItem;
  function _rawGet(k) { try { return _origGet.call(_LS, k); } catch (e) { return null; } }
  function _rawSet(k, v) { try { _origSet.call(_LS, k, v); return true; } catch (e) { return false; } }
  function _rawRemove(k) { try { _origRemove.call(_LS, k); } catch (e) {} }
  var _mem = Object.create(null), _gone = Object.create(null), _dirtyBoot = Object.create(null);
  var _bootDone = false;
  var _restorePending = false; /* يتحسم بعد قراءة IndexedDB عشان البذرة ما تكتبش فوق تعديلات محفوظة */
  function _isVirtual(k) {
    return k === K || k === UK || k === SK || k === K + '.mt' || k === K + '.dirty' ||
      k === 'hms.demo' || k === 'hms.demo.ver' || k === 'hms.preRestore' || k === 'hms.preRestoreAt' ||
      k === 'hms.chatarch';
  }
  function _isMirror(k) { return k === UK || k === SK || k === 'hms.demo' || k === 'hms.demo.ver'; }
  var _idbPromise = null, _pending = [], _timers = Object.create(null);
  function _idb() {
    if (_idbPromise) return _idbPromise;
    _idbPromise = new Promise(function (resolve) {
      try {
        if (!window.indexedDB) return resolve(null);
        var req = window.indexedDB.open('hms-demo-storage', 1);
        req.onupgradeneeded = function () {
          try { req.result.createObjectStore('kv'); } catch (e) {}
        };
        req.onsuccess = function () { resolve(req.result); };
        req.onerror = function () { resolve(null); };
        req.onblocked = function () { resolve(null); };
      } catch (e) { resolve(null); }
    });
    return _idbPromise;
  }
  function _idbOp(mode, fn) {
    var p = _idb().then(function (db) {
      if (!db) return false;
      return new Promise(function (resolve) {
        try {
          var tx = db.transaction('kv', mode);
          var req = fn(tx.objectStore('kv'));
          var done = false;
          function fin(v) { if (!done) { done = true; resolve(v); } }
          tx.oncomplete = function () { fin(req ? req.result : true); };
          tx.onerror = function () { fin(false); };
          tx.onabort = function () { fin(false); };
          if (req) req.onerror = function () { fin(false); };
        } catch (e) { resolve(false); }
      });
    }).catch(function () { return false; });
    _pending.push(p);
    p.then(function () { var i = _pending.indexOf(p); if (i >= 0) _pending.splice(i, 1); });
    return p;
  }
  function _persist(k, v) {
    if (_restorePending) return; /* الذاكرة ماسكة القيمة لحد ما الاسترجاع يتحسم */
    if (k === K) { /* الحالة الكبيرة: تجميع كتابات متقاربة */
      clearTimeout(_timers[k]);
      _timers[k] = setTimeout(function () {
        delete _timers[k];
        if (_mem[k] === v) _idbOp('readwrite', function (st) { return st.put(v, k); });
      }, 200);
      return;
    }
    _idbOp('readwrite', function (st) { return st.put(v, k); });
  }
  function _persistRemove(k) {
    if (_restorePending) return;
    clearTimeout(_timers[k]); delete _timers[k];
    _idbOp('readwrite', function (st) { return st.delete(k); });
  }
  function _flush() {
    Object.keys(_timers).forEach(function (k) {
      clearTimeout(_timers[k]); delete _timers[k];
      if (!_restorePending && !_gone[k] && _mem[k] != null) _idbOp('readwrite', function (st) { return st.put(_mem[k], k); });
    });
    return Promise.all(_pending.slice());
  }
  window.__nhDemoFlush = _flush;
  try {
    window.addEventListener('pagehide', function () { _flush(); });
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') _flush(); });
  } catch (e) {}
  function _vGet(k) {
    if (_gone[k]) return null;
    if (Object.prototype.hasOwnProperty.call(_mem, k)) return _mem[k];
    return _rawGet(k);
  }
  function _vSet(k, v) {
    v = String(v);
    _mem[k] = v; delete _gone[k];
    if (_bootDone) _dirtyBoot[k] = 1;
    if (_isMirror(k)) _rawSet(k, v);
    _persist(k, v);
  }
  function _vRemove(k) {
    delete _mem[k]; _gone[k] = 1;
    if (_bootDone) _dirtyBoot[k] = 1;
    _rawRemove(k);
    _persistRemove(k);
  }
  try {
    var _target = _proto || _LS;
    var _get = function (k) {
      k = String(k);
      if (this === _LS && _isVirtual(k)) return _vGet(k);
      return _origGet.call(this, k);
    };
    var _set = function (k, v) {
      k = String(k);
      if (this === _LS && _isVirtual(k)) { _vSet(k, v); return; }
      return _origSet.call(this, k, v);
    };
    var _remove = function (k) {
      k = String(k);
      if (this === _LS && _isVirtual(k)) { _vRemove(k); return; }
      return _origRemove.call(this, k);
    };
    if (_proto) { _proto.getItem = _get; _proto.setItem = _set; _proto.removeItem = _remove; }
    else { _LS.getItem = _get; _LS.setItem = _set; _LS.removeItem = _remove; }
  } catch (e) {}
  function cleanForceParam() {
    if (!forceLoad) return;
    try {
      var u = new URL(location.href);
      u.searchParams.delete('loadDemo');
      history.replaceState(null, '', u.pathname + u.search + u.hash);
    } catch (e) {}
  }
  var D = window.__NH_DEMO_DATA;
  if (!D || !D.state) return;
  /* 0.36.179: نسخة الديمو بتتغير مع نسخة البرنامج — الترقية بتحصل قبل إقلاع البرنامج فمفيش reload */
  var DV = String(window.__NH_DEMO_VER || D.ver || '');
  var cur = null;
  try { cur = JSON.parse(localStorage.getItem(K) || 'null'); } catch (e) { cur = null; }
  var hasData = !!(cur && Array.isArray(cur.patients) && cur.patients.length > 0);
  var storedVer = '', wasDemo = false;
  try { storedVer = localStorage.getItem('hms.demo.ver') || ''; wasDemo = localStorage.getItem('hms.demo') === '1'; } catch (e) {}
  var staleDemo = hasData && wasDemo && !!DV && storedVer !== DV;
  /* 0.201: وقت العرض الثابت — من تاريخ المواعيد في البيانات نفسها، والساعة 1:30 م */
  var refDate = (function () {
    var c = {}, best = '';
    ((D.state && D.state.appts) || []).forEach(function (a) {
      var d = String(a.date || '').slice(0, 10);
      if (!d) return;
      c[d] = (c[d] || 0) + 1;
      if (!best || c[d] > c[best]) best = d;
    });
    return best;
  })();
  if (refDate) { try { window.__NH_DEMO_NOW = refDate + 'T13:30:00'; } catch (e) {} }
  /* 0.201: ٣ مرضى من تسجيل النهاردة عشان عدّاد «مرضى جدد» يقرا رقم حقيقي */
  function _freshPats(st) {
    try {
      var ps = (st.patients || []).filter(function (p) { return p && !p.deleted; });
      for (var i = 0; i < 3 && i < ps.length; i++) { ps[i].created = refDate; }
    } catch (e) {}
    return st;
  }
  /* HMS: تنظيف بيانات الديمو عند التحميل — من غير تعديل ملف البيانات الضخم يدويًا */
  function _hmsClean(st) {
    try {
      (st.govs || []).forEach(function (g) {
        if (Array.isArray(g.centers)) g.centers = Array.from(new Set(g.centers));
      });
      var sexOf = {};
      (st.patients || []).forEach(function (pt) { sexOf[+pt.id] = pt.sex; });
      (st.charges || []).forEach(function (c) {
        if (sexOf[+c.patient] === 'ذكر' && /حمل|BHCG/i.test(String(c.name || ''))) c.name = 'دلالات أورام BHCG';
      });
      (function walk(o) {
        if (!o || typeof o !== 'object') return;
        Object.keys(o).forEach(function (k) {
          var v = o[k];
          if (typeof v === 'string') {
            if (v.indexOf('استخراج') >= 0) o[k] = v.replace(/استخراج زائدة دودية/g, 'استئصال الزائدة الدودية').replace(/استخراج الزائدة الدودية/g, 'استئصال الزائدة الدودية');
          } else walk(v);
        });
      })(st);
    } catch (e) {}
    return st;
  }
  /* HMS: نسخة وهمية مضغوطة تناسب localStorage على الموبايل.
     البيانات الأصلية ~4.14 مليون حرف وكانت بتفشل في الحفظ (quota)، فبنحتفظ
     بكل المرضى والفواتير والمواعيد والمالية والمخزون، ونقصّ بس التاريخي/المكرر:
     حضور أقدم من 45 يوم، آخر 50 مستند إلكتروني و20 تدقيق و20 رسالة،
     وبيانات مزامنة/حقول فاضية/أسماء مكررة يمكن اشتقاقها. لا نقصّ حركات
     المخزون لأن الكميات محسوبة منها، ولا rev بتاعها لأنه علامة حركة عكسية. */
  function _slimDemo(st) {
    try {
      var dayMs = 86400000;
      var refMs = refDate ? Date.parse(refDate + 'T00:00:00Z') : NaN;
      function cutoff(days) {
        return isNaN(refMs) ? '' : new Date(refMs - days * dayMs).toISOString().slice(0, 10);
      }
      var cut45 = cutoff(45);
      if (cut45) {
        if (Array.isArray(st.att)) st.att = st.att.filter(function (a) { return String(a.date || '') >= cut45; });
        if (Array.isArray(st.attPunch)) st.attPunch = st.attPunch.filter(function (a) { return String(a.date || '') >= cut45; });
      }
      function lastBy(arr, n, keyFn) {
        if (!Array.isArray(arr) || arr.length <= n) return arr;
        return arr.slice().sort(function (a, b) {
          var ka = keyFn(a), kb = keyFn(b);
          return ka < kb ? -1 : ka > kb ? 1 : (+a.id || 0) - (+b.id || 0);
        }).slice(-n);
      }
      st.eiDocs = lastBy(st.eiDocs, 50, function (d) { return String(d.issuedAt || ''); });
      st.audit = lastBy(st.audit, 20, function (d) { return String(d.at || ''); });
      st.msgs = lastBy(st.msgs, 20, function (d) { return +d.ts || 0; });
      (st.rxs || []).forEach(function (r) {
        if (Array.isArray(r.lines) && r.lines.length) delete r.items; /* التطبيق بيقرا lines */
      });
      var docIds = {};
      (st.doctors || []).forEach(function (d) { docIds[+d.id] = 1; });
      (st.invoices || []).forEach(function (v) {
        if (docIds[+v.doctor]) delete v.doctorName; /* الاسم بييجي من doctors */
      });
      (st.att || []).forEach(function (a) { delete a.by; });
      (st.attPunch || []).forEach(function (p) { delete p.raw; delete p.by; delete p.at; });
      if (cut45) (st.moves || []).forEach(function (m) {
        if (String(m.date || '') < cut45) { delete m.qtyBefore; delete m.qtyAfter; }
      });
      function walk(o, top) {
        if (!o || typeof o !== 'object') return;
        if (Array.isArray(o)) { o.forEach(function (x) { walk(x, top); }); return; }
        Object.keys(o).forEach(function (k) {
          var v = o[k];
          if (k === 'updatedAt' || k === 'updatedBy' || (k === 'rev' && top !== 'moves') ||
              (top !== 'cfg' && (v === '' || v === null)) ||
              ((k === 'punches' || k === 'readBy' || k === 'docs') && Array.isArray(v) && !v.length)) {
            delete o[k];
          } else walk(v, top);
        });
      }
      Object.keys(st).forEach(function (top) { walk(st[top], top); });
    } catch (e) {}
    return st;
  }
  if (D.state) _hmsClean(D.state);
  if (D.state) _slimDemo(D.state);
  if (refDate && D.state) _freshPats(D.state);
  /* تهيئة الذاكرة الفورية قبل إقلاع التطبيق */
  [UK, SK, 'hms.demo', 'hms.demo.ver'].forEach(function (k) {
    var v = _rawGet(k); if (v != null) _mem[k] = v;
  });
  if (hasData && !demoOff) {
    var _rawState = _rawGet(K);
    if (_rawState != null) _mem[K] = _rawState;
    var _rawMt = _rawGet(K + '.mt'); if (_rawMt != null) _mem[K + '.mt'] = _rawMt;
  } else if (demoOff) {
    [K, UK, SK, 'hms.demo', 'hms.demo.ver', K + '.mt', K + '.dirty'].forEach(function (k) {
      delete _mem[k]; _gone[k] = 1;
    });
  }
  window.__nhDemoLoad = function () {
    try {
      localStorage.setItem(K, JSON.stringify(refDate ? _freshPats(D.state) : D.state));
      localStorage.setItem(UK, JSON.stringify({ ver: 1, users: D.users }));
      /* 0.199: الدخول الافتراضي في الديمو دور محدود (استقبال) — المدير بيجي بلينك */
      var _lim = (D.users || []).filter(function (x) { return x.role === 'reception' && !x.disabled })[0]
        || (D.users || []).filter(function (x) { return x.role !== 'admin' && x.role !== 'dev' && !x.disabled })[0]
        || { u: D.session };
      localStorage.setItem(SK, JSON.stringify({ u: _lim.u, t: Date.now() }));
      localStorage.setItem('hms.demo', '1');
      localStorage.setItem('hms.demo.ver', DV || '0');
      localStorage.setItem(K + '.mt', String(Date.now()));
      _rawRemove(K); /* الحالة في الذاكرة/IndexedDB — ما تسيبش نسخة كبيرة في localStorage */
      try { localStorage.removeItem(OFF); } catch (e) {}
      return true;
    } catch (e) { return false; }
  };
  _restorePending = !forceLoad && !staleDemo && !demoOff;
  var loadFailed = false;
  if (forceLoad) {
    /* رابط صريح من المستخدم: حمّل الوهمي حتى لو OFF=1 أو فيه بيانات، مرة واحدة بس */
    if (window.__nhDemoLoad()) demoOff = false; else loadFailed = true;
    cleanForceParam();
  } else if (!demoOff && (!hasData || staleDemo)) {
    if (!window.__nhDemoLoad()) loadFailed = true;
  }
  /* 0.36.199: الدخول التلقائي في الديمو بدور محدود (استقبال) مش مدير — وصاحب المستشفى يقدر يدخل كمدير بلينك */
  try {
    if (demoOff) throw 0;
    var sess = null; try { sess = JSON.parse(localStorage.getItem(SK) || 'null'); } catch (e) {}
    var us = null; try { us = JSON.parse(localStorage.getItem(UK) || 'null'); } catch (e) {}
    if ((!sess || !sess.u) && us && Array.isArray(us.users) && us.users.length) {
      var pick = us.users.filter(function (x) { return x.role === 'reception' && !x.disabled })[0]
        || us.users.filter(function (x) { return x.role !== 'admin' && !x.disabled })[0]
        || us.users[0];
      if (pick) localStorage.setItem(SK, JSON.stringify({ u: pick.u, t: Date.now() }));
    }
  } catch (e) {}
  _bootDone = true;
  /* استرجاع تعديلات محفوظة في IndexedDB أو ترحيل حالة localStorage موجودة.
     force/stale/off ما بيسترجعوش: force بيبدأ نضيف، وoff بيحترم الفراغ وينضف. */
  window.__nhDemoStorageReady = (function () {
    var keys = [K, UK, SK, K + '.mt', K + '.dirty', 'hms.demo', 'hms.demo.ver'];
    if (demoOff && !forceLoad) {
      _restorePending = false;
      keys.forEach(function (k) { _persistRemove(k); });
      return _flush();
    }
    if (forceLoad || staleDemo) { _restorePending = false; return _flush(); }
    return _idb().then(function (db) {
      if (!db) return false;
      return new Promise(function (resolve) {
        var vals = {}, left = keys.length;
        keys.forEach(function (k) {
          try {
            var req = db.transaction('kv', 'readonly').objectStore('kv').get(k);
            req.onsuccess = function () { vals[k] = req.result; if (--left === 0) resolve(vals); };
            req.onerror = function () { if (--left === 0) resolve(vals); };
          } catch (e) { if (--left === 0) resolve(vals); }
        });
      });
    }).then(function (vals) {
      _restorePending = false;
      if (!vals || vals === false) { if (_mem[K] != null) _persist(K, _mem[K]); return false; }
      var changed = false;
      var idbMt = +(vals[K + '.mt'] || 0), memMt = +(_mem[K + '.mt'] || 0);
      keys.forEach(function (k) {
        if (vals[k] == null || _dirtyBoot[k]) return;
        if (k === K && hasData && idbMt && memMt && idbMt < memMt) return;
        if (_mem[k] !== vals[k]) { _mem[k] = vals[k]; delete _gone[k]; changed = true; }
        if (_isMirror(k)) _rawSet(k, vals[k]);
      });
      if (vals[K] == null && _mem[K] != null) {
        /* أول مرة بعد الترحيل: احفظ الحالة الحالية في IndexedDB وفضّي localStorage */
        _persist(K, _mem[K]);
        _flush().then(function () { _rawRemove(K); });
      } else if (vals[K] != null) {
        _rawRemove(K);
      }
      keys.forEach(function (k) {
        if (_mem[k] != null && (_dirtyBoot[k] || vals[k] == null)) _persist(k, _mem[k]);
      });
      if (changed) {
        try {
          var sel = document.getElementById('nh-demo-role');
          var sess2 = JSON.parse(_mem[SK] || 'null');
          var us2 = JSON.parse(_mem[UK] || 'null');
          var cur2 = us2 && Array.isArray(us2.users) ? us2.users.filter(function (x) { return sess2 && x.u === sess2.u; })[0] : null;
          if (sel && cur2) sel.value = cur2.role;
        } catch (e) {}
        try { if (typeof window.render === 'function') window.render(); } catch (e) {}
      }
      return changed;
    }).catch(function () { return false; });
  })();
  /* 0.36.199: مسح البيانات التجريبية من الإعدادات */
  window.__nhDemoReset = function () {
    try {
      localStorage.removeItem(K); localStorage.removeItem(UK); localStorage.removeItem(SK);
      localStorage.removeItem(K + '.mt'); localStorage.removeItem(K + '.dirty');
      localStorage.removeItem('hms.demo'); localStorage.removeItem('hms.demo.ver');
      _rawSet(OFF, '1');
    } catch (e) {}
    Promise.race([_flush(), new Promise(function (r) { setTimeout(r, 900); })])
      .then(function () { location.replace(location.pathname); });
  };
  function bar() {
    if (!isPages) return;
    if (document.getElementById('nh-demo-bar')) return;
    var b = document.createElement('div');
    b.id = 'nh-demo-bar';
    b.setAttribute('dir', 'rtl');
    b.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:99998;background:#FEF3C7;color:#7A4B00;' +
      'border-bottom:1px solid #E9C46A;font:600 12px/1.4 Cairo,system-ui,Tahoma,sans-serif;display:flex;' +
      'gap:8px;align-items:center;justify-content:center;padding:6px 10px;flex-wrap:wrap;white-space:normal;overflow:visible;row-gap:6px;text-align:center';
    var sp = document.createElement('span');
    var narrow = (window.innerWidth || 400) < 640;
    sp.textContent = loadFailed ? 'مش قادر أحمل البيانات الوهمية — جرّب زر التحميل'
      : demoOff ? 'النسخة التجريبية فاضية'
      : narrow ? 'نسخة تجريبية — بيانات وهمية' : 'نسخة تجريبية — بيانات وهمية · وقت العرض ١:٣٠ م';
    if (loadFailed) sp.setAttribute('role', 'alert');
    sp.style.cssText = 'font-weight:800;white-space:nowrap';
    /* 0.36.199: «ابدأ فاضي» اتشال من الشريط — بقى في الإعدادات. والشريط فيه لينك دخول المدير */
    var bt = document.createElement('a');
    bt.href = '#';
    bt.textContent = 'ادخل كمدير';
    bt.style.cssText = 'font:inherit;background:#fff;color:#7A4B00;border:1px solid #E9C46A;border-radius:8px;padding:8px 12px;min-height:44px;cursor:pointer;display:inline-flex;align-items:center;text-decoration:none';
    bt.onclick = function (ev) {
      ev.preventDefault();
      try {
        var us2 = JSON.parse(localStorage.getItem(UK) || 'null');
        var adm2 = us2 && Array.isArray(us2.users) ? us2.users.filter(function (x) { return x.role === 'admin' && !x.disabled })[0] : null;
        if (!adm2) { alert('حساب المدير مش موجود في البيانات التجريبية.'); return; }
        localStorage.setItem(SK, JSON.stringify({ u: adm2.u, t: Date.now() }));
        location.reload();
      } catch (e) { alert('مش قادر أبدّل الحساب.'); }
    };
    var bl = document.createElement('button');
    bl.textContent = 'حمّل البيانات التجريبية';
    bl.style.cssText = 'font:inherit;background:#7A4B00;color:#fff;border:0;border-radius:8px;padding:8px 12px;min-height:44px;cursor:pointer';
    bl.onclick = function () {
      var cur2 = null; try { cur2 = JSON.parse(localStorage.getItem(K) || 'null'); } catch (e) {}
      var has = !!(cur2 && Array.isArray(cur2.patients) && cur2.patients.length > 0);
      if (has && !window.confirm('فيه بيانات موجودة بالفعل. تحميل البيانات التجريبية هيستبدلها. تكمل؟')) return;
      if (window.__nhDemoLoad()) {
        demoOff = false; loadFailed = false;
        Promise.race([_flush(), new Promise(function (r) { setTimeout(r, 900); })])
          .then(function () { location.reload(); });
      } else alert('مش قادر أحفظ البيانات الوهمية.');
    };
    /* 0.201: اختيار دور تجريبي — كل دور بيشوف اللي يخصه */
    var rl = document.createElement('select'); rl.id = 'nh-demo-role';
    rl.setAttribute('aria-label', 'اختيار الدور التجريبي');
    rl.style.cssText = 'font:inherit;background:#fff;color:#7A4B00;border:1px solid #E9C46A;border-radius:8px;padding:6px 8px;min-height:44px';
    var ROLES = [['reception', 'استقبال'], ['admin', 'مدير'], ['doctor', 'طبيب'], ['nurse', 'تمريض'], ['cashier', 'محاسب']];
    var usAll = []; try { usAll = (JSON.parse(localStorage.getItem(UK) || '{}').users) || []; } catch (e) {}
    var curRole = ''; try { var _cs = JSON.parse(localStorage.getItem(SK) || '{}'); var _cu = usAll.filter(function (x) { return x.u === _cs.u })[0]; curRole = _cu ? _cu.role : ''; } catch (e) {}
    ROLES.forEach(function (r) {
      var has = usAll.some(function (x) { return x.role === r[0] && !x.disabled });
      if (!has) return;
      var o = document.createElement('option');
      o.value = r[0]; o.textContent = 'دور: ' + r[1];
      if (r[0] === curRole) o.selected = true;
      rl.appendChild(o);
    });
    rl.onchange = function () {
      var want = rl.value;
      var u2 = usAll.filter(function (x) { return x.role === want && !x.disabled })[0];
      if (!u2) return;
      try { localStorage.setItem(SK, JSON.stringify({ u: u2.u, t: Date.now() })); } catch (e) {}
      location.reload();
    };
    var tools = document.createElement('span');
    tools.id = 'nh-demo-tools';
    tools.style.cssText = 'display:inline-flex;gap:8px;align-items:center;justify-content:center;flex-wrap:wrap';
    tools.appendChild(bl); tools.appendChild(rl); tools.appendChild(bt);
    var tg = document.createElement('button');
    tg.type = 'button';
    tg.style.cssText = 'font:inherit;background:#fff;color:#7A4B00;border:1px solid #E9C46A;border-radius:8px;padding:8px 12px;min-height:44px;cursor:pointer';
    var seen = false;
    try { seen = localStorage.getItem('hms.demo.barSeen') === '1'; localStorage.setItem('hms.demo.barSeen', '1'); } catch (e) {}
    var collapsed = narrow && seen && !demoOff && !loadFailed;
    function paintToggle() {
      tools.style.display = collapsed ? 'none' : 'inline-flex';
      tg.textContent = collapsed ? 'أدوات الديمو' : 'طيّ الشريط';
      tg.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      tg.setAttribute('aria-label', collapsed ? 'إظهار أدوات النسخة التجريبية' : 'طي أدوات النسخة التجريبية');
      b.style.padding = collapsed ? '3px 8px' : '6px 10px';
      if (typeof fit === 'function') setTimeout(fit, 0);
    }
    tg.onclick = function () { collapsed = !collapsed; paintToggle(); };
    b.appendChild(sp); b.appendChild(tools); b.appendChild(tg);
    paintToggle();
    document.body.insertBefore(b, document.body.firstChild);
    /* الدرج لازم يبقى فوق شريط الديمو عشان عنوانه وزرار إغلاقه يبانوا */
    var st0 = document.createElement('style');
    st0.textContent = '.pdr{z-index:100000!important}';
    document.head.appendChild(st0);
    function fit() {
      try {
        var h = b.offsetHeight || 30;
        /* ارتفاع الشريط كمتغير CSS — عشان قاعدة الطباعة تقدر تلغيه */
        document.documentElement.style.setProperty('--nh-demo-h', h + 'px');
        document.body.classList.add('nh-demo-on');
        /* الهيدر لاصق (sticky) — لازم ينزل تحت الشريط */
        var hd = document.querySelector('header');
        if (hd) hd.style.setProperty('top', h + 'px', 'important');
        var sub = document.getElementById('subtabs');
        if (sub) sub.style.setProperty('top', h + 'px', 'important');
      } catch (e) {}
    }
    fit();
    window.addEventListener('resize', fit);
    setTimeout(fit, 300); setTimeout(fit, 1200);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bar);
  else bar();
})();
