// Firebase Authentication adapter for the staged migration.
// Firebase-only email/password authentication for the standalone migration app.
import {
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  updatePassword
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import { getProfile } from "./firebase-data.js";

function getAuth() {
  const auth = window.botamFirebase?.auth;
  if (!auth) throw new Error("Firebase 인증이 아직 초기화되지 않았습니다.");
  return auth;
}

export async function firebaseSignIn(email, password) {
  const normalizedEmail = String(email || "").trim();
  if (!normalizedEmail || !password) throw new Error("이메일과 비밀번호를 입력해 주세요.");
  const credential = await signInWithEmailAndPassword(getAuth(), normalizedEmail, password);
  try {
    let profile = await getProfile(credential.user.uid);
    if (profile.role !== "admin") {
      await signOut(getAuth());
      throw new Error("관리자 계정만 로그인할 수 있습니다.");
    }
    if (profile.account_status !== "active") {
      await signOut(getAuth());
      throw new Error("이용할 수 없는 계정입니다.");
    }
    // Best-effort: warm the Supabase failover admin session using the same credentials.
    try {
      const { mirrorAdminSignIn } = await import("./supabase-mirror.js");
      await mirrorAdminSignIn(normalizedEmail, password);
    } catch (mirrorError) {
      console.warn("[보탐봇] Supabase 대체 서버 관리자 동기화 로그인 보류:", mirrorError?.message || mirrorError);
    }
    return { user: credential.user, profile };
  } catch (error) {
    if (getAuth().currentUser?.uid === credential.user.uid) {
      await signOut(getAuth());
    }
    throw error;
  }
}

export async function firebaseSignOut() {
  await signOut(getAuth());
  try {
    const { mirrorAdminSignOut } = await import("./supabase-mirror.js");
    await mirrorAdminSignOut();
  } catch (error) {
    console.warn("[보탐봇] Supabase 대체 서버 로그아웃 동기화 보류:", error?.message || error);
  }
}

export function watchFirebaseAuth(callback, onError = console.error) {
  return onAuthStateChanged(getAuth(), async user => {
    if (!user) {
      callback({ user: null, profile: null });
      return;
    }
    try {
      let profile = await getProfile(user.uid);
      if (profile.role !== "admin") {
        await signOut(getAuth());
        callback({ user: null, profile: null });
        return;
      }
      if (profile.account_status !== "active") {
        await signOut(getAuth());
        callback({ user: null, profile: null, error: new Error("이용이 중지된 계정입니다.") });
        return;
      }
      callback({ user, profile });
    } catch (error) {
      onError(error);
      callback({ user: null, profile: null, error });
    }
  }, onError);
}


export async function firebaseChangePassword(newPassword) {
  if (String(newPassword || "").length < 6) throw new Error("비밀번호는 6자 이상 입력해 주세요.");
  const user = getAuth().currentUser;
  if (!user) throw new Error("로그인이 필요합니다.");
  await updatePassword(user, newPassword);
}
