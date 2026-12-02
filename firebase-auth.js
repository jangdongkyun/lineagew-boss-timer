// Firebase Authentication adapter for the staged migration.
// Firebase-only email/password authentication for the standalone migration app.
import {
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  updatePassword
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import { getProfile } from "./firebase-data.js?v=20261202-stability2";
import { doc, writeBatch, updateDoc, setDoc } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";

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
      account_status: "active",
      last_server_id: 1,
      created_at: now,
      updated_at: now
    });
    batch.set(doc(db, "public_members", credential.user.uid), { id: credential.user.uid, nickname: cleanNickname, character_class: null, role: "member", account_status: "active", created_at: now });
    await batch.commit();
    await signOut(getAuth());
    return { email: normalizedEmail, status: "active" };
  } catch (error) {
    // Avoid leaving an Auth-only account if the Firestore registration fails.
    try { await (await import("https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js")).deleteUser(credential.user); } catch (_) {}
    throw error;
  }
}

async function getActiveProfile(user) {
  const profile = await getProfile(user.uid);
  if (profile.account_status === "pending") {
    const now = new Date().toISOString();
    const db = window.botamFirebase?.db;
    if (!db) throw new Error("Firebase 데이터베이스가 아직 초기화되지 않았습니다.");
    const activeProfile = { ...profile, account_status: "active", updated_at: now };
    const batch = writeBatch(db);
    batch.update(doc(db, "profiles", user.uid), { account_status: "active", updated_at: now });
    batch.set(doc(db, "public_members", user.uid), {
      id: user.uid, nickname: activeProfile.nickname || "", character_class: activeProfile.character_class || null,
      role: activeProfile.role || "member", account_status: "active", created_at: activeProfile.created_at || null
    });
    try {
      await batch.commit();
      return activeProfile;
    } catch (error) {
      // Login and the auth-state listener can reach this migration together.
      const latest = await getProfile(user.uid);
      if (latest.account_status === "active") return latest;
      throw error;
    }
  }
  if (profile.account_status !== "active") throw new Error("이용이 중지된 계정입니다.");
  return profile;
}

export async function firebaseSignIn(email, password) {
  const normalizedEmail = String(email || "").trim();
  if (!normalizedEmail || !password) throw new Error("이메일과 비밀번호를 입력해 주세요.");
  const credential = await signInWithEmailAndPassword(getAuth(), normalizedEmail, password);
  try {
    const profile = await getActiveProfile(credential.user);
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
      const profile = await getActiveProfile(user);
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
