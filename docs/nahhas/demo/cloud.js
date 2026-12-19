/* HMS cloud: المزامنة السحابية معطّلة عمدًا في نسخة HMS المنفصلة.
   لا يوجد اتصال بـFirebase ولا بحسابات أو بيانات SalesFlow الأصلية.
   البيانات تُحفظ محليًا في متصفح المستخدم فقط. */
const HMS_CLOUD_DISABLED_MSG = 'المزامنة السحابية معطّلة في نسخة HMS المنفصلة. البيانات محفوظة على هذا الجهاز فقط.';
window.cloudPanel = () => '<h3>☁ السحابة</h3><div class=panel><p class=hint>' + HMS_CLOUD_DISABLED_MSG + '</p></div>';
window.cloudPush = () => {};
window.cloudSyncNow = async () => {};
window.cloudLink = async () => HMS_CLOUD_DISABLED_MSG;
window.cloudUnlink = async () => {};
window.cloudLinkSubmit = async ev => { if (ev) ev.preventDefault(); if (window.Swal) Swal.fire({ icon: 'info', text: HMS_CLOUD_DISABLED_MSG, confirmButtonText: 'تمام' }); else alert(HMS_CLOUD_DISABLED_MSG); };
window.cloudUnlinkAsk = async () => {};
window.cloudInfo = () => ({ on: false, email: '', last: '', status: HMS_CLOUD_DISABLED_MSG });
if (typeof window.onCloudState === 'function') window.onCloudState(false);
