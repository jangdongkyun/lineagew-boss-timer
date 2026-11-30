// Firebase Firestore data layer for the staging migration.
// Existing Supabase-backed screens are intentionally not switched until all workflows
// (admin operations, rollback, recovery, notifications) have Firebase server handlers.
import {
  collection, doc, getDoc, getDocs, addDoc, query, where, onSnapshot
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";

function getDb() {
  const db = window.botamFirebase?.db;
  if (!db) throw new Error("Firebase가 아직 초기화되지 않았습니다.");
  return db;
}

function sortByDateDesc(rows, field) {
  return rows.sort((a, b) => new Date(b[field] || 0) - new Date(a[field] || 0));
}

export async function getProfile(uid) {
  const snap = await getDoc(doc(getDb(), "profiles", uid));
  if (!snap.exists()) throw new Error("회원 프로필을 찾을 수 없습니다.");
  return { id: snap.id, ...snap.data() };
}

export async function getBosses() {
  const snap = await getDocs(collection(getDb(), "bosses"));
  return snap.docs
    .map(d => ({ id: d.id, ...d.data() }))
    .filter(b => b.is_active == null || b.is_active === true)
    .sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""), "ko"));
}

export async function getCuts(serverId, limit = 150) {
  if (![1, 2, 3].includes(Number(serverId))) throw new Error("잘못된 서버 번호입니다.");
  const q = query(collection(getDb(), "cut_records"), where("server_id", "==", Number(serverId)));
  const snap = await getDocs(q);
  return sortByDateDesc(snap.docs.map(d => ({ id: d.id, ...d.data() })), "cut_at").slice(0, limit);
}

export async function addCut({ bossId, serverId, cutAt, user, nickname }) {
  if (![1, 2, 3].includes(Number(serverId))) throw new Error("잘못된 서버 번호입니다.");
  if (!user?.uid) throw new Error("로그인이 필요합니다.");
  const now = new Date().toISOString();
  const ref = await addDoc(collection(getDb(), "cut_records"), {
    boss_id: bossId,
    server_id: Number(serverId),
    cut_at: cutAt,
    created_by: user.uid,
    created_by_nickname: nickname || "혈맹원",
    updated_at: now,
    updated_by: user.uid,
    pending_delete_at: null
  });
  return { id: ref.id };
}

export function watchCuts(serverId, callback, onError = console.error) {
  if (![1, 2, 3].includes(Number(serverId))) throw new Error("잘못된 서버 번호입니다.");
  const q = query(collection(getDb(), "cut_records"), where("server_id", "==", Number(serverId)));
  return onSnapshot(q, snap => {
    const rows = sortByDateDesc(snap.docs.map(d => ({ id: d.id, ...d.data() })), "cut_at");
    callback(rows);
  }, onError);
}

export function watchProfile(uid, callback, onError = console.error) {
  return onSnapshot(doc(getDb(), "profiles", uid), snap => {
    callback(snap.exists() ? { id: snap.id, ...snap.data() } : null);
  }, onError);
}


export async function getServerHistory(serverId, limit = 300) {
  if (![1, 2, 3].includes(Number(serverId))) throw new Error("잘못된 서버 번호입니다.");
  const snap = await getDocs(query(
    collection(getDb(), "cut_record_history"),
    where("server_id", "==", Number(serverId))
  ));
  return sortByDateDesc(
    snap.docs.map(d => ({ id: d.id, ...d.data() })),
    "created_at"
  ).slice(0, limit);
}

export async function getFixedBossSchedule() {
  const snap = await getDocs(collection(getDb(), "fixed_boss_schedule"));
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}

export async function getWeeklyLootSchedule() {
  const snap = await getDocs(collection(getDb(), "weekly_loot_schedule"));
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}

export async function getAlertSettings(uid) {
  if (!uid) throw new Error("로그인이 필요합니다.");
  const snap = await getDoc(doc(getDb(), "user_alert_settings", uid));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
}

export async function getMemberActivity(limit = 200) {
  const snap = await getDocs(collection(getDb(), "member_activity_log"));
  return sortByDateDesc(
    snap.docs.map(d => ({ id: d.id, ...d.data() })),
    "created_at"
  ).slice(0, limit);
}
