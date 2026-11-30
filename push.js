/* LINEAGE W Boss Push
 * 푸시 발송은 사용량과 안정성 확인이 끝날 때까지 잠정 중지합니다.
 * 기존 Supabase 기기 등록/해제 경로를 사용하지 않습니다.
 */
(() => {
  "use strict";

  window.bossPushRefresh = function () {
    const button = document.getElementById("pushMasterBtn");
    if (button) {
      button.title = "푸시 발송 기능은 안정화 확인 전까지 잠정 중지되어 있습니다.";
    }
  };

  // 설정 화면의 저장 흐름은 유지하되, 브라우저 구독이나 서버 발송을 시작하지 않습니다.
  window.bossPushToggleDevice = async function () {
    window.bossPushRefresh();
    return true;
  };

  window.bossPushRefresh();
})();
