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
  /* HMS: مستخدم طبيب تجريبي — البيانات فيها 8 مستخدمين من غير طبيب،
     وقائمة اختيار الدور فيها «طبيب» بس بتتفلتر بالمستخدمين المخزنين فما بتظهرش.
     الطبيب مربوط بسجل د. أحمد سامي عبد الله (باطنة) عشان يشوف مرضاه ومواعيده،
     وصلاحياته نسخة من قالب الطبيب في التطبيق. الاعتماد بنفس كلمة سر الديمو
     المشتركة (PBKDF2-HMAC-SHA256، 150000 تكرار) — الملح والهاش بس هنا. */
  function _demoDoctor() {
    return {
      u: 'doctor', name: 'د. أحمد سامي عبد الله', role: 'doctor', docId: 1000001,
      salt: 'b6c9dda0c42c8d20a79bca1d8b427ff4',
      hash: '41b1c5b7c6a71e3d4d4a8a3c5646c2e1bb9ed404cbc89e0f034f3ef1c6c65f31',
      disabled: false,
      perm: {
        pages: ['today', 'chat', 'patients', 'queue', 'inpatient', 'board', 'nursing', 'er', 'or', 'orders', 'lab', 'rad', 'pharmacy', 'incubators'],
        acts: ['chatUse', 'patientEdit', 'admit', 'erIntake', 'orBook', 'orderAdd', 'labVerify',
          'noteAdd', 'orManage', 'rxNew', 'medEdit', 'chargeAdd', 'incEdit', 'reqNew']
      },
      created: 1797645395600
    };
  }
  function _ensureDemoDoctor(users) {
    if (!Array.isArray(users)) return false;
    if (users.some(function (x) { return x && (x.role === 'doctor' || x.u === 'doctor'); })) return false;
    users.push(_demoDoctor());
    return true;
  }
  /* HMS chat: حسابات الديمو المخزنة صلاحياتها مقصوصة من غير شات —
     الشات الداخلي لكل الأدوار، فبنضيف الصفحة والفعل في البذرة بس */
  function _ensureDemoChat(users) {
    if (!Array.isArray(users)) return false;
    var changed = false;
    users.forEach(function (u) {
      if (!u || u.role === 'dev' || u.role === 'admin') return;
      u.perm = u.perm || { pages: [], acts: [] };
      u.perm.pages = Array.isArray(u.perm.pages) ? u.perm.pages : [];
      u.perm.acts = Array.isArray(u.perm.acts) ? u.perm.acts : [];
      if (u.perm.pages.indexOf('chat') < 0) { u.perm.pages.push('chat'); changed = true; }
      if (u.perm.acts.indexOf('chatUse') < 0) { u.perm.acts.push('chatUse'); changed = true; }
    });
    return changed;
  }
  /* HMS: دمج الطبيب في المستخدمين المخزنين (زائر راجع) + تجديد الجلسة.
     انتهاء الجلسة (خمول 30د/مطلق 12س) كان بيطرد زائر الديمو الراجع لشاشة
     الدخول؛ في الديمو بنجدّد t/last مع الحفاظ على المستخدم، والدخول
     الافتراضي يفضل استقبال. مقفول تمامًا لما الديمو OFF. */
  function _demoBootFixups() {
    if (demoOff) return false;
    var changed = false;
    try {
      var us = JSON.parse(localStorage.getItem(UK) || 'null');
      if (us && Array.isArray(us.users) && us.users.length) {
        var c1 = _ensureDemoDoctor(us.users), c2 = _ensureDemoChat(us.users);
        if (c1 || c2) { localStorage.setItem(UK, JSON.stringify(us)); changed = true; }
      }
    } catch (e) {}
    try {
      var sess = JSON.parse(localStorage.getItem(SK) || 'null');
      if (sess && sess.u) {
        var now = Date.now();
        localStorage.setItem(SK, JSON.stringify({ u: sess.u, t: now, last: now }));
        changed = true;
      }
    } catch (e) {}
    return changed;
  }
  /* 0.201: ٣ مرضى من تسجيل النهاردة عشان عدّاد «مرضى جدد» يقرا رقم حقيقي */
  function _freshPats(st) {
    try {
      var ps = (st.patients || []).filter(function (p) { return p && !p.deleted; });
      for (var i = 0; i < 3 && i < ps.length; i++) { ps[i].created = refDate; }
    } catch (e) {}
    return st;
  }
  /* HMS: تنظيف بيانات الديمو عند التحميل — من غير تعديل ملف البيانات الضخم يدويًا.
     معقولية إكلينيكية بس: أسماء/تصنيفات/أسرّة/حالة اجتماعية وملاحظات خفيفة،
     من غير أي تغيير في الأسعار أو الإجماليات أو التواريخ أو المرضى. */
  function _hmsClean(st) {
    try {
      (st.govs || []).forEach(function (g) {
        if (Array.isArray(g.centers)) g.centers = Array.from(new Set(g.centers));
      });
      var patOf = {}, sexOf = {};
      (st.patients || []).forEach(function (pt) { patOf[+pt.id] = pt; sexOf[+pt.id] = pt.sex; });
      function ageAt(pt, on) {
        if (!pt || !pt.birth || !on) return null;
        var b = String(pt.birth).slice(0, 10).split('-'), r = String(on).slice(0, 10).split('-');
        if (b.length < 3 || r.length < 3) return null;
        var a = (+r[0]) - (+b[0]);
        if ((+r[1]) < (+b[1]) || ((+r[1]) === (+b[1]) && (+r[2]) < (+b[2]))) a--;
        return a;
      }
      /* BHCG لذكر = دلالات أورام مش حمل (الحقول في charges اسمها desc) */
      (st.charges || []).forEach(function (c) {
        if (sexOf[+c.patient] !== 'ذكر') return;
        if (/حمل|BHCG/i.test(String(c.desc || ''))) c.desc = 'دلالات أورام BHCG';
        if (/حمل|BHCG/i.test(String(c.name || ''))) c.name = 'دلالات أورام BHCG';
      });
      /* عمليات ولادة لذكور → جراحة عامة بنفس السعر/التاريخ/المريض؛
         وولادة الإناث على د. منى الشريف (نساء وتوليد) */
      var genSurgeons = [
        { surgeon: 'د. طارق عبد العال', surgeonId: 1000003 },
        { surgeon: 'د. ماجد عبد الله', surgeonId: 1000007 }
      ];
      var convIdx = 0;
      (st.surgeries || []).forEach(function (x) {
        var proc = String(x.procedure || '');
        if (sexOf[+x.patient] === 'ذكر' && /ولادة طبيعية|ولادة قيصرية/.test(proc)) {
          var cesarean = proc.indexOf('قيصرية') >= 0;
          x.procedure = cesarean ? 'استئصال مرارة بالمنظار' : 'فتق إربي';
          x.opId = cesarean ? 1000002 : 1000003;
          x.cat = 1000001; x.catName = 'جراحة عامة';
          var gs = genSurgeons[convIdx++ % genSurgeons.length];
          x.surgeon = gs.surgeon; x.surgeonId = gs.surgeonId;
        } else if (sexOf[+x.patient] === 'أنثى' && /ولادة|رحم/.test(proc) && +x.surgeonId !== 1000004) {
          x.surgeon = 'د. منى الشريف'; x.surgeonId = 1000004;
        }
      });
      /* بنود فواتير الولادة لذكور: نفس التحويل، السعر والكمية زي ما هما.
         وبنود الحضانة لبالغين → إقامة غرفة فردية (sid لخدمة الإقامة لو موجودة) */
      var staySvc = (st.services || []).filter(function (s) { return +s.id === 1000080; })[0];
      (st.invoices || []).forEach(function (v) {
        var male = sexOf[+v.patient] === 'ذكر';
        var age = ageAt(patOf[+v.patient], refDate);
        (v.items || []).forEach(function (i) {
          var nm = String(i.name || '');
          if (male && /ولادة طبيعية/.test(nm)) i.name = nm.replace(/ولادة طبيعية/g, 'فتق إربي');
          else if (male && /ولادة قيصرية/.test(nm)) i.name = nm.replace(/ولادة قيصرية/g, 'استئصال مرارة بالمنظار');
          else if (nm === 'حضانة — رعاية يوم' && age != null && age >= 2) {
            i.name = 'إقامة — غرفة فردية';
            if (staySvc) i.sid = 1000080;
          }
        });
      });
      /* تنويم حضانة لعمر سنتين فأكثر → قسم داخلي غرفة فردية بسرير داخلي
         حتمي، مع الحفاظ على سعر الليلة وعدد الليالي والتشخيص والطبيب */
      var singleBeds = (st.beds || [])
        .filter(function (b) { return +b.dept === 1000001 && +b.rtype === 3; })
        .sort(function (a, b) { return (+a.id) - (+b.id); });
      var bedIdx = 0;
      (st.admissions || []).forEach(function (a) {
        if (+a.dept !== 1000003 && +a.roomType !== 5) return;
        var age = ageAt(patOf[+a.patient], refDate);
        if (age == null || age < 2) return;
        var bed = singleBeds.length ? singleBeds[bedIdx++ % singleBeds.length].id : a.bed;
        a.dept = 1000001; a.roomType = 3; a.roomTypeName = 'فردية'; a.bed = bed;
        (a.periods || []).forEach(function (p) {
          p.rtype = 3; p.rtypeName = 'فردية'; p.bed = bed; /* p.price زي ما هو */
        });
      });
      /* قُصّر متزوجين → أعزب/آنسة حسب النوع */
      (st.patients || []).forEach(function (pt) {
        var age = ageAt(pt, refDate);
        if (age != null && age < 18 && /^متزوج/.test(String(pt.marital || ''))) {
          pt.marital = pt.sex === 'ذكر' ? 'أعزب' : 'آنسة';
        }
      });
      /* ملاحظات خفيفة من التشخيص/الإجراء والحالة لو فاضية */
      (st.admissions || []).forEach(function (a) {
        if (String(a.notes || '').trim()) return;
        var dx = String(a.dx || '').trim() || 'حالة تحت المتابعة';
        a.notes = a.status === 'active'
          ? 'منوّم حاليًا — التشخيص: ' + dx + '. متابعة يومية بالعلامات الحيوية والعلاج المقرر.'
          : 'أُدخل بتشخيص: ' + dx + '، وخرج بحالة مستقرة مع تعليمات المتابعة.';
      });
      (st.surgeries || []).forEach(function (x) {
        if (String(x.notes || '').trim()) return;
        var proc = String(x.procedure || '').trim() || 'إجراء جراحي';
        x.notes = x.status === 'canceled' ? 'أُلغيت عملية ' + proc + ' قبل التنفيذ.'
          : x.status === 'scheduled' ? 'عملية ' + proc + ' مجدولة — تجهيز المريض والفحوصات قبلها.'
          : 'أُجريت عملية ' + proc + ' وتمت متابعة المريض بعدها حتى الاستقرار.';
      });
      /* SOAP + علامات حيوية للمنوّمين الحاليين بس (6) — قوالب حتمية،
         من غير اختلاق تاريخ مرضي لباقي المرضى */
      if (refDate) {
        if (!Array.isArray(st.soap)) st.soap = [];
        var vitals = [
          'الضغط 120/80 — النبض 78 — الحرارة 36.8 — التنفس 16 — تشبع الأكسجين 98%',
          'الضغط 130/85 — النبض 84 — الحرارة 37.1 — التنفس 18 — تشبع الأكسجين 97%',
          'الضغط 115/75 — النبض 72 — الحرارة 36.6 — التنفس 15 — تشبع الأكسجين 99%',
          'الضغط 125/80 — النبض 80 — الحرارة 36.9 — التنفس 17 — تشبع الأكسجين 98%',
          'الضغط 118/78 — النبض 76 — الحرارة 37.0 — التنفس 16 — تشبع الأكسجين 98%',
          'الضغط 122/82 — النبض 82 — الحرارة 36.7 — التنفس 17 — تشبع الأكسجين 97%'
        ];
        var nextSoapId = st.soap.reduce(function (m, n) { return Math.max(m, +n.id || 0); }, 1000000) + 1;
        (st.admissions || [])
          .filter(function (a) { return a.status === 'active'; })
          .sort(function (a, b) { return (+a.id) - (+b.id); })
          .slice(0, 6)
          .forEach(function (a, ix) {
            var exists = st.soap.some(function (n) {
              return +n.patient === +a.patient && String(n.date || '') === refDate;
            });
            if (exists) return;
            var dx = String(a.dx || '').trim() || 'حالة تحت المتابعة';
            var at = '12:' + (10 + ix * 7);
            st.soap.push({
              id: nextSoapId++, patient: +a.patient, date: refDate, at: at,
              sub: 'متابعة تنويم — ' + dx + '، والحالة العامة مستقرة.',
              obj: 'علامات حيوية: ' + vitals[ix % vitals.length] + '. فحص إكلينيكي مطمئن.',
              ass: dx,
              plan: 'استمرار العلاج المقرر والمتابعة اليومية، وإعادة التقييم قبل قرار الخروج.',
              signed: 1, signedBy: a.doctor || '', signedAt: at,
              by: a.doctor || '', files: []
            });
          });
      }
      /* HMS دفعة التشغيل السريري: أطفال/رضع وحضانات وحساسية ونتائج معمل لكل بند
         وحالة أسرّة قابلة للعرض — من غير أي فواتير جديدة أو تغيير إجماليات مالية.
         مواعيد البالغين اللي كانت في عيادة الأطفال بتتنقل للباطنة (نفس التاريخ/الرسم)،
         وبيتضاف ٢٤ طفلًا/رضيعًا بمواعيد أطفال و٣ تنويمات حضانة لرضع. */
      (function clinicalSeed() {
        if (!refDate || (st.cfg && st.cfg._clinicalSeed)) return;
        if (st.cfg) st.cfg._clinicalSeed = 1;
        function addDays(iso, n) {
          var d = new Date(iso + 'T00:00:00Z');
          d.setUTCDate(d.getUTCDate() + n);
          return d.toISOString().slice(0, 10);
        }
        function birthMonthsAgo(months) {
          var r = refDate.split('-'), y = +r[0], m = +r[1] - months;
          while (m <= 0) { m += 12; y--; }
          return y + '-' + (m < 10 ? '0' : '') + m + '-10';
        }
        var pedsClinic = (st.clinics || []).filter(function (c) { return /أطفال/.test(c.name || ''); })[0];
        var intClinic = (st.clinics || []).filter(function (c) { return /باطنة/.test(c.name || ''); })[0];
        var pedsDocs = (st.doctors || []).filter(function (d) { return /أطفال/.test(d.spec || ''); });
        var intDocs = (st.doctors || []).filter(function (d) { return /باطنة/.test(d.spec || ''); });
        if (pedsClinic && intClinic && intDocs.length) {
          var moved = {}, mi = 0;
          (st.appts || []).forEach(function (a) {
            if (+a.clinic !== +pedsClinic.id) return;
            var age = ageAt(patOf[+a.patient], refDate);
            if (age == null || age < 18) return;
            a.clinic = intClinic.id;
            a.doctor = intDocs[mi++ % intDocs.length].id;
            moved[+a.id] = 1;
          });
          (st.invoices || []).forEach(function (v) {
            if (moved[+v.appt] && +v.clinic === +pedsClinic.id) v.clinic = intClinic.id;
          });
        }
        var firstM = ['يوسف', 'عمر', 'آدم', 'حمزة', 'سليم', 'كريم', 'زياد', 'طارق', 'حسن', 'علي', 'مازن', 'رامي'];
        var firstF = ['مريم', 'نور', 'ليان', 'حبيبة', 'فريدة', 'سلمى', 'جودي', 'رنا', 'هنا', 'ملك', 'تاليا', 'دارين'];
        var fam = ['الشاذلي', 'عبد الرحمن', 'حسانين', 'النجار', 'سليمان', 'عوض', 'الشريف', 'منصور', 'حبيب', 'رزق', 'عثمان', 'فاروق'];
        var monthsList = [2, 4, 6, 9, 12, 15, 18, 22, 30, 36, 42, 48, 54, 60, 72, 84, 96, 108, 120, 132, 144, 60, 84, 108];
        var maxPatId = (st.patients || []).reduce(function (m, x) { return Math.max(m, +x.id || 0); }, 1000000);
        var maxPatNo = (st.patients || []).reduce(function (m, x) { return Math.max(m, +x.no || 0); }, 1000);
        var maxApptId = (st.appts || []).reduce(function (m, x) { return Math.max(m, +x.id || 0); }, 1000000);
        var kids = [];
        monthsList.forEach(function (months, i) {
          var female = i % 2 === 1;
          var first = female ? firstF[(i - 1) / 2] : firstM[i / 2];
          var father = ['أحمد', 'محمد', 'محمود', 'خالد', 'سامح', 'وليد'][i % 6];
          var guardian = (female ? 'والدة الطفلة' : 'والد الطفل') + ': ' + father + ' ' + fam[i % fam.length];
          var phone = '010' + String(20000000 + i * 137913).slice(0, 8);
          var kid = {
            id: ++maxPatId, no: String(++maxPatNo),
            name: first + ' ' + father + ' ' + fam[i % fam.length],
            phone: phone, sex: female ? 'أنثى' : 'ذكر',
            birth: birthMonthsAgo(months), birthEstimated: 1,
            ageEntered: { y: Math.floor(months / 12), mo: months % 12, at: refDate },
            gov: 'المنوفية', markaz: 'شبين الكوم', addr: 'شبين الكوم — المنوفية',
            notes: 'ولي الأمر: ' + guardian + ' — تليفون الولي ' + phone,
            marital: '', blood: ['O+', 'A+', 'B+', 'AB+'][i % 4], nation: 'مصري',
            created: addDays(refDate, -Math.min(months * 20, 300)),
            by: 'أ. هدى مصطفى كامل'
          };
          st.patients.push(kid); patOf[+kid.id] = kid; kids.push(kid);
          if (pedsClinic && pedsDocs.length) {
            var doc = pedsDocs[i % pedsDocs.length].id;
            st.appts.push({
              id: ++maxApptId, patient: kid.id, clinic: pedsClinic.id, doctor: doc,
              date: addDays(refDate, -(3 + (i * 7) % 80)), time: '10:' + (10 + (i % 5) * 10),
              no: i + 1, fee: 0, status: 'done', overlap: 0, doneAt: '10:45'
            });
            /* HMS polish: أول ٣ رضّع دول بتوع الحضانات — مواعيد عيادة النهارده
               بتروح للأطفال ٤..٧ عشان المنوّم ما يبقاش في العيادة في نفس الوقت،
               والوقت مكتوب بصفرين دايمًا (11:00 مش 11:0). */
            var todayKid = i >= 3 && i < 7;
            var slot = i - 3;
            st.appts.push({
              id: ++maxApptId, patient: kid.id, clinic: pedsClinic.id, doctor: doc,
              date: todayKid ? refDate : addDays(refDate, -(1 + (i * 11) % 40)),
              time: todayKid ? ('11:' + (slot * 10 < 10 ? '0' : '') + (slot * 10)) : '12:00',
              no: 40 + i, fee: 0,
              status: todayKid ? (slot < 2 ? 'waiting' : slot === 2 ? 'called' : 'done') : 'done',
              overlap: 0, doneAt: todayKid && slot < 3 ? '' : '12:30'
            });
          }
        });
        /* ٣ رضّع في الحضانات (INC-1..3) — من غير فاتورة دلوقتي، الإقامة بتتفوتر عند الخروج */
        var incBeds = (st.beds || []).filter(function (b) { return +b.dept === 1000003; })
          .sort(function (a, b) { return (+a.id) - (+b.id); });
        var maxAdmId = (st.admissions || []).reduce(function (m, x) { return Math.max(m, +x.id || 0); }, 1000000);
        var incDx = ['يرقان وليدي — متابعة وعلاج ضوئي بالحضانة',
          'نقص وزن الولادة — تغذية ومتابعة بالحضانة',
          'ضيق تنفس وليدي بسيط — أكسجين ومتابعة بالحضانة'];
        kids.slice(0, 3).forEach(function (kid, i) {
          var bed = incBeds[i]; if (!bed) return;
          var inDate = addDays(refDate, -(i + 1));
          st.admissions.push({
            id: ++maxAdmId, no: String(maxAdmId), patient: kid.id, dept: 1000003, bed: bed.id,
            doctor: pedsDocs.length ? pedsDocs[i % pedsDocs.length].name : 'د. هدى فتحي السيد',
            dx: incDx[i],
            notes: 'رضيع بالحضانة — ' + kid.notes + '. متابعة علامات حيوية وتغذية كل ٣ ساعات.',
            dateIn: inDate, atIn: '09:30', atInISO: inDate + 'T09:30:00',
            roomType: 5, roomTypeName: 'حضانة', nightRate: 1900,
            periods: [{ bed: bed.id, rtype: 5, rtypeName: 'حضانة', price: 1900, from: inDate + 'T09:30:00', to: null }],
            dateOut: '', atOut: '', atOutISO: '', nights: 0, days: 0,
            status: 'active', by: 'أ. هدى مصطفى كامل',
            vitals: [{ id: 1, date: refDate, at: '12:30', temp: '36.8', bp: '', pulse: String(138 + i * 4),
              resp: String(40 + i * 2), spo2: '98', sugar: '', by: 'التمريض' }],
            meds: [], notes2: [], handover: []
          });
        });
        /* حالة أسرّة قابلة للعرض: واحد تنظيف وواحد خارج الخدمة */
        (st.beds || []).forEach(function (b) {
          if (b.name === '107') { b.clean = 1; b.cleanSince = refDate + ' 09:15'; b.cleanReason = 'خروج مريض'; }
          if (b.name === '208') { b.oos = 1; b.oosSince = refDate + ' 08:00'; b.oosReason = 'صيانة تكييف'; }
        });
        /* مادة فعالة للأصناف الشائعة عشان فحص الحساسية/التكرار يشتغل بالاسم والمادة */
        var ingRules = [
          [/أموكسيل|أموكسيسيلين/, 'أموكسيسيلين'], [/أمبيسيلين/, 'أمبيسيلين'],
          [/سيفترياكسون|سيفوتاكس|سيفالوسبورين/, 'سيفالوسبورين'],
          [/باراسيتامول|سيتال|بانادول/, 'باراسيتامول'],
          [/ديكلوفيناك|فولتارين|كتافلام/, 'ديكلوفيناك'],
          [/بروفين|ايبوبروفين|إيبوبروفين/, 'إيبوبروفين'],
          [/أسبوسيد|أسبرين|اسبرين/, 'أسبرين'], [/أوجمنتين/, 'أموكسيسيلين'],
          [/زيثروماكس/, 'أزيثروميسين'], [/ميترونيدازول/, 'ميترونيدازول']
        ];
        (st.items || []).forEach(function (it) {
          if (it.ing) return;
          for (var r = 0; r < ingRules.length; r++) {
            if (ingRules[r][0].test(it.name || '')) { it.ing = ingRules[r][1]; break; }
          }
        });
        /* حساسية قابلة للعرض: روشتة جديدة فيها أمبيسيلين لمريض عنده حساسية بنسلين،
           وروشتة سيفالوسبورين مكررة لمريض عنده حساسية سيفالوسبورين */
        if (!Array.isArray(st.allergies)) st.allergies = [];
        function addAllergy(pid, substance, reaction, severity) {
          if (!patOf[+pid]) return;
          if (st.allergies.some(function (a) { return +a.patient === +pid && a.substance === substance; })) return;
          var nid = st.allergies.reduce(function (m, a) { return Math.max(m, +a.id || 0); }, 1000000) + 1;
          st.allergies.push({ id: nid, patient: +pid, date: refDate, by: 'د. أحمد سامي عبد الله',
            substance: substance, reaction: reaction, severity: severity });
        }
        addAllergy(1000200, 'بنسلين', 'طفح جلدي وحكة بعد جرعة بنسلين سابقة', 'شديدة');
        addAllergy(1000385, 'سيفالوسبورين', 'تورم بالشفاه بعد سيفترياكسون', 'متوسطة');
        /* HMS polish: حالتا الحساسية القابلتين للعرض لازم يبقوا حديثتين ولسه جداد
           (RX-1099 كانت بتاريخ سبتمبر ولسه «جديدة») — التاريخ والحالة بس، من غير
           أي تغيير في البنود أو الأسعار أو الإجماليات. */
        [['RX-1099', refDate], ['RX-1084', addDays(refDate, -1)]].forEach(function (pair) {
          (st.rxs || []).forEach(function (r) {
            if (String(r.no || '') !== pair[0]) return;
            r.date = pair[1]; r.status = 'new';
            delete r.dispAt; delete r.dispBy; delete r.dispensedAt;
            if (!r.invoice) delete r.invoice;
          });
        });
        addAllergy(1000222, 'سلفا', 'طفح جلدي', 'متوسطة');
        /* نتائج معمل لكل بند للطلبات اللي نتيجتها جاهزة/معتمدة/اتسلمت */
        var LABV = {
          'صورة دم كاملة CBC': ['13.2', 'g/dL', '12-16'], 'صورة دم مع صفائح': ['13.6', 'g/dL', '12-16'],
          'سكر صائم': ['104', 'mg/dL', '70-99'], 'سكر عشوائي': ['128', 'mg/dL', '70-140'],
          'سكر تراكمي HbA1c': ['6.1', '%', '4.0-5.6'], 'كوليسترول كلي': ['186', 'mg/dL', '0-200'],
          'دهون ثلاثية': ['142', 'mg/dL', '0-150'], 'HDL': ['48', 'mg/dL', '40-60'],
          'LDL': ['112', 'mg/dL', '0-130'], 'بولينا': ['32', 'mg/dL', '15-45'],
          'كرياتينين': ['0.9', 'mg/dL', '0.6-1.3'], 'حمض يوريك': ['5.8', 'mg/dL', '3.5-7.2'],
          'ألبومين': ['4.1', 'g/dL', '3.5-5.0'], 'بيليروبين كلي': ['0.8', 'mg/dL', '0.2-1.2'],
          'SGOT': ['34', 'U/L', '5-40'], 'SGPT': ['41', 'U/L', '7-56'],
          'صوديوم': ['140', 'mmol/L', '136-145'], 'بوتاسيوم': ['4.3', 'mmol/L', '3.5-5.1'],
          'كالسيوم': ['9.4', 'mg/dL', '8.5-10.5'], 'سرعة ترسيب ESR': ['18', 'mm/hr', '0-20'],
          'CRP': ['14', 'mg/L', '0-10'], 'فيتامين د': ['24', 'ng/mL', '30-100'],
          'فيتامين ب١٢': ['420', 'pg/mL', '200-900'], 'هرمون الغدة TSH': ['2.4', 'mIU/L', '0.4-4.2'],
          'T3': ['132', 'ng/dL', '80-200'], 'T4': ['8.1', 'µg/dL', '5.0-12.0'],
          'حمل رقمي BHCG': ['2', 'mIU/mL', '0-5'], 'أميلاز': ['72', 'U/L', '30-110'],
          'إنزيمات القلب Troponin': ['0.02', 'ng/mL', '0-0.04'],
          'تحليل بول كامل': ['طبيعي — لا سكر ولا زلال', '', ''],
          'مزرعة بول': ['لا يوجد نمو بكتيري', '', ''],
          'هيباتيت B': ['سلبي', '', ''], 'هيباتيت C': ['سلبي', '', ''],
          'فيروس HIV': ['سلبي', '', ''], 'تحليل براز': ['لا طفيليات', '', ''],
          'وظائف كبد وكلى': ['ضمن المعدل الطبيعي', '', '']
        };
        function flagOf(v, range) {
          var n = parseFloat(String(v).replace(/[^0-9.\-]/g, ''));
          var m = String(range || '').match(/([0-9.]+)\s*-\s*([0-9.]+)/);
          if (isNaN(n) || !m) return '';
          return n < +m[1] ? 'low' : n > +m[2] ? 'high' : 'normal';
        }
        (st.orders || []).forEach(function (o) {
          if ((o.kind || 'lab') === 'rad') {
            if (!o.findings && o.result) o.findings = o.result;
            return;
          }
          var ready = ['resulted', 'verified', 'delivered'].indexOf(o.status) >= 0;
          (o.items || []).forEach(function (i, ix) {
            var t = LABV[String(i.name || '').trim()];
            if (t) {
              if (!i.unit) i.unit = t[1];
              if (!i.range) i.range = t[2];
              if (ready && (i.value == null || i.value === '')) {
                var base = parseFloat(t[0]);
                if (!isNaN(base) && t[2]) {
                  var f = [0.95, 1, 1.05, 1.12, 0.9][((+o.id || 0) + ix) % 5];
                  var v = base * f;
                  i.value = String(Math.round(v * 100) / 100);
                } else i.value = t[0];
                i.done = true;
                i.flag = flagOf(i.value, i.range);
              }
            }
          });
        });
        (st.surgeries || []).forEach(function (x) {
          if (!x.durMin && (x.status === 'scheduled' || x.status === 'in_theatre')) x.durMin = 120;
        });
        /* HMS polish — تأكيد اتساق البذرة: المنوّم النشط (ومنهم رضّع الحضانات)
           ما ينفعش يبقى عنده موعد عيادة النهارده منتظر/تحت الكشف في نفس الوقت.
           أي تعارض بيتصلّح من غير ما عدد مواعيد النهارده أو الإجماليات تتغير. */
        var activeAdmOf = {};
        (st.admissions || []).forEach(function (a) {
          if (a.status === 'active') activeAdmOf[+a.patient] = a;
        });
        (st.appts || []).forEach(function (a) {
          var adm = activeAdmOf[+a.patient];
          if (!adm || String(a.date || '') !== refDate ||
              (a.status !== 'waiting' && a.status !== 'called')) return;
          if (String(adm.dateIn || '') === refDate) {
            /* اتكشف في العيادة الصبح وبعدين اتنوّم — نفس اليوم ونفس الفاتورة */
            a.time = '09:30'; a.status = 'done'; a.doneAt = '09:45';
          } else {
            /* منوّم من قبل النهارده: الموعد بيروح لمريض تاني مش منوّم،
               وفاتورته المرتبطة بتتنقل معاه عشان الإجماليات ما تتغيرش */
            var busy = {};
            (st.appts || []).forEach(function (x) {
              if (String(x.date || '') === refDate) busy[+x.patient] = 1;
            });
            var cand = (st.patients || []).filter(function (p) {
              return !p.deleted && !activeAdmOf[+p.id] && !busy[+p.id];
            }).sort(function (x, y) { return (+x.id) - (+y.id); })[0];
            if (cand) {
              (st.invoices || []).forEach(function (v) {
                if (+v.appt === +a.id) v.patient = cand.id;
              });
              a.patient = cand.id;
            } else { a.status = 'done'; a.doneAt = a.doneAt || '12:30'; }
          }
        });
      })();
      /* HMS fix: توحيد مفردات الحالات في البذرة نفسها — عمليات canceled→cancelled،
         طلبات قديمة للقياسية، تقويم فترات مطالبات غير حقيقية، وطريقة تحصيل صريحة للجهات */
      (st.surgeries || []).forEach(function (x) {
        if (x.status === 'canceled') x.status = 'cancelled';
        if (x.status === 'cancelled') x.canceled = 1;
        else if (x.status === 'done' || x.status === 'scheduled') x.canceled = 0;
      });
      var _ordMap = { done: 'resulted', ready: 'verified', closed: 'delivered', canceled: 'cancelled', cancel: 'cancelled' };
      (st.orders || []).forEach(function (o) { if (_ordMap[o.status]) o.status = _ordMap[o.status]; });
      function _clampD(d) {
        var m = String(d || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (!m) return d;
        var last = new Date(+m[1], +m[2], 0).getDate();
        return (+m[2] >= 1 && +m[2] <= 12 && +m[3] > last)
          ? (m[1] + '-' + m[2] + '-' + String(last).padStart(2, '0')) : d;
      }
      (st.claims || []).forEach(function (c) { c.from = _clampD(c.from); c.to = _clampD(c.to); });
      (st.compPays || []).forEach(function (x) { if (!x.method) x.method = 'cash'; });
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
     المخزون لأن الكميات محسوبة منها. وrev بتاع الحركات بيتمسح: في بيانات
     الديمو هو ختم مزامنة على كل حركة، لكن دفتر التطبيق بيقراه علامة حركة
     عكسية (إلغاء استلام) فكان بيستبعد كل الحركات من تكلفة الصرف/المخزون.
     حركات الإلغاء الحقيقية بتتعرف من note/refKind، وmvAdd ما بيحطش rev. */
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
      (st.moves || []).forEach(function (m) { delete m.rev; });
      function walk(o, top) {
        if (!o || typeof o !== 'object') return;
        if (Array.isArray(o)) { o.forEach(function (x) { walk(x, top); }); return; }
        Object.keys(o).forEach(function (k) {
          var v = o[k];
          if (k === 'updatedAt' || k === 'updatedBy' || k === 'rev' ||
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
  /* HMS chat: أمثلة شات ظاهرة — جروب المستشفى + قسم + محادثة خاصة،
     بأسماء موظفين مربوطين بحسابات الديمو عشان الهوية تتاخد من الدخول */
  function _seedChat(st) {
    try {
      var emps = st.employees || [];
      var byName = function (frag) { return emps.filter(function (e) { return String(e.name || '').indexOf(frag) >= 0; })[0]; };
      var mgr = byName('محمد النحاس'), rec = byName('هدى مصطفى'), nur = byName('سارة عبد');
      if (!mgr || !rec || !nur) return;
      st.chatGroups = Array.isArray(st.chatGroups) ? st.chatGroups : [];
      st.msgs = Array.isArray(st.msgs) ? st.msgs : [];
      var allG = st.chatGroups.filter(function (g) { return g.kind === 'all' && !g.deleted; })[0];
      if (!allG) { allG = { id: 1000001, name: 'كل المستشفى', kind: 'all', members: [], by: 'النظام', created: refDate }; st.chatGroups.push(allG); }
      allG.name = 'كل المستشفى';
      var deptG = st.chatGroups.filter(function (g) { return g.kind === 'dept' && /تمريض/.test(g.name); })[0];
      if (!deptG) { deptG = { id: 1000010, name: 'التمريض', kind: 'dept', dept: 'التمريض', members: [], by: 'النظام', created: refDate }; st.chatGroups.push(deptG); }
      if (st.msgs.some(function (m) { return m.seedChat; })) return;
      var mid = Math.max.apply(null, [1000000].concat(st.msgs.map(function (m) { return +m.id || 0; })));
      var base = Date.parse((refDate || '2026-12-19') + 'T12:00:00');
      var add = function (thr, from, text, mins, readBy) {
        st.msgs.push({ id: ++mid, thr: thr, from: from.id, fromName: from.name, text: text,
          at: new Date(base - mins * 60000).toTimeString().slice(0, 5), ts: base - mins * 60000,
          kind: 'msg', readBy: readBy || [from.id], seedChat: 1 });
      };
      add('g:' + allG.id, mgr, 'صباح الخير يا جماعة — اجتماع الورديات الساعة ٢ في قاعة الاجتماعات.', 180, [mgr.id, rec.id, nur.id]);
      add('g:' + allG.id, rec, 'تمام يا فندم، الاستقبال جاهز وقائمة العيادات اتحدثت.', 165, [rec.id, mgr.id]);
      add('g:' + deptG.id, nur, 'تسليم الوردية: حالة غرفة ٣٠٢ مستقرة والعلامات اتسجلت.', 90, [nur.id]);
      var dm = 'd:' + [nur.id, rec.id].sort(function (a, b) { return String(a).localeCompare(String(b)); })
        .map(encodeURIComponent).join('~');
      add(dm, rec, 'أستاذة سارة، مريض العيادة اللي اتحول للداخلي وصل عندكم؟', 45, [rec.id, nur.id]);
      add(dm, nur, 'وصل وتم تسكينه، شكرًا يا أستاذة هدى.', 40, [nur.id]);
    } catch (e) {}
  }
  if (Array.isArray(D.users)) { _ensureDemoDoctor(D.users); _ensureDemoChat(D.users); }
  if (D.state) _hmsClean(D.state);
  if (D.state) _slimDemo(D.state);

  /* 0.36.230: أقسام اختيارية — في الديمو مفعّلة بأمثلة، وفي السيرفر الحقيقي مقفولة
     افتراضيًا لحد ما مدير المستشفى يفعّلها من إدارة الوحدات. */
  function _seedDepts(st) {
    if (!st || (st.cfg && st.cfg._deptSeed)) return;
    st.cfg = st.cfg || {}; st.cfg._deptSeed = 1;
    st.cfg.mods = st.cfg.mods || {};
    ['bloodbank','cssd','transport'].forEach(function (k) { st.cfg.mods[k] = 1; });
    var d = refDate || '2026-12-19';
    function plus(n) { var x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); }
    var who = 'مدير النظام';
    st.bloodUnits = st.bloodUnits || [];
    [['BB-101','O+','كرات دم حمراء',21],['BB-102','O-','كرات دم حمراء',14],['BB-103','A+','بلازما',40],
     ['BB-104','B+','كرات دم حمراء',5],['BB-105','AB+','صفائح',3],['BB-106','A-','دم كامل',18]
    ].forEach(function (u, i) {
      if (!st.bloodUnits.some(function (x) { return x.no === u[0]; }))
        st.bloodUnits.push({ id: 900001 + i, no: u[0], group: u[1], comp: u[2], expiry: plus(u[3]),
          source: 'تبرع', status: 'متاح', date: d, by: who, createdBy: who });
    });
    st.bloodIssues = st.bloodIssues || [];
    st.cssdCycles = st.cssdCycles || [];
    [['CSSD-01','طقم قيصرية','العمليات','تعقيم'],['CSSD-02','طقم عظام','العمليات','غسيل وتطهير'],
     ['CSSD-03','أدوات طوارئ','الطوارئ','جاهز للتسليم']].forEach(function (c, i) {
      if (!st.cssdCycles.some(function (x) { return x.code === c[0]; }))
        st.cssdCycles.push({ id: 900101 + i, code: c[0], setName: c[1], from: c[2], stage: c[3],
          date: d, at: '10:00', log: [{ stage: 'استلام', at: d + 'T09:00:00', by: who },
          { stage: c[3], at: d + 'T10:00:00', by: who }], by: who, createdBy: who });
    });
    st.transportReqs = st.transportReqs || [];
    if (!st.transportReqs.length) {
      var p0 = (st.patients || [])[0] || {};
      st.transportReqs.push({ id: 900201, kind: 'خارجي', patient: p0.id || 0, from: 'العناية المركزة',
        to: 'مستشفى الجامعة', car: 'س ع 1234', driver: 'عم حسن', status: 'في الطريق',
        date: d, at: '11:30', by: who, createdBy: who });
      st.transportReqs.push({ id: 900202, kind: 'داخلي', patient: 0, from: 'الطوارئ', to: 'الأشعة',
        car: '', driver: '', status: 'جديد', date: d, at: '12:00', by: who, createdBy: who });
    }
    st.safetyEvents = st.safetyEvents || [];
    if (!st.safetyEvents.length) {
      st.safetyEvents.push({ id: 900301, kind: 'حدث سلامة', dept: 'العناية المركزة', patient: 0,
        desc: 'ملاحظة جولة سلامة: إعادة تدريب على غسيل الأيدي', severity: 'بسيطة', status: 'مفتوح',
        date: d, at: '09:30', by: who, createdBy: who });
    }
  }
  if (D.state) _seedChat(D.state);
  if (D.state) _seedDepts(D.state);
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
      var _now = Date.now();
      localStorage.setItem(SK, JSON.stringify({ u: _lim.u, t: _now, last: _now }));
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
      if (pick) { var _n2 = Date.now(); localStorage.setItem(SK, JSON.stringify({ u: pick.u, t: _n2, last: _n2 })); }
    }
  } catch (e) {}
  /* زائر راجع: ادمج الطبيب في المخزن وجدّد الجلسة قبل إقلاع التطبيق */
  _demoBootFixups();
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
      /* الاسترجاع ممكن يرجّع مستخدمين/جلسة أقدم من الدمج الأول —
         نعيد الدمج والتجديد على المسترجَع ونحفظه */
      if (_demoBootFixups()) {
        changed = true;
        if (_mem[UK] != null) _persist(UK, _mem[UK]);
        if (_mem[SK] != null) _persist(SK, _mem[SK]);
      }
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
          if (sel && us2 && Array.isArray(us2.users) &&
              us2.users.some(function (x) { return x.role === 'doctor' && !x.disabled; }) &&
              !Array.prototype.some.call(sel.options || [], function (o) { return o.value === 'doctor'; })) {
            var _od = document.createElement('option');
            _od.value = 'doctor'; _od.textContent = 'دور: طبيب';
            sel.appendChild(_od);
          }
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
        var _na = Date.now();
        localStorage.setItem(SK, JSON.stringify({ u: adm2.u, t: _na, last: _na }));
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
      /* اقرا المستخدمين وقت التبديل — الدمج/الاسترجاع ممكن يضيف طبيب بعد بناء الشريط */
      var cur = usAll;
      try { cur = (JSON.parse(localStorage.getItem(UK) || '{}').users) || usAll; } catch (e) {}
      var u2 = cur.filter(function (x) { return x.role === want && !x.disabled })[0];
      if (!u2) return;
      try { var _nr = Date.now(); localStorage.setItem(SK, JSON.stringify({ u: u2.u, t: _nr, last: _nr })); } catch (e) {}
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
