// Firebase Firestore data layer for the staging migration.
// Existing Supabase-backed screens are intentionally not switched until all workflows
// (admin operations, rollback, recovery, notifications) have Firebase server handlers.
import { httpsCallable } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-functions.js";
import {
  collection, doc, getDoc, getDocs, query, where, orderBy, limit, onSnapshot, setDoc, updateDoc
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";

function getDb() {
  const db = window.botamFirebase?.db;
  if (!db) throw new Error("Firebase가 아직 초기화되지 않았습니다.");
  return db;
}

function sortByDateDesc(rows, field) {
  return rows.sort((a, b) => new Date(b[field] || 0) - new Date(a[field] || 0));
}

export async function getMainScreenData(uid, serverId) {
  if (!uid) throw new Error("로그인이 필요합니다.");
  if (![1, 2, 3].includes(Number(serverId))) throw new Error("잘못된 서버 번호입니다.");
  const [profile, bosses, cuts, presence, members] = await Promise.all([
    getProfile(uid),
    getBosses(),
    getCuts(serverId, 150),
    getPresence(),
    getMembers()
  ]);
  if (profile.account_status !== "active") {
    throw new Error("승인된 혈맹원 계정만 이용할 수 있습니다.");
  }
  return { profile, bosses, cuts, presence, members, serverId: Number(serverId) };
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

export async function addCut({ bossId, serverId, cutAt }) {
  if (![1, 2, 3].includes(Number(serverId))) throw new Error("잘못된 서버 번호입니다.");
  const auth = window.botamFirebase?.auth;
  if (!auth?.currentUser) throw new Error("로그인이 필요합니다.");
  const fn = httpsCallable((await import("https://www.gstatic.com/firebasejs/11.10.0/firebase-functions.js")).getFunctions(window.botamFirebase.app, "asia-northeast3"), "registerCut");
  const result = await fn({ bossId, serverId: Number(serverId), cutAt });
  return result.data;
}


export async function updateCutTime({ recordId, serverId, cutAt }) {
  if (!recordId || ![1, 2, 3].includes(Number(serverId))) throw new Error("수정할 기록과 서버 번호를 확인해 주세요.");
  const { getFunctions, httpsCallable } = await import("https://www.gstatic.com/firebasejs/11.10.0/firebase-functions.js");
  const fn = httpsCallable(getFunctions(window.botamFirebase.app, "asia-northeast3"), "updateCutTime");
  const result = await fn({ recordId: String(recordId), serverId: Number(serverId), cutAt });
  return result.data;
}

export async function cancelOwnCut({ recordId, serverId }) {
  const { getFunctions, httpsCallable } = await import("https://www.gstatic.com/firebasejs/11.10.0/firebase-functions.js");
  const fn = httpsCallable(getFunctions(window.botamFirebase.app, "asia-northeast3"), "cancelOwnCut");
  const result = await fn({ recordId, serverId: Number(serverId) });
  return result.data;
}

export async function rollbackCut({ bossId, serverId, selectedRecordId }) {
  const auth = window.botamFirebase?.auth;
  if (!auth?.currentUser) throw new Error("로그인이 필요합니다.");
  const { getFunctions, httpsCallable } = await import("https://www.gstatic.com/firebasejs/11.10.0/firebase-functions.js");
  const fn = httpsCallable(getFunctions(window.botamFirebase.app, "asia-northeast3"), "rollbackCut");
  const result = await fn({ bossId, serverId: Number(serverId), selectedRecordId });
  return result.data;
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
  const safeLimit = Math.max(1, Math.min(2000, Number(limit) || 300));
  const snap = await getDocs(query(
    collection(getDb(), "cut_record_history"),
    where("server_id", "==", Number(serverId)),
    orderBy("created_at", "desc"),
    limit(safeLimit)
  ));
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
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
  return callAdminFunction("getPublicMemberActivity", { limit: Number(limit) || 200 });
}


async function callAdminFunction(name, payload) {
  const auth = window.botamFirebase?.auth;
  if (!auth?.currentUser) throw new Error("로그인이 필요합니다.");
  const { getFunctions, httpsCallable } = await import("https://www.gstatic.com/firebasejs/11.10.0/firebase-functions.js");
  const fn = httpsCallable(getFunctions(window.botamFirebase.app, "asia-northeast3"), name);
  const result = await fn(payload);
  return result.data;
}
export const adminSetBossRespawnMultiplier = multiplier =>
  callAdminFunction("adminSetBossRespawnMultiplier", { multiplier });
export const adminSetSelectedBossMultipliers = updates =>
  callAdminFunction("adminSetSelectedBossMultipliers", { updates });
export const adminSaveBossBaseTimes = updates =>
  callAdminFunction("adminSaveBossBaseTimes", { updates });
export const adminResetAllBossTimes = () =>
  callAdminFunction("adminResetAllBossTimes", {});
export const adminSetMemberStatus = (userId, status) =>
  callAdminFunction("adminSetMemberStatus", { userId, status });
export const adminSaveWeeklyLootSchedule = rows =>
  callAdminFunction("adminSaveWeeklyLootSchedule", { rows });
export const adminSaveFixedBossSchedule = rows =>
  callAdminFunction("adminSaveFixedBossSchedule", { rows });

export const adminSetMemberAccessStatus = (userId, status) =>
  callAdminFunction("adminSetMemberAccessStatus", { userId, status });


// Read helpers for the existing main and mini screens.
export async function getMembers() {
  return callAdminFunction("getPublicMembers", {});
}
export async function getPresence() {
  const snap = await getDocs(collection(getDb(), "presence"));
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}
export async function getParticipationSummary() {
  const snap = await getDocs(collection(getDb(), "monthly_participation_summary"));
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}
export async function getMemberAccessRequests() {
  const snap = await getDocs(query(collection(getDb(), "member_access"), where("status", "==", "pending")));
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}
export async function getAccountRecoveryRequests() {
  const snap = await getDocs(query(collection(getDb(), "account_recovery_requests")));
  return snap.docs
    .map(d => ({ id: d.id, ...d.data() }))
    .sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
}

export function watchMemberAccessRequests(callback, onError = console.error) {
  const q = query(collection(getDb(), "member_access"), where("status", "==", "pending"));
  return onSnapshot(q, snap => callback(snap.docs.map(d => ({ id: d.id, ...d.data() }))), onError);
}

export function watchAccountRecoveryRequests(callback, onError = console.error) {
  return onSnapshot(collection(getDb(), "account_recovery_requests"), snap => {
    const rows = snap.docs.map(d => ({ id: d.id, ...d.data() }))
      .sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
    callback(rows);
  }, onError);
}
export async function saveMyProfile(uid, changes) {
  if (!uid || uid !== window.botamFirebase?.auth?.currentUser?.uid) throw new Error("본인 프로필만 수정할 수 있습니다.");
  const allowed = {};
  if (Object.hasOwn(changes, "nickname")) allowed.nickname = String(changes.nickname).trim();
  if (Object.hasOwn(changes, "character_class")) allowed.character_class = changes.character_class || null;
  if (Object.hasOwn(changes, "last_server_id")) {
    const serverId=Number(changes.last_server_id);
    if (![1,2,3].includes(serverId)) throw new Error("잘못된 서버 번호입니다.");
    allowed.last_server_id=serverId;
  }
  if (Object.hasOwn(changes, "updated_at")) allowed.updated_at = changes.updated_at;
  await updateDoc(doc(getDb(), "profiles", uid), allowed);
}
export async function saveMyAlertSettings(uid, settings) {
  if (!uid || uid !== window.botamFirebase?.auth?.currentUser?.uid) throw new Error("본인 알림 설정만 수정할 수 있습니다.");
  const allowedKeys = [
    "voice_enabled", "voice_alert_5m", "voice_alert_3m", "voice_alert_1m",
    "voice_alert_30s", "voice_alert_10s", "voice_alert_spawn",
    "push_enabled", "push_alert_5m", "push_alert_3m", "push_alert_1m",
    "push_alert_30s", "push_alert_10s", "push_alert_spawn",
    "boss_settings", "push_boss_settings",
    "voice_quiet_hours_enabled", "voice_quiet_hours_start", "voice_quiet_hours_end",
    "push_quiet_hours_enabled", "push_quiet_hours_start", "push_quiet_hours_end",
    "timezone", "voice_name"
  ];
  const safeSettings = Object.fromEntries(
    Object.entries(settings || {}).filter(([key]) => allowedKeys.includes(key))
  );
  await setDoc(doc(getDb(), "user_alert_settings", uid), {
    ...safeSettings,
    user_id: uid,
    updated_at: new Date().toISOString()
  });
}
export function watchMembers(callback, onError = console.error) {
  let stopped = false;
  let timer = null;
  const refresh = async () => {
    try {
      const rows = await getMembers();
      if (!stopped) callback(rows);
    } catch (error) {
      if (!stopped) onError(error);
    }
  };
  refresh();
  timer = setInterval(refresh, 30000);
  return () => {
    stopped = true;
    if (timer) clearInterval(timer);
  };
}
export function watchPresence(callback, onError = console.error) {
  return onSnapshot(collection(getDb(), "presence"), snap => callback(snap.docs.map(d => ({ id: d.id, ...d.data() }))), onError);
}


export function watchBosses(callback, onError = console.error) {
  return onSnapshot(collection(getDb(), "bosses"), snap => {
    const rows = snap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .filter(b => b.is_active == null || b.is_active === true)
      .sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""), "ko"));
    callback(rows);
  }, onError);
}

export function watchFixedBossSchedule(callback, onError = console.error) {
  return onSnapshot(collection(getDb(), "fixed_boss_schedule"), snap => {
    callback(snap.docs.map(d => ({ id: d.id, ...d.data() })));
  }, onError);
}

export function watchWeeklyLootSchedule(callback, onError = console.error) {
  return onSnapshot(collection(getDb(), "weekly_loot_schedule"), snap => {
    callback(snap.docs.map(d => ({ id: d.id, ...d.data() })));
  }, onError);
}

export function watchAlertSettings(uid, callback, onError = console.error) {
  if (!uid) throw new Error("로그인이 필요합니다.");
  return onSnapshot(doc(getDb(), "user_alert_settings", uid), snap => {
    callback(snap.exists() ? { id: snap.id, ...snap.data() } : null);
  }, onError);
}

export function watchServerHistory(serverId, callback, onError = console.error) {
  if (![1, 2, 3].includes(Number(serverId))) throw new Error("잘못된 서버 번호입니다.");
  // Keep the live history subscription bounded just like getServerHistory.
  const q = query(
    collection(getDb(), "cut_record_history"),
    where("server_id", "==", Number(serverId)),
    orderBy("created_at", "desc"),
    limit(500)
  );
  return onSnapshot(q, snap => {
    callback(snap.docs.map(d => ({ id: d.id, ...d.data() })));
  }, onError);
}


export async function saveMyPresence(uid, presence) {
  if (!uid || uid !== window.botamFirebase?.auth?.currentUser?.uid) {
    throw new Error("본인 접속 정보만 수정할 수 있습니다.");
  }
  const allowed = {
    user_id: uid,
    nickname: String(presence?.nickname || "").slice(0, 24),
    server_id: Number(presence?.server_id || 1),
    last_seen: new Date().toISOString()
  };
  if (![1, 2, 3].includes(allowed.server_id)) throw new Error("잘못된 서버 번호입니다.");
  await setDoc(doc(getDb(), "presence", uid), allowed, { merge: true });
}

export function watchParticipationSummary(callback, onError = console.error) {
  return onSnapshot(collection(getDb(), "monthly_participation_summary"), snap => {
    callback(snap.docs.map(d => ({ id: d.id, ...d.data() })));
  }, onError);
}

export function watchMemberActivity(callback, onError = console.error) {
  return onSnapshot(collection(getDb(), "member_activity_log"), snap => {
    callback(sortByDateDesc(
      snap.docs.map(d => ({ id: d.id, ...d.data() })),
      "created_at"
    ));
  }, onError);
}

export const adminSaveBoss = payload =>
  callAdminFunction("adminSaveBoss", payload);
export const adminSetBossActive = (bossId, isActive) =>
  callAdminFunction("adminSetBossActive", { bossId, isActive });


export const registerGameChatDevice = payload => callAdminFunction("registerGameChatDevice", payload);
export const saveGameChatNicknameMapping = payload => callAdminFunction("saveGameChatNicknameMapping", payload);
export const getGameChatBridgeData = serverId => callAdminFunction("getGameChatBridgeData", { server_id: Number(serverId) });

