// Firebase Web SDK bootstrap for the staging migration branch only.
// These browser configuration values are public by design. Never place Admin SDK keys here.
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";
import { getMessaging, isSupported, getToken, deleteToken } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-messaging.js";
import { getFunctions, httpsCallable } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-functions.js";

const firebaseConfig = {
  apiKey: "AIzaSyAv9lAmiBhEVt_RMvAgKdtMrXPyFKJOusI",
  authDomain: "lineagew-boss-timer-seoul.firebaseapp.com",
  projectId: "lineagew-boss-timer-seoul",
  storageBucket: "lineagew-boss-timer-seoul.firebasestorage.app",
  messagingSenderId: "545909686474",
  appId: "1:545909686474:web:326a640c32149a32d37433"
};

const firebaseApp = getApps().length ? getApps()[0] : initializeApp(firebaseConfig);
const firebaseAuth = getAuth(firebaseApp);
const firebaseDb = getFirestore(firebaseApp);
const firebaseFunctions = getFunctions(firebaseApp, "asia-northeast3");
const registerPushTokenCall = httpsCallable(firebaseFunctions, "registerPushToken");
const removePushTokenCall = httpsCallable(firebaseFunctions, "removePushToken");
const sendPersonalPushTestCall = httpsCallable(firebaseFunctions, "sendPersonalPushTest");
const BOTAM_VAPID_PUBLIC_KEY = "BBCfrBA_pMJQPyVivJWgKcPw5AYVdXB2S60WimPeSqTT27RRt2SHz4lWnCFveypAlpf9rawsuNIiNNd4764yn_Q";
let botamMessagingPromise = null;
async function getBotamMessaging() {
  if (!await isSupported()) throw new Error("이 브라우저는 Firebase 웹 푸시를 지원하지 않습니다.");
  if (!botamMessagingPromise) botamMessagingPromise = Promise.resolve(getMessaging(firebaseApp));
  return botamMessagingPromise;
}

// Expose read-only-by-convention handles for the existing classic scripts.
// Production remains on its existing site until the Firebase migration is fully verified.
window.botamFirebase = Object.freeze({
  app: firebaseApp,
  auth: firebaseAuth,
  db: firebaseDb,
  projectId: firebaseConfig.projectId,
  migrationStage: "bootstrap-only"
});

window.botamFirebaseReady = Promise.resolve(window.botamFirebase);
window.botamFirebasePush = Object.freeze({
  async registerDevice() {
    const messaging = await getBotamMessaging();
    if (!("Notification" in window)) throw new Error("이 브라우저는 알림을 지원하지 않습니다.");
    let permission = Notification.permission;
    if (permission !== "granted") permission = await Notification.requestPermission();
    if (permission !== "granted") throw new Error("휴대폰 알림 권한을 허용해 주세요.");
    const registration = await navigator.serviceWorker.ready;
    const token = await getToken(messaging, { vapidKey: BOTAM_VAPID_PUBLIC_KEY, serviceWorkerRegistration: registration });
    if (!token) throw new Error("푸시 등록 토큰을 발급받지 못했습니다.");
    await registerPushTokenCall({ token });
    return token;
  },
  async unregisterDevice() {
    const messaging = await getBotamMessaging();
    const registration = await navigator.serviceWorker.ready;
    const token = await getToken(messaging, { vapidKey: BOTAM_VAPID_PUBLIC_KEY, serviceWorkerRegistration: registration }).catch(() => "");
    if (token) await removePushTokenCall({ token });
    await deleteToken(messaging).catch(() => false);
    return true;
  },
  async sendTest() {
    const result = await sendPersonalPushTestCall({});
    return result.data || { ok: true };
  }
});
window.dispatchEvent(new CustomEvent("botam-firebase-ready", { detail: { projectId: firebaseConfig.projectId } }));

console.info("[보탐봇] Firebase 초기화 완료:", firebaseConfig.projectId);
