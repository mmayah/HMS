# HMS server — مصدره وما استُبعد منه

منقول من `server-nahhas` في `mmayah/salesflow` عند `e95cfeffa7d19684115aef09f7c125cd3fa419cf`
بموافقة Moh الصريحة (2026-12-19) — **ملفات نصية فقط**.

## ما لم يُنسخ عمدًا

- `data/` كلها: قاعدة البيانات الحية وWAL/SHM والعناوين — بيانات تشغيل، ممنوع تدخل git
- `cloud.js` الأصلي: كان فيه إعدادات/مفتاح Firebase — اتستبدل بنسخة معطلة من غير أي أسرار
- `node.exe`, `node.7z`, `node.exe.xz`, `7zr.exe`: ملفات تنفيذية/ثنائية
- `dist/`, `public/` المولّدة، أدلة PDF الثنائية في `docs/`
- أي مفاتيح نسخ احتياطي أو كلمات سر أو بيانات مرضى

`.gitignore` في جذر الريبو بيستبعد `server/data/`, `server/backups/`, `*.db*`,
`*.nhbak`, `*.key`, `*.pem`, `server/public/`, `server/dist/` والثنائيات.

## البناء والتشغيل والاختبار

```text
node server/build.mjs          # يبني server/public من docs/nahhas (من غير بيانات ديمو)
node server/build.mjs --zip    # حزمة التوزيع الرسمية في server/dist + بصمتها في التقرير
node server/gen-cert.js <IP>   # شهادة HTTPS محلية
node server/server.js --no-open
node server/test/acceptance.mjs  # 52 اختبار قبول محلي ببيانات وهمية
```

الديمو العام على GitHub Pages منفصل تمامًا: مفاتيح `hms.*`، تخزين IndexedDB،
Firebase معطّل، ومفيش أي اتصال بالسيرفر ده.
