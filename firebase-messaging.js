// 서비스워커와 공유하는 기기별 푸시 마스터 상태(IndexedDB).
async function setWorkerPushEnabled(enabled) {
  if (!("indexedDB" in globalThis)) return;
  await new Promise((resolve, reject) => {
    const request = indexedDB.open("botam-alert-control", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("settings");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction("settings", "readwrite");
      tx.objectStore("settings").put({ value: !!enabled }, "pushEnabled");
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    };
  });
}
// Firebase Messaging SDK는 사용자가 푸시를 켤 때만 불러와 초기 앱 로딩을 가볍게 합니다.
import { doc, setDoc, deleteDoc } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";
import { firebaseApp, BOTAM_VAPID_PUBLIC_KEY } from "./firebase-config.js";

async function loadMessagingSdk() {
  return import("https://www.gstatic.com/firebasejs/11.10.0/firebase-messaging.js");
}
const DEVICE_KEY = "botam_fcm_device_doc";
export async function enableAppPush(uid) {
  if (!uid || uid !== window.botamFirebase?.auth?.currentUser?.uid) throw new Error("로그인이 필요합니다.");
  if (!("serviceWorker" in navigator) || !("Notification" in window)) throw new Error("이 브라우저는 앱 푸시를 지원하지 않습니다.");
  const { getMessaging, getToken, isSupported } = await loadMessagingSdk();
  if (!(await isSupported())) throw new Error("현재 브라우저에서 Firebase 앱 푸시를 지원하지 않습니다.");
  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new Error("알림 권한이 허용되지 않았습니다.");
  const registration = await navigator.serviceWorker.ready;
  const token = await getToken(getMessaging(firebaseApp), { vapidKey: BOTAM_VAPID_PUBLIC_KEY, serviceWorkerRegistration: registration });
  if (!token) throw new Error("FCM 기기 토큰을 발급받지 못했습니다.");
  const deviceId = uid + "_" + token.slice(0, 32).replace(/[^a-zA-Z0-9_-]/g, "_");
  await setDoc(doc(window.botamFirebase.db, "fcm_tokens", deviceId), { user_id: uid, token, platform: "web-pwa", enabled: true, updated_at: new Date().toISOString() }, { merge: true });
  try { localStorage.setItem(DEVICE_KEY, deviceId); } catch (_) {}
  await setWorkerPushEnabled(true);
  return { token, deviceId };
}
export async function disableAppPush(uid) {
  if (!uid || uid !== window.botamFirebase?.auth?.currentUser?.uid) throw new Error("로그인이 필요합니다.");
  await setWorkerPushEnabled(false);
  let deviceId = null;
  try { deviceId = localStorage.getItem(DEVICE_KEY); } catch (_) {}
  if (deviceId) await deleteDoc(doc(window.botamFirebase.db, "fcm_tokens", deviceId));
  const { getMessaging, deleteToken, isSupported } = await loadMessagingSdk();
  if (await isSupported()) { try { await deleteToken(getMessaging(firebaseApp)); } catch (error) { console.warn("FCM 토큰 해제:", error); } }
  try { localStorage.removeItem(DEVICE_KEY); } catch (_) {}
  return true;
}
