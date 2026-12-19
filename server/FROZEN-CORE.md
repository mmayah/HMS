# النواة المجمّدة — الدخول والجلسات والأجهزة (FROZEN CORE)

> **القاعدة:** أي تعديل يلمس أي حاجة مذكورة في الملف ده ممنوع يتنشر إلا بعد ما
> **بوابة الإصدار تعدّي كاملة** (`node server/test/release-gate.mjs` من جذر الريبو،
> أو `node test/release-gate.mjs` من جوه `server/`) — دخول كل الأدوار + إعادة تشغيل
> على نفس البيانات (محاكاة التحديث من النسخة السابقة) من غير ما عدد السجلات يتغيّر.
> البوابة لازم تعدّي **قبل** النشر، مش بعده. لو البوابة وقعت: مفيش نشر، مهما كان
> التعديل صغير.

السبب: الدخول والجلسات والأجهزة هي أكتر حتة كسرت عند العميل فعليًا (حساب مدير
ما اتحفظش، جهاز جديد مستني اعتماد ومش ظاهر، GAMA شايف البرنامج فاضي، تجميد أول
تحميل). أي «تحسين» هنا من غير اختبار دخول حقيقي لكل دور بيرجع يكسر نفس الكسرة.

أرقام السطور تقريبية وبتتحرك مع كل إصدار — **أسماء الدوال والمسارات هي المرجع**.

---

## ١) `server/server.js` — مجمّد

### ثوابت وهوية الجلسة
- `HITER = 150000` (تكرارات PBKDF2 — لازم تفضل زي `HITER` في `docs/nahhas/app.js`)،
  `SESSION_HOURS = 12`، `SESSION_IDLE_MS` (خمول ساعة على السيرفر).
- `pbk(pass, salt)` — هاش كلمة السر. تغييره = كل الحسابات تقفل.
- `tokHash(t)` — التوكن بيتحفظ هاش بس في جدول `sessions`.
- `auth(req)` — قلب الجلسة: Bearer/`x-nh-token` + انتهاء/خمول + ربط الجلسة
  بالجهاز المعتمد (`sess_dev` + هيدر `x-nh-dev` لازم يطابق) + الجهاز مش محجوب
  ومعتمد + المستخدم مش معطّل. أي تخفيف هنا = ثغرة أو قفل على الناس.
- `invalidateAllSessions()` — إبطال كل الجلسات (استرجاع/تغيير حساس).

### المستخدمين والأدوار
- `isAdmin(u)` (admin أو dev)، `isDev(u)` (dev بس).
- `stripUser`, `listUsers(full)`, `visUsers(u)` (حساب المطور مش ظاهر لغيره)،
  `usersCount()`, `hospUsersCount()`, `devUsersCount()`, `isLoopback(req)`.
- `userPages(u)` — admin/dev صلاحياتهم كاملة **بالدور** (`null` = كل حاجة)
  مهما كان المخزن في `perm` (درس 0.36.221/229: صلاحيات قديمة ضيقة ما تقفلش
  على المدير/GAMA). `canColl(u, coll)`، `COLL_PAGES`، `CORE_COLLS`، `isColl`
  (فحص `hasOwnProperty` ضد مجموعات مسمومة زي `__proto__`).
- `filterState(u, stObj, exclude)` و`filterRow(...)` — فلترة الحالة حسب الدور
  (شات بالهوية حتى للمدير، إخفاء مرتبات الموظفين/الأطباء عن غير أهلها).
- `BOOT_HEAVY`، `DEV_BOOT`، `bootExclude(scope)`، `filteredStateJson(u, scope)`،
  `stateSig(u)`/`deltaSig(u)` — التحميل الأول الخفيف: الثقيل مش في الـbootstrap
  وبييجي دفعات. رجوع الثقيل للـbootstrap = تجميد المتصفح على بيانات سنين.

### الأجهزة
- `devLimit()` (الحد من السيرفر، افتراضي 14)، `devList()`, `devApproved()`,
  `adminSingleOn()`, `devTouch(fp, ...)` — تسجيل/اعتماد/حجب الجهاز، والاعتماد
  التلقائي لأول جهاز بس (أو `NH_AUTO_APPROVE_DEVICES=1` للاختبارات).
- جداول: `sessions`, `sess_dev`, `dev_reg`, `admin_bind` — شكلها وربطها ببعض مجمّد.

### مسارات الـAPI (داخل `handleApi`)
- `GET /api/hello` — حالة الإعداد (`setup`/`devSetup`) من غير تسريب تفاصيل.
- `POST /api/dev/init` — إنشاء `gama` مرة واحدة، من جهاز السيرفر (loopback) بس.
- `POST /api/login` — جسم `{u, p, dev}`: حد محاولات IP + حساب، خطأ موحّد
  (مفيش تعداد مستخدمين)، اسم مستخدم مش حساس لحالة الحروف، بصمة جهاز إلزامية
  (≥16)، اعتماد جهاز/حد أجهزة/«الأدمن من جهاز واحد»، إنشاء جلسة مربوطة بالجهاز.
- `POST /api/logout` — مسح الجلسة وربط الجهاز.
- `GET /api/bootstrap` + `GET /api/boot-chunk` — حالة أساسية + قائمة `deferred`
  بالثقيل وعدده، و`writable` لكل دور (غيابها كسر أول حفظ قبل كده).
- `GET /api/list` و`GET /api/home-kpis` — قوائم مقسّمة ومؤشرات من السيرفر
  (فحص `canColl` قبل أي قراءة).
- `GET/POST /api/users` — أول مدير من جهاز السيرفر بس (`firstRunUsers`)،
  ممنوع مسح آخر مدير/حساب المطور، تغيير كلمة سر/تعطيل/حذف يقفل جلسات المستخدم.
- `GET /api/devices` + `POST /api/devices/action` — اعتماد/حجب/طرد/حد/جهاز واحد.
- `POST /api/verify`، `POST /api/dev/password`، `POST /api/device`.
- بوابة الإعدادات الحساسة (mail/cloud/update/service/diag/devices/restore/backup)
  للمدير بس — على السيرفر مش في الواجهة بس.

## ٢) `server/client/net.js` — مجمّد

- مفاتيح التخزين: `TK='nh.tk'`, `DEVK='nh.dev'`, `SKEY='nahhas.session'`،
  وبصمة الجهاز الثابتة `nahhas.dev.fp` — تغيير أي مفتاح = كل الأجهزة تطلع بره
  و/أو تتسجل كأجهزة جديدة مستنية اعتماد.
- `req(url, opt)` — حقن `Authorization: Bearer` + `x-nh-dev` في كل طلب.
- `NH.login(u, p)` — توليد/قراءة بصمة الجهاز، إرسال `{u, p, dev, devName, agent}`،
  قفل جلسة المستخدم القديم عند التبديل، `resetSessionState()` قبل بدء الجديد،
  حفظ التوكن، ثم `NH.loadState()`.
- `NH.clearSession()` — الخروج بيتبعت بالتوكن **قبل** مسحه (العكس كان بيخلي
  الجلسة عايشة على السيرفر)، ومسح `SKEY`/`TK` وتصفير حالة الجلسة.
- `NH.session()` / `NH.setSession(u)`، `NH.devSetup()` / `NH.devInit(pass)`،
  `NH.saveUsers(x)` (بيرجع Promise بالنتيجة — إنشاء أول مدير يستنى الحفظ).
- `NH.loadState()` — كاش الجهاز ثم `/api/bootstrap`، تعيين `WRITABLE` من أول
  تحميل، والمجموعات المؤجلة فاضية لحد ما توصل دفعاتها.
- `startDeferredLoad(deferred, gen)` + `LOADING`/`LOADPCT`/`LOADCOLL`/`DEFERRED`
  و`okBar()`/`prog()` — شريط تقدم واضح بنسبة مئوية واسم المرحلة، من غير تجميد
  ومن غير قراءة متغيرات مش معرّفة (كسرة 0.36.231).
- `resetSessionState()` وعدّاد `GEN` — أي رد سحب قديم بعد خروج/تبديل بيترمي.
- `cacheKey()`/`cacheSave()`/`cacheGet()` — كاش أول تحميل الثقيل لكل مستخدم.

## ٣) `docs/nahhas/app.js` — أجزاء الدخول والصلاحيات مجمّدة

- `UKEY='hms.users'`, `SKEY='hms.session'`, `HITER=150000`.
- `PAGE_DEF`, `ACT_DEF`, `ROLES` (صفحات وأفعال كل دور)، `PAGE_PARENT`.
- `pbk(pass, salt)` و`verifyPass(pass, acc)` — نفس خوارزمية السيرفر بالظبط.
- `usersStore()` (ترحيلات الأدوار/الصفحات الفرعية مرة واحدة) و`saveUsers(x)`
  (مقفول أثناء معاينة الأدوار).
- `session()`/`setSession(u)`/`clearSession()`، `sessExpired(s)` (خمول 30 دقيقة
  أو 12 ساعة)، `sessTouch()`، `sessLockSilent()`.
- `realUser()` — المدير/GAMA صلاحيات كاملة بالدور مهما كان المخزن؛
  `curUser()` + `previewRole()`/`previewStart`/`previewExit` (معاينة GAMA
  للقراءة بس، الجلسة الحقيقية ما بتتغيرش).
- `canPage(p)` (صفحة `devset` للمطور بس، وحدة مقفولة مخفية) و`canAct(a)`،
  `isAdmin()`, `isDevU()`, `canUpd()`.
- `renderLogin(msg, ok)` + معالج `#lg-form`، `devInitBox()` + `#dev-form`،
  `renderSetup(...)` (شاشة أول مرة بس لما مفيش مستخدمين، بتحقق ظاهر بالعربي
  وانتظار حفظ السيرفر)، `bootAuth()`، `logout()`/`switchUser()`.

> `server/public/app.js` و`server/public/net.js` ملفات **مولّدة** من
> `server/build.mjs` — ما تتعدلش بالإيد أبدًا؛ التعديل في المصدر
> (`docs/nahhas/app.js` و`server/client/net.js`) وبعدين بناء. وكل تعديل يطبّق
> على نسخة السيرفر والديمو الأونلاين بالتوازي.

---

## قاعدة التعديل والنشر

1. أي لمس للي فوق — حتى لو «تنضيف» أو إعادة تسمية — يعتبر تعديل نواة مجمّدة.
2. قبل النشر لازم:
   - `node server/test/release-gate.mjs` يعدّي كله (exit code صفر):
     دخول/خروج/دخول تاني لكل دور (gama، admin، reception، cashier، nurse،
     lab، pharmacist، doctor، hr) على بيانات تقيلة مزروعة، bootstrap خفيف
     (الثقيل مش كامل فيه)، قوائم ومؤشرات من السيرفر، حفظ مريض وفاتورة،
     وإعادة تشغيل على نفس البيانات من غير تغيّر في الأعداد.
   - محاكاة تحديث حقيقية عند توفر حزمة: `GATE_UPDATE_ZIP=<مسار الحزمة>
     node server/test/release-gate.mjs` (بيفك الحزمة فوق نسخة من مجلد السيرفر
     ويعيد التشغيل على نفس مجلد البيانات).
   - اختبارات الدخول الموجودة تفضل خضراء (خصوصًا `login-231.test.mjs`).
3. لو البوابة وقعت، التعديل ما يتنشرش — يتصلح الأول أو يتلغي. مفيش «هننشر
   ونشوف عند العميل».
4. تغيير مقصود في سلوك مجمّد (مثلًا مدة الجلسة أو حد الأجهزة) لازم يتسجل هنا
   في نفس التعديل: إيه اتغيّر وليه، والبوابة تتحدث لو العقد اتغيّر.
