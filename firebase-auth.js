// Firebase Authentication adapter for the staged migration.
// Firebase-only email/password authentication for the standalone migration app.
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

async function ensureActiveMember(user, profile) {
  if (profile.account_status !== "pending") return profile;
  const db = window.botamFirebase?.db;
  if (!db) throw new Error("Firebase 데이터베이스가 아직 초기화되지 않았습니다.");
  const now = new Date().toISOString();
  const batch = writeBatch(db);
  batch.update(doc(db, "profiles", user.uid), {
    account_status: "active",
    updated_at: now
  });
  batch.set(doc(db, "public_members", user.uid), {
    nickname: profile.nickname || "",
    character_class: profile.character_class || "",
    role: profile.role || "member",
    account_status: "active",
    created_at: profile.created_at || now
  });
  batch.delete(doc(db, "member_access", user.uid));
  try {
    await batch.commit();
    return { ...profile, account_status: "active", updated_at: now };
  } catch (error) {
    // A parallel auth-state callback may have completed the same activation.
    const latest = await getProfile(user.uid).catch(() => null);
    if (latest?.account_status === "active") return latest;
    throw error;
  }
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
    batch.set(doc(db, "public_members", credential.user.uid), {
      nickname: cleanNickname,
      character_class: "",
      role: "member",
      account_status: "active",
      created_at: now
    });
    await batch.commit();
    await signOut(getAuth());
    return { email: normalizedEmail, status: "active" };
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
    let profile = await getProfile(credential.user.uid);
    if (profile.role !== "admin") {
      await signOut(getAuth());
      throw new Error("관리자 계정만 로그인할 수 있습니다.");
    }
    profile = await ensureActiveMember(credential.user, profile);
    if (profile.account_status !== "active") {
      await signOut(getAuth());
      throw new Error("이용할 수 없는 계정입니다.");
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
      let profile = await getProfile(user.uid);
      if (profile.role !== "admin") {
        await signOut(getAuth());
        callback({ user: null, profile: null });
        return;
      }
      profile = await ensureActiveMember(user, profile);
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
