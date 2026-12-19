'use strict';
/* HMS: النسخ السحابي عبر Firebase معطّل عمدًا في نسخة HMS.
   لا توجد أي مفاتيح أو إعدادات Firebase في هذا الملف.
   النسخ الاحتياطي المعتمد: نسخة يومية مشفرة محليًا + نسخة خارج الجهاز (USB/هارد)
   بمفتاح منفصل — راجع دليل التشغيل. تفعيل سحابة لاحقًا يكون بمشروع المستشفى
   نفسه وبإعدادات تُدخل وقت التثبيت، لا تُحفظ في الريبو. */
function makeCloud() {
  return {
    async handle(p, m, a, req, res, send) {
      if (p.indexOf('/api/cloud') === 0) {
        send(res, 200, { ok: false, disabled: true, error: 'النسخ السحابي معطّل في نسخة HMS — استخدم النسخة اليومية المشفرة ونسخة خارج الجهاز' });
        return true;
      }
      return false;
    },
    async tick() { /* معطّل */ }
  };
}
module.exports = { makeCloud };
