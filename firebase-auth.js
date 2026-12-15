// Supabase Auth is primary. Firebase Auth is loaded lazily only for legacy-account fallback.
import {
  getProfile, getSupabaseSession, onSupabaseAuthStateChange,
  supabaseSignIn, supabaseSignOut, supabaseChangePassword
} from "./supabase-data.js";

const FIREBASE_FALLBACK_FLAG = "botam_auth_provider_fallback";
const FIREBASE_AUTH_MODULE = "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";

function validateAdminProfile(profile) {
  if (profile?.role !== "admin") throw new Error("관리자 계정만 로그인할 수 있습니다.");
  if (profile.account_status !== "active") throw new Error("이용할 수 없는 계정입니다.");
  return profile;
}
async function ensureFirebaseAuth() {
  if (!window.botamFirebase?.auth) {
    await import("./firebase-config.js");
    if (window.botamFirebaseReady) await window.botamFirebaseReady;
  }
  const auth = window.botamFirebase?.auth;
  if (!auth) throw new Error("기존 관리자 인증을 불러오지 못했습니다.");
  return auth;
}

export async function firebaseSignIn(email, password) {
  const normalizedEmail = String(email || "").trim();
  if (!normalizedEmail || !password) throw new Error("이메일과 비밀번호를 입력해 주세요.");

  let supabaseError = null;
  try {
    const result = await supabaseSignIn(normalizedEmail, password);
    if (result?.user) {
      localStorage.removeItem(FIREBASE_FALLBACK_FLAG);
      const profile = validateAdminProfile(await getProfile(result.user.id));
      const firebaseAuth = window.botamFirebase?.auth;
      if (firebaseAuth?.currentUser) {
        const firebaseSdk = await import(FIREBASE_AUTH_MODULE);
        await firebaseSdk.signOut(firebaseAuth);
      }
      return {
        user: { ...result.user, uid: result.user.id, authProvider: "supabase" },
        profile
      };
    }
  } catch (error) {
    supabaseError = error;
    try { await supabaseSignOut(); } catch (_) {}
  }

  try {
    const auth = await ensureFirebaseAuth();
    const firebaseSdk = await import(FIREBASE_AUTH_MODULE);
    const credential = await firebaseSdk.signInWithEmailAndPassword(auth, normalizedEmail, password);
    localStorage.setItem(FIREBASE_FALLBACK_FLAG, "firebase");
    const profile = validateAdminProfile(await getProfile(credential.user.uid));
    return { user: { ...credential.user, authProvider: "firebase" }, profile };
  } catch (firebaseError) {
    const message = firebaseError?.message || String(firebaseError);
    if (supabaseError) throw new Error("Supabase 로그인과 기존 인증 모두 실패했습니다. " + message);
    throw firebaseError;
  }
}

export async function firebaseSignOut() {
  localStorage.removeItem(FIREBASE_FALLBACK_FLAG);
  try { await supabaseSignOut(); } catch (_) {}
  const auth = window.botamFirebase?.auth;
  if (auth?.currentUser) {
    const firebaseSdk = await import(FIREBASE_AUTH_MODULE);
    await firebaseSdk.signOut(auth);
  }
}

export function watchFirebaseAuth(callback, onError = console.error) {
  let stopped = false;
  let firebaseUnsubscribe = null;
  let activeSupabaseUid = null;

  const startFirebaseWatch = async () => {
    if (stopped || firebaseUnsubscribe || activeSupabaseUid ||
        localStorage.getItem(FIREBASE_FALLBACK_FLAG) !== "firebase") return;
    try {
      const auth = await ensureFirebaseAuth();
      if (stopped || activeSupabaseUid) return;
      const firebaseSdk = await import(FIREBASE_AUTH_MODULE);
      firebaseUnsubscribe = firebaseSdk.onAuthStateChanged(auth, async user => {
        if (stopped || activeSupabaseUid) return;
        if (!user) {
          callback({ user: null, profile: null });
          return;
        }
        try {
          const profile = validateAdminProfile(await getProfile(user.uid));
          if (!stopped && !activeSupabaseUid) {
            callback({ user: { ...user, authProvider: "firebase" }, profile });
          }
        } catch (error) {
          onError(error);
          if (!stopped && !activeSupabaseUid) callback({ user: null, profile: null, error });
        }
      }, onError);
    } catch (error) {
      onError(error);
      if (!stopped) callback({ user: null, profile: null, error });
    }
  };

  const handleSupabaseSession = async session => {
    if (stopped) return;
    if (!session?.user) {
      activeSupabaseUid = null;
      if (localStorage.getItem(FIREBASE_FALLBACK_FLAG) === "firebase") {
        await startFirebaseWatch();
      } else {
        callback({ user: null, profile: null });
      }
      return;
    }
    activeSupabaseUid = String(session.user.id);
    localStorage.removeItem(FIREBASE_FALLBACK_FLAG);
    if (firebaseUnsubscribe) {
      firebaseUnsubscribe();
      firebaseUnsubscribe = null;
    }
    try {
      const profile = validateAdminProfile(await getProfile(session.user.id));
      if (!stopped && activeSupabaseUid === String(session.user.id)) {
        callback({ user: { ...session.user, uid: session.user.id, authProvider: "supabase" }, profile });
      }
    } catch (error) {
      onError(error);
      if (!stopped) callback({ user: null, profile: null, error });
    }
  };

  const { data: { subscription } } = onSupabaseAuthStateChange((_event, session) => {
    setTimeout(() => handleSupabaseSession(session).catch(onError), 0);
  });
  getSupabaseSession().then(session => handleSupabaseSession(session)).catch(error => {
    onError(error);
    startFirebaseWatch();
  });

  return () => {
    stopped = true;
    subscription.unsubscribe();
    if (firebaseUnsubscribe) firebaseUnsubscribe();
  };
}

export async function firebaseChangePassword(newPassword) {
  if (String(newPassword || "").length < 6) throw new Error("비밀번호는 6자 이상 입력해 주세요.");
  const session = await getSupabaseSession();
  if (session?.user) {
    await supabaseChangePassword(newPassword);
    return;
  }
  const auth = await ensureFirebaseAuth();
  const user = auth.currentUser;
  if (!user) throw new Error("로그인이 필요합니다.");
  const firebaseSdk = await import(FIREBASE_AUTH_MODULE);
  await firebaseSdk.updatePassword(user, newPassword);
}
