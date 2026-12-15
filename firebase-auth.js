// Authentication adapter: prefer Supabase Auth; keep Firebase Auth as a temporary fallback.
import {
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  updatePassword
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import {
  getProfile, getSupabaseSession, onSupabaseAuthStateChange,
  supabaseSignIn, supabaseSignOut, supabaseChangePassword
} from "./supabase-data.js";

function getAuth() {
  const auth = window.botamFirebase?.auth;
  if (!auth) throw new Error("관리자 인증이 아직 초기화되지 않았습니다.");
  return auth;
}
function validateAdminProfile(profile) {
  if (profile?.role !== "admin") throw new Error("관리자 계정만 로그인할 수 있습니다.");
  if (profile.account_status !== "active") throw new Error("이용할 수 없는 계정입니다.");
  return profile;
}

export async function firebaseSignIn(email, password) {
  const normalizedEmail = String(email || "").trim();
  if (!normalizedEmail || !password) throw new Error("이메일과 비밀번호를 입력해 주세요.");

  // Supabase Auth가 우선입니다. 기존 계정이 아직 옮겨지지 않은 경우에만 Firebase 인증으로 이어집니다.
  let supabaseSession = null;
  try {
    supabaseSession = await supabaseSignIn(normalizedEmail, password);
  } catch (error) {
    try { await supabaseSignOut(); } catch (_) {}
  }
  if (supabaseSession?.user) {
    if (getAuth().currentUser) {
      try { await signOut(getAuth()); } catch (_) {}
    }
    try {
      const profile = validateAdminProfile(await getProfile(supabaseSession.user.id));
      const user = { ...supabaseSession.user, uid: supabaseSession.user.id, authProvider: "supabase" };
      return { user, profile };
    } catch (error) {
      try { await supabaseSignOut(); } catch (_) {}
      throw error;
    }
  }

  const credential = await signInWithEmailAndPassword(getAuth(), normalizedEmail, password);
  try {
    const profile = validateAdminProfile(await getProfile(credential.user.uid));
    return { user: { ...credential.user, authProvider: "firebase" }, profile };
  } catch (error) {
    if (getAuth().currentUser?.uid === credential.user.uid) await signOut(getAuth());
    throw error;
  }
}

export async function firebaseSignOut() {
  try { await supabaseSignOut(); } catch (_) {}
  if (getAuth().currentUser) await signOut(getAuth());
}

export function watchFirebaseAuth(callback, onError = console.error) {
  let stopped = false;
  let supabaseActive = false;
  let firebaseUnsubscribe = null;

  const startFirebaseWatch = () => {
    if (stopped || supabaseActive || firebaseUnsubscribe) return;
    firebaseUnsubscribe = onAuthStateChanged(getAuth(), async user => {
      if (stopped || supabaseActive) return;
      if (!user) {
        callback({ user: null, profile: null });
        return;
      }
      try {
        const profile = validateAdminProfile(await getProfile(user.uid));
        if (!stopped && !supabaseActive) callback({ user: { ...user, authProvider: "firebase" }, profile });
      } catch (error) {
        onError(error);
        if (!stopped && !supabaseActive) callback({ user: null, profile: null, error });
      }
    }, onError);
  };

  const handleSupabaseSession = async session => {
    if (stopped) return;
    if (!session?.user) {
      supabaseActive = false;
      startFirebaseWatch();
      return;
    }
    supabaseActive = true;
    if (firebaseUnsubscribe) {
      firebaseUnsubscribe();
      firebaseUnsubscribe = null;
    }
    try {
      const profile = validateAdminProfile(await getProfile(session.user.id));
      if (!stopped && supabaseActive) {
        callback({ user: { ...session.user, uid: session.user.id, authProvider: "supabase" }, profile });
      }
    } catch (error) {
      onError(error);
      if (!stopped && supabaseActive) callback({ user: null, profile: null, error });
    }
  };

  const { data: { subscription } } = onSupabaseAuthStateChange((_event, session) => {
    // Supabase Auth listeners run under an internal lock; defer follow-up API calls.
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
  const user = getAuth().currentUser;
  if (!user) throw new Error("로그인이 필요합니다.");
  await updatePassword(user, newPassword);
}
