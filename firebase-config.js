// Firebase Web SDK bootstrap for the staging migration branch only.
// These browser configuration values are public by design. Never place Admin SDK keys here.
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js";
import { getAuth, setPersistence, browserLocalPersistence } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";
export const firebaseConfig = {
  apiKey: "AIzaSyAv9lAmiBhEVt_RMvAgKdtMrXPyFKJOusI",
  authDomain: "lineagew-boss-timer-seoul.firebaseapp.com",
  projectId: "lineagew-boss-timer-seoul",
  storageBucket: "lineagew-boss-timer-seoul.firebasestorage.app",
  messagingSenderId: "545909686474",
  appId: "1:545909686474:web:326a640c32149a32d37433"
};
window.BOTAM_PUSH_WORKER_URL = "https://botam-boss-push-dryrun.applepodo.workers.dev";
export const BOTAM_VAPID_PUBLIC_KEY = "BBCfrBA_pMJQPyVivJWgKcPw5AYVdXB2S60WimPeSqTT27RRt2SHz4lWnCFveypAlpf9rawsuNIiNNd4764yn_Q";
export const firebaseApp = getApps().length ? getApps()[0] : initializeApp(firebaseConfig);
const firebaseAuth = getAuth(firebaseApp);
const firebaseDb = getFirestore(firebaseApp);
window.botamFirebase = Object.freeze({ app: firebaseApp, auth: firebaseAuth, db: firebaseDb, projectId: firebaseConfig.projectId, migrationStage: "fcm-client-registration" });
// Keep Firebase login across main/mini page navigation and PWA restarts.
const authPersistenceReady = setPersistence(firebaseAuth, browserLocalPersistence).catch(error => {
  console.warn("[보탐봇] 로컬 로그인 저장 설정 실패:", error);
  return firebaseAuth;
});
window.botamFirebaseReady = authPersistenceReady.then(() => window.botamFirebase);
window.dispatchEvent(new CustomEvent("botam-firebase-ready", { detail: { projectId: firebaseConfig.projectId } }));
console.info("[보탐봇] Firebase 초기화 완료:", firebaseConfig.projectId);
