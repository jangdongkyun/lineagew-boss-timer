// Firebase Authentication adapter for the staged migration.
// This module is intentionally not wired into index.html until profile creation,
// account recovery, and every existing Supabase workflow have Firebase equivalents.
import {
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  updatePassword
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import { getProfile } from "./firebase-data.js";
import { doc, writeBatch } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";

function getAuth() {
  const auth = window.botamFirebase?.auth;
  if (!auth) throw new Error("Firebase 인증이 아직 초기화되지 않았습니다.");
  return auth;
}

export async function firebaseSignUp(email, password, nickname) {
  const normalizedEmail = String(email || "").trim().toLowerCase();
  const cleanNickname = String(nickname || "").trim();
  if (!normalizedEmail || !password || String(password).length < 6 || !cleanNickname) {
    throw new Error("이메일, 6자 이상 비밀번호, 닉네임을 확인해 주세요.");
  }
  const credential = await createUserWithEmailAndPassword(getAuth(), normalizedEmail, password);
  try {
    const db = window.botamFirebase?.db;
    if (!db) throw new Error("Firebase 데이터베이스가 아직 초기화되지 않았습니다.");
    const now = new Date().toISOString();
    const batch = writeBatch(db);
    batch.set(doc(db, "profiles", credential.user.uid), {
      id: credential.user.uid,
      email: normalizedEmail,
      nickname: cleanNickname,
      role: "member",
      account_status: "pending",
      last_server_id: 1,
      created_at: now,
      updated_at: now
    });
    batch.set(doc(db, "member_access", credential.user.uid), {
      user_id: credential.user.uid,
      email: normalizedEmail,
      nickname: cleanNickname,
      status: "pending",
      requested_at: now,
      created_at: now
    });
    await batch.commit();
    await signOut(getAuth());
    return { email: normalizedEmail, status: "pending" };
  } catch (error) {
    // Avoid leaving an Auth-only account if the Firestore registration fails.
    try { await (await import("https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js")).deleteUser(credential.user); } catch (_) {}
    throw error;
  }
}

export async function firebaseSignIn(email, password) {
  const normalizedEmail = String(email || "").trim();
  if (!normalizedEmail || !password) throw new Error("이메일과 비밀번호를 입력해 주세요.");
  const credential = await signInWithEmailAndPassword(getAuth(), normalizedEmail, password);
  try {
    const profile = await getProfile(credential.user.uid);
    if (profile.account_status !== "active") {
      await signOut(getAuth());
      throw new Error("승인된 혈맹원 계정만 로그인할 수 있습니다.");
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
}

export function watchFirebaseAuth(callback, onError = console.error) {
  return onAuthStateChanged(getAuth(), async user => {
    if (!user) {
      callback({ user: null, profile: null });
      return;
    }
    try {
      const profile = await getProfile(user.uid);
      if (profile.account_status !== "active") {
        await signOut(getAuth());
        callback({ user: null, profile: null, error: new Error("승인 대기 또는 이용 중지된 계정입니다.") });
        return;
      }
      callback({ user, profile });
    } catch (error) {
      onError(error);
      callback({ user: null, profile: null, error });
    }
  }, onError);
}


export async function submitFirebaseAccountRecovery(payload) {
  const { getFunctions, httpsCallable } = await import("https://www.gstatic.com/firebasejs/11.10.0/firebase-functions.js");
  const submit = httpsCallable(
    getFunctions(window.botamFirebase.app, "asia-northeast3"),
    "submitAccountRecovery"
  );
  const result = await submit(payload);
  if (!result.data?.success) throw new Error(result.data?.error || "신청 접수에 실패했습니다.");
  return result.data;
}


export async function reviewFirebaseAccountRecovery(payload) {
  const { getFunctions, httpsCallable } = await import("https://www.gstatic.com/firebasejs/11.10.0/firebase-functions.js");
  const review = httpsCallable(
    getFunctions(window.botamFirebase.app, "asia-northeast3"),
    "adminReviewAccountRecovery"
  );
  const result = await review(payload);
  if (!result.data?.success) throw new Error(result.data?.error || "복구 요청 처리에 실패했습니다.");
  return result.data;
}

export async function completeFirebaseAccountRecovery(payload) {
  const { getFunctions, httpsCallable } = await import("https://www.gstatic.com/firebasejs/11.10.0/firebase-functions.js");
  const complete = httpsCallable(
    getFunctions(window.botamFirebase.app, "asia-northeast3"),
    "completeAccountRecovery"
  );
  const result = await complete(payload);
  if (!result.data?.success) throw new Error(result.data?.error || "계정 복구에 실패했습니다.");
  return result.data;
}

export async function firebaseChangePassword(newPassword) {
  if (String(newPassword || "").length < 6) throw new Error("비밀번호는 6자 이상 입력해 주세요.");
  const user = getAuth().currentUser;
  if (!user) throw new Error("로그인이 필요합니다.");
  await updatePassword(user, newPassword);
}
