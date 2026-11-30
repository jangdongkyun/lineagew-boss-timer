// Firebase Firestore data layer for the staging migration.
// Existing Supabase-backed screens are intentionally not switched until all workflows
// (admin operations, rollback, recovery, notifications) have Firebase server handlers.
import { httpsCallable } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-functions.js";
import {
  collection, doc, getDoc, getDocs, query, where, orderBy, limit, onSnapshot, setDoc, updateDoc, writeBatch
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
async function requireAdminClient() {
  const uid = window.botamFirebase?.auth?.currentUser?.uid;
  if (!uid) throw new Error("로그인이 필요합니다.");
  const profile = await getProfile(uid);
  if (profile.account_status !== "active" || profile.role !== "admin") {
    throw new Error("관리자만 실행할 수 있습니다.");
  }
  return uid;
}

function validBossMultiplier(value) {
  const multiplier = Number(value);
  if (![0.5, 1, 2].includes(multiplier)) throw new Error("배율은 0.5, 1, 2 중에서 선택해 주세요.");
  return multiplier;
}

// Boss and schedule administration uses Firestore directly. Security rules independently
// enforce the admin role, so changing browser code cannot grant administrator access.
export const adminSetBossRespawnMultiplier = async value => {
  await requireAdminClient();
  const multiplier = validBossMultiplier(value);
  const snap = await getDocs(collection(getDb(), "bosses"));
  const batch = writeBatch(getDb());
  const now = new Date().toISOString();
  let count = 0;
  for (const item of snap.docs) {
    const data = item.data();
    const base = Number(data.base_respawn_hours || data.respawn_hours);
    if (!Number.isFinite(base) || base <= 0) continue;
    batch.update(item.ref, {
      respawn_multiplier: multiplier,
      respawn_hours: Number((base * multiplier).toFixed(2)),
      updated_at: now
    });
    count++;
  }
  await batch.commit();
  return count;
};

export const adminSetSelectedBossMultipliers = async updates => {
  await requireAdminClient();
  if (!Array.isArray(updates) || updates.length > 100) throw new Error("보스 배율 저장 목록이 올바르지 않습니다.");
  const db = getDb(), batch = writeBatch(db), now = new Date().toISOString();
  const rows = await Promise.all(updates.map(async item => {
    const id = String(item?.id || "");
    const multiplier = validBossMultiplier(item?.multiplier);
    if (!id) throw new Error("보스 ID가 없습니다.");
    const ref = doc(db, "bosses", id), snap = await getDoc(ref);
    if (!snap.exists()) throw new Error("보스를 찾을 수 없습니다: " + id);
    const data = snap.data(), base = Number(data.base_respawn_hours || data.respawn_hours);
    if (!Number.isFinite(base) || base <= 0) throw new Error("보스 기준 재출현 시간이 올바르지 않습니다: " + id);
    return { ref, multiplier, base };
  }));
  rows.forEach(row => batch.update(row.ref, {
    respawn_multiplier: row.multiplier,
    respawn_hours: Number((row.base * row.multiplier).toFixed(2)),
    updated_at: now
  }));
  await batch.commit();
  return rows.length;
};

export const adminSaveBossBaseTimes = async updates => {
  await requireAdminClient();
  if (!Array.isArray(updates) || updates.length > 100) throw new Error("저장 목록이 올바르지 않습니다.");
  const db = getDb(), batch = writeBatch(db), now = new Date().toISOString();
  const rows = await Promise.all(updates.map(async item => {
    const id = String(item?.id || ""), base = Number(item?.base_respawn_hours);
    if (!id || !Number.isFinite(base) || base <= 0) throw new Error("기준 시간 입력이 올바르지 않습니다.");
    const ref = doc(db, "bosses", id), snap = await getDoc(ref);
    if (!snap.exists()) throw new Error("보스를 찾을 수 없습니다.");
    return { ref, base, multiplier: Number(snap.data().respawn_multiplier || 1) };
  }));
  rows.forEach(row => batch.update(row.ref, {
    base_respawn_hours: row.base,
    respawn_hours: Number((row.base * row.multiplier).toFixed(2)),
    updated_at: now
  }));
  await batch.commit();
  return rows.length;
};

export const adminResetAllBossTimes = async () => {
  await requireAdminClient();
  const snap = await getDocs(collection(getDb(), "bosses"));
  const batch = writeBatch(getDb()), now = new Date().toISOString();
  snap.docs.forEach(item => batch.update(item.ref, { timer_reset_at: now, updated_at: now }));
  await batch.commit();
  return snap.size;
};

export const adminSaveWeeklyLootSchedule = async rows => {
  const uid = await requireAdminClient();
  if (!Array.isArray(rows) || rows.length > 200) throw new Error("시간표 항목이 올바르지 않습니다.");
  const cleanRows = rows.map(row => {
    const day = Number(row?.day_of_week), time = String(row?.spawn_time || "");
    const name = String(row?.boss_name || "").trim();
    if (!Number.isInteger(day) || day < 0 || day > 6 || !name ||
        !/^(([01]\d|2[0-3]):[0-5]\d|24:00)$/.test(time)) {
      throw new Error("요일, 보스 이름 또는 출현 시각이 올바르지 않습니다.");
    }
    return { day_of_week: day, boss_name: name.slice(0, 80), spawn_time: time,
      sort_order: Number(row?.sort_order || 0), updated_at: new Date().toISOString() };
  });
  const db = getDb(), col = collection(db, "weekly_loot_schedule");
  const old = await getDocs(col), batch = writeBatch(db);
  old.docs.forEach(item => batch.delete(item.ref));
  cleanRows.forEach(row => batch.set(doc(col), { ...row, updated_by: uid }));
  await batch.commit();
  return { count: cleanRows.length };
};

export const adminSaveFixedBossSchedule = async rows => {
  const uid = await requireAdminClient();
  if (!Array.isArray(rows) || rows.length > 200) throw new Error("고정보스 시간표 항목이 올바르지 않습니다.");
  const cleanRows = rows.map(row => {
    const time = String(row?.time || "").trim();
    if (!/^(([01]\d|2[0-3]):[0-5]\d|24:00)$/.test(time)) throw new Error("고정보스 출현 시각이 올바르지 않습니다.");
    return {
      time,
      days: Array.from({ length: 7 }, (_, i) => String(row?.days?.[i] || "").slice(0, 2000)),
      defaultLocation: String(row?.defaultLocation || "").slice(0, 500),
      locations: Array.from({ length: 7 }, (_, i) => String(row?.locations?.[i] || "").slice(0, 500)),
      merges: Array.isArray(row?.merges) ? row.merges.slice(0, 7).map(m => ({
        start: Math.max(0, Math.min(6, Number(m.start) || 0)),
        end: Math.max(0, Math.min(6, Number(m.end) || 0))
      })) : []
    };
  });
  await setDoc(doc(getDb(), "fixed_boss_schedule", "1"), {
    id: 1, schedule: cleanRows, updated_at: new Date().toISOString(), updated_by: uid
  });
  return { success: true, count: cleanRows.length };
};

// Member administration runs directly against Firestore; rules enforce admin privileges.
export const adminSetMemberStatus = async (userId, status) => {
  await requireAdminClient();
  const id = String(userId || "");
  if (!id || !["active", "banned", "withdrawn"].includes(status)) {
    throw new Error("회원 상태 값이 올바르지 않습니다.");
  }
  const ref = doc(getDb(), "profiles", id);
  const snap = await getDoc(ref);
  if (!snap.exists()) throw new Error("회원을 찾을 수 없습니다.");
  await updateDoc(ref, { account_status: status, updated_at: new Date().toISOString() });
  return { success: true };
};

export const adminSetMemberAccessStatus = async (userId, status) => {
  await requireAdminClient();
  const id = String(userId || "");
  if (!id || !["approved", "rejected"].includes(status)) {
    throw new Error("가입 승인 상태가 올바르지 않습니다.");
  }
  const db = getDb(), profileRef = doc(db, "profiles", id), accessRef = doc(db, "member_access", id);
  const [profileSnap, accessSnap] = await Promise.all([getDoc(profileRef), getDoc(accessRef)]);
  if (!profileSnap.exists() || !accessSnap.exists() || accessSnap.data().status !== "pending") {
    throw new Error("승인 대기 중인 가입 신청을 찾을 수 없습니다.");
  }
  const batch = writeBatch(db), now = new Date().toISOString();
  batch.update(profileRef, { account_status: status === "approved" ? "active" : "banned", updated_at: now });
  batch.update(accessRef, { status, reviewed_at: now, reviewed_by: window.botamFirebase.auth.currentUser.uid });
  await batch.commit();
  return { success: true, status };
};


// Read helpers for the existing main and mini screens.
export async function getMembers() {
  await requireAdminClient();
  const snap = await getDocs(collection(getDb(), "profiles"));
  return snap.docs.map(d => {
    const data = d.data();
    return { id: d.id, nickname: data.nickname || "", role: data.role || "member",
      account_status: data.account_status || "active", created_at: data.created_at || null };
  });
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

export const adminSaveBoss = async payload => {
  await requireAdminClient();
  const name = String(payload?.name || "").trim();
  const base = Number(payload?.base_respawn_hours);
  const multiplier = validBossMultiplier(payload?.respawn_multiplier || 1);
  if (!name || name.length > 80 || !Number.isFinite(base) || base <= 0 || base > 10000) {
    throw new Error("보스 이름 또는 재출현 시간이 올바르지 않습니다.");
  }
  const data = {
    name,
    aliases: Array.isArray(payload?.aliases) ? payload.aliases.map(x => String(x).trim()).filter(Boolean).slice(0, 30) : [],
    base_respawn_hours: base,
    respawn_hours: Number((base * multiplier).toFixed(2)),
    respawn_multiplier: multiplier,
    initial_spawn_at: payload?.initial_spawn_at || null,
    is_active: true,
    updated_at: new Date().toISOString()
  };
  const db = getDb(), bossId = String(payload?.bossId || "");
  if (bossId) {
    const ref = doc(db, "bosses", bossId);
    if (!(await getDoc(ref)).exists()) throw new Error("수정할 보스를 찾을 수 없습니다.");
    await updateDoc(ref, data);
    return { id: bossId };
  }
  const ref = doc(collection(db, "bosses"));
  await setDoc(ref, { ...data, created_at: new Date().toISOString() });
  return { id: ref.id };
};

export const adminSetBossActive = async (bossId, isActive) => {
  await requireAdminClient();
  if (!bossId) throw new Error("보스 ID가 없습니다.");
  const ref = doc(getDb(), "bosses", String(bossId));
  if (!(await getDoc(ref)).exists()) throw new Error("보스를 찾을 수 없습니다.");
  await updateDoc(ref, { is_active: isActive === true, updated_at: new Date().toISOString() });
  return { success: true };
};


export const registerGameChatDevice = payload => callAdminFunction("registerGameChatDevice", payload);
export const saveGameChatNicknameMapping = payload => callAdminFunction("saveGameChatNicknameMapping", payload);
export const getGameChatBridgeData = serverId => callAdminFunction("getGameChatBridgeData", { server_id: Number(serverId) });

