/* LINEAGE W Boss Push - Firebase Cloud Messaging */
(() => {
  "use strict";
  let registered = false;
  window.bossPushRefresh = function () {
    const button = document.getElementById("pushMasterBtn");
    if (button) button.title = registered
      ? "이 기기는 Firebase 푸시 수신 기기로 등록되어 있습니다."
      : "푸시를 켜면 이 기기를 Firebase 푸시 수신 기기로 등록합니다.";
  };
  window.bossPushToggleDevice = async function (enabled) {
    const api = window.botamFirebasePush;
    if (!api) throw new Error("Firebase 푸시 기능을 불러오는 중입니다.");
    if (enabled) { await api.registerDevice(); registered = true; }
    else { await api.unregisterDevice(); registered = false; }
    window.bossPushRefresh();
    return true;
  };
  window.bossPushSendTest = async function () {
    if (!window.botamFirebasePush) throw new Error("Firebase 푸시 기능이 아직 준비되지 않았습니다.");
    return window.botamFirebasePush.sendTest();
  };
  window.bossPushRefresh();
})();
