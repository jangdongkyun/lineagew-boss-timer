// Firebase Web SDK bootstrap for the staging migration branch only.
// These browser configuration values are public by design. Never place Admin SDK keys here.
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";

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
window.dispatchEvent(new CustomEvent("botam-firebase-ready", { detail: { projectId: firebaseConfig.projectId } }));

console.info("[보탐봇] Firebase 초기화 완료:", firebaseConfig.projectId);
