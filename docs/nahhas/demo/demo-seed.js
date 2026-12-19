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
      try { localStorage.removeItem(OFF); } catch (e) {}
      return true;
    } catch (e) { return false; }
  };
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
    sp.textContent = loadFailed ? 'مش قادر أحفظ البيانات الوهمية — مساحة المتصفح ممكن تكون مليانة'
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
      if (window.__nhDemoLoad()) location.reload();
      else alert('مش قادر أحفظ البيانات — مساحة المتصفح ممكن تكون مليانة.');
    };
    /* 0.36.199: مسح البيانات التجريبية من الإعدادات */
    window.__nhDemoReset = function () {
      try {
        localStorage.removeItem(K); localStorage.removeItem(UK); localStorage.removeItem(SK);
        localStorage.removeItem('hms.demo'); localStorage.setItem(OFF, '1');
      } catch (e) {}
      location.replace(location.pathname);
    };
    /* 0.201: اختيار دور تجريبي — كل دور بيشوف اللي يخصه */
    var rl = document.createElement('select');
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
