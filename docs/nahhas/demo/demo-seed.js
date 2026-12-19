/* النسخة التجريبية الأونلاين: تحميل بيانات تجريبية تلقائيًا في نسخة الويب فقط.
   - السيرفر المحلي (localhost / 127.0.0.1) ما بيسيدش أبدًا.
   - لو فيه بيانات موجودة أصلًا، ما بنكتبش فوقها.
   - زر واحد في الشريط يمسح التجريبي ويفتح فاضي. */
(function () {
  var K = 'hms.v1.demo', UK = 'hms.users.demo', SK = 'hms.session.demo', OFF = 'hms.demo.off';
  var isPages = /\.github\.io$/i.test(location.hostname);
  if (!isPages) return;                       /* الويب المنشور بس */
  try { if (localStorage.getItem(OFF) === '1') return; } catch (e) { return; }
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
  window.__nhDemoLoad = function () {
    try {
      localStorage.setItem(K, JSON.stringify(D.state));
      localStorage.setItem(UK, JSON.stringify({ ver: 1, users: D.users }));
      localStorage.setItem(SK, JSON.stringify({ u: D.session, t: Date.now() }));
      localStorage.setItem('hms.demo', '1');
      localStorage.setItem('hms.demo.ver', DV || '0');
      try { localStorage.removeItem(OFF); } catch (e) {}
      return true;
    } catch (e) { return false; }
  };
  if (!hasData || staleDemo) window.__nhDemoLoad();
  /* 0.36.199: الدخول التلقائي في الديمو بدور محدود (استقبال) مش مدير — وصاحب المستشفى يقدر يدخل كمدير بلينك */
  try {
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
    var narrow = (window.innerWidth || 400) < 430;
    sp.textContent = narrow ? 'نسخة تجريبية' : 'نسخة تجريبية — بيانات وهمية';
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
    b.appendChild(sp); b.appendChild(bl); b.appendChild(bt);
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
