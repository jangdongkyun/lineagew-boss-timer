// Firebase Firestore data layer for the staging migration.
// Firebase Firestore data layer for the Spark-compatible migration staging branch.
import {
  collection, doc, getDoc, getDocs, query, where, orderBy, limit, onSnapshot, setDoc, updateDoc, writeBatch, runTransaction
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

export async function getCuts(serverId, maxRows = 150) {
  if (![1, 2, 3].includes(Number(serverId))) throw new Error("잘못된 서버 번호입니다.");
  const safeLimit = Math.max(1, Math.min(500, Number(maxRows) || 150));
  const q = query(
    collection(getDb(), "cut_records"),
    where("server_id", "==", Number(serverId)),
    orderBy("updated_at", "desc"),
    limit(safeLimit)
  );
  const snap = await getDocs(q);
  return sortByDateDesc(
    snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(row => !row.pending_delete_at),
    "cut_at"
  ).slice(0, safeLimit);
}

function cutTimestamp(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error("컷 시각이 올바르지 않습니다.");
  return date.toISOString();
}

function cutHistoryRef(db) {
  return doc(collection(db, "cut_record_history"));
}

async function readBossCutDocs(tx, db, bossId, serverId) {
  // The Web SDK transaction API reads document references, not query snapshots.
  // Discover matching refs first, then re-read each document inside the transaction.
  const records = collection(db, "cut_records");
  const stringQuery = query(records, where("boss_id", "==", String(bossId)), where("server_id", "==", serverId));
  const numericId = Number(bossId);
  const numericQuery = Number.isFinite(numericId)
    ? query(records, where("boss_id", "==", numericId), where("server_id", "==", serverId))
    : null;
  const [stringSnap, numericSnap] = await Promise.all([
    getDocs(stringQuery),
    numericQuery ? getDocs(numericQuery) : Promise.resolve(null)
  ]);
  const refs = [...stringSnap.docs, ...(numericSnap ? numericSnap.docs : [])]
    .filter((item, index, all) => all.findIndex(other => other.id === item.id) === index)
    .map(item => item.ref);
  const snapshots = await Promise.all(refs.map(ref => tx.get(ref)));
  return snapshots.filter(snap => snap.exists())
    .map(snap => ({ ref: snap.ref, id: snap.id, data: snap.data() }));
}

function writeCutHistory(tx, db, payload) {
  const now = new Date().toISOString();
  tx.set(cutHistoryRef(db), { ...payload, changed_at: now, created_at: now });
}

async function requestFieldBossAlertSchedule(bossId, serverId) {
  const workerUrl = String(window.BOTAM_PUSH_WORKER_URL || "").replace(/\/$/, "");
  const user = window.botamFirebase?.auth?.currentUser;
  if (!workerUrl || !user) return { skipped: true, reason: "Worker URL or signed-in user unavailable" };
  try {
    const idToken = await user.getIdToken();
    const response = await fetch(workerUrl + "/schedule-cut", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "authorization": "Bearer " + idToken
      },
      body: JSON.stringify({ bossId: String(bossId), serverId: Number(serverId) })
    });
    const responseText = await response.text();
    let result = {};
    if (responseText) {
      try {
        result = JSON.parse(responseText);
      } catch {
        const preview = Array.from(responseText.slice(0, 80), ch =>
          ch.charCodeAt(0) < 32 ? "\\x" + ch.charCodeAt(0).toString(16).padStart(2, "0") : ch
        ).join("");
        throw new Error(
          "푸시 예약 서버가 JSON이 아닌 응답을 반환했습니다."
          + " (HTTP " + response.status + ", Content-Type: "
          + (response.headers.get("content-type") || "없음")
          + ", 응답 앞부분: " + preview + ")"
        );
      }
    }
    if (!response.ok) throw new Error(result.error || "푸시 예약 요청에 실패했습니다.");
    return result;
  } catch (error) {
    console.warn("[보탐봇] 컷 알림 예약 요청 실패:", error);
    return { ok: false, error: String(error?.message || error) };
  }
}

export async function addCut({ bossId, serverId, cutAt }) {
  const db = getDb(), uid = window.botamFirebase?.auth?.currentUser?.uid;
  const sid = Number(serverId), boss = String(bossId || ""), timestamp = cutTimestamp(cutAt);
  if (!uid) throw new Error("로그인이 필요합니다.");
  if (![1, 2, 3].includes(sid) || !boss) throw new Error("보스 또는 서버 번호가 올바르지 않습니다.");
  const profile = await getProfile(uid);
  if (profile.account_status !== "active") throw new Error("승인된 혈맹원만 컷을 등록할 수 있습니다.");
  const bossRef = doc(db, "bosses", boss), recordRef = doc(collection(db, "cut_records"));
  const bossSnap = await getDoc(bossRef);
  if (!bossSnap.exists() || bossSnap.data().is_active === false) throw new Error("활성 보스를 찾을 수 없습니다.");
  const now = new Date().toISOString(), pendingAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  await runTransaction(db, async tx => {
    const rows = await readBossCutDocs(tx, db, boss, sid);
    const active = rows.filter(row => !row.data.pending_delete_at)
      .sort((a,b) => new Date(b.data.updated_at || b.data.cut_at) - new Date(a.data.updated_at || a.data.cut_at));
    const record = { boss_id: boss, server_id: sid, cut_at: timestamp, created_by: uid,
      created_by_nickname: profile.nickname || "혈맹원", updated_at: now, updated_by: uid, pending_delete_at: null };
    tx.set(recordRef, record);
    writeCutHistory(tx, db, { server_id: sid, action: "INSERT", record_id: recordRef.id,
      new_data: { id: recordRef.id, ...record }, changed_by: uid });
    for (const row of rows) if (row.data.pending_delete_at) {
      const next = { ...row.data, pending_delete_at: null, updated_at: now, updated_by: uid };
      tx.update(row.ref, { pending_delete_at: null, updated_at: now, updated_by: uid });
      writeCutHistory(tx, db, { server_id: sid, action: "UPDATE", record_id: row.id,
        old_data: row.data, new_data: next, changed_by: uid });
    }
    for (const row of active.slice(2)) {
      const next = { ...row.data, pending_delete_at: pendingAt, updated_at: now, updated_by: uid };
      tx.update(row.ref, { pending_delete_at: pendingAt, updated_at: now, updated_by: uid });
      writeCutHistory(tx, db, { server_id: sid, action: "UPDATE", record_id: row.id,
        old_data: row.data, new_data: next, changed_by: uid });
    }
  });
  await requestFieldBossAlertSchedule(boss, sid);
  return { ok: true, id: recordRef.id };
}

export async function updateCutTime({ recordId, serverId, cutAt }) {
  const db = getDb(), uid = window.botamFirebase?.auth?.currentUser?.uid;
  const sid = Number(serverId), id = String(recordId || ""), timestamp = cutTimestamp(cutAt);
  if (!uid) throw new Error("로그인이 필요합니다.");
  if (!id || ![1, 2, 3].includes(sid)) throw new Error("수정할 기록과 서버 번호를 확인해 주세요.");
  const recordRef = doc(db, "cut_records", id), now = new Date().toISOString();
  let scheduleBossId = "";
  await runTransaction(db, async tx => {
    const snap = await tx.get(recordRef);
    if (!snap.exists()) throw new Error("수정할 컷 기록이 없습니다.");
    const old = snap.data();
    scheduleBossId = String(old.boss_id || "");
    if (Number(old.server_id) !== sid) throw new Error("선택한 서버의 기록이 아닙니다.");
    const rows = await readBossCutDocs(tx, db, old.boss_id, sid);
    const updates = { cut_at: timestamp, updated_at: now, updated_by: uid, pending_delete_at: null };
    tx.update(recordRef, updates);
    writeCutHistory(tx, db, { server_id: sid, action: "UPDATE", record_id: id,
      old_data: old, new_data: { ...old, ...updates }, changed_by: uid });
    for (const row of rows) if (row.id !== id && row.data.pending_delete_at) {
      const next = { ...row.data, pending_delete_at: null, updated_at: now, updated_by: uid };
      tx.update(row.ref, { pending_delete_at: null, updated_at: now, updated_by: uid });
      writeCutHistory(tx, db, { server_id: sid, action: "UPDATE", record_id: row.id,
        old_data: row.data, new_data: next, changed_by: uid });
    }
  });
  if (scheduleBossId) await requestFieldBossAlertSchedule(scheduleBossId, sid);
  return { ok: true };
}

export async function cancelOwnCut({ recordId, serverId }) {
  const db = getDb(), uid = window.botamFirebase?.auth?.currentUser?.uid;
  const sid = Number(serverId), id = String(recordId || "");
  if (!uid) throw new Error("로그인이 필요합니다.");
  if (!id || ![1, 2, 3].includes(sid)) throw new Error("취소할 기록과 서버 번호를 확인해 주세요.");
  const recordRef = doc(db, "cut_records", id);
  let scheduleBossId = "";
  await runTransaction(db, async tx => {
    const snap = await tx.get(recordRef);
    if (!snap.exists()) throw new Error("취소할 컷 기록이 없습니다.");
    const row = snap.data();
    scheduleBossId = String(row.boss_id || "");
    if (Number(row.server_id) !== sid) {
      throw new Error("선택한 서버의 컷 기록만 취소할 수 있습니다.");
    }
    const profileSnap = await tx.get(doc(db, "profiles", uid));
    if (!profileSnap.exists() || profileSnap.data().account_status !== "active"
        || Number(profileSnap.data().last_server_id) !== sid) {
      throw new Error("현재 선택한 서버의 승인된 혈맹원만 컷 기록을 취소할 수 있습니다.");
    }
    tx.delete(recordRef);
    writeCutHistory(tx, db, { server_id: sid, action: "DELETE", record_id: id,
      old_data: row, changed_by: uid });
  });
  if (scheduleBossId) await requestFieldBossAlertSchedule(scheduleBossId, sid);
  return { ok: true };
}

export async function rollbackCut({ bossId, serverId, selectedRecordId }) {
  const db = getDb(), uid = window.botamFirebase?.auth?.currentUser?.uid;
  const sid = Number(serverId), boss = String(bossId || ""), selected = String(selectedRecordId || "");
  if (!uid) throw new Error("로그인이 필요합니다.");
  if (!boss || !selected || ![1, 2, 3].includes(sid)) throw new Error("복구할 기록과 서버 번호를 확인해 주세요.");
  const now = new Date().toISOString(), pendingAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  await runTransaction(db, async tx => {
    const rows = (await readBossCutDocs(tx, db, boss, sid)).filter(row => !row.data.pending_delete_at)
      .sort((a,b) => new Date(b.data.updated_at || b.data.cut_at) - new Date(a.data.updated_at || a.data.cut_at));
    const index = rows.findIndex(row => row.id === selected);
    if (index < 0 || rows.length < 2) throw new Error("복구할 컷 기록을 찾을 수 없습니다.");
    rows.forEach((row, i) => {
      const pending = i < index ? pendingAt : null;
      const next = { ...row.data, pending_delete_at: pending, updated_at: now, updated_by: uid };
      tx.update(row.ref, { pending_delete_at: pending, updated_at: now, updated_by: uid });
      writeCutHistory(tx, db, { server_id: sid, action: "UPDATE", record_id: row.id,
        old_data: row.data, new_data: next, changed_by: uid });
    });
  });
  await requestFieldBossAlertSchedule(boss, sid);
  return { ok: true };
}

export function watchCuts(serverId, callback, onError = console.error) {
  if (![1, 2, 3].includes(Number(serverId))) throw new Error("잘못된 서버 번호입니다.");
  const q = query(
    collection(getDb(), "cut_records"),
    where("server_id", "==", Number(serverId)),
    orderBy("updated_at", "desc"),
    limit(150)
  );
  return onSnapshot(q, snap => {
    const rows = sortByDateDesc(
      snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(row => !row.pending_delete_at),
      "cut_at"
    );
    callback(rows);
  }, onError);
}

export function watchProfile(uid, callback, onError = console.error) {
  return onSnapshot(doc(getDb(), "profiles", uid), snap => {
    callback(snap.exists() ? { id: snap.id, ...snap.data() } : null);
  }, onError);
}


export async function getServerHistory(serverId, maxRows = 300) {
  if (![1, 2, 3].includes(Number(serverId))) throw new Error("잘못된 서버 번호입니다.");
  const safeLimit = Math.max(1, Math.min(2000, Number(maxRows) || 300));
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

export async function getMemberActivity(maxRows = 500) {
  const safeLimit = Math.max(1, Math.min(5000, Number(maxRows) || 500));
  const snap = await getDocs(query(collection(getDb(), "member_activity_log"), orderBy("cut_at", "desc"), limit(safeLimit)));
  return snap.docs.map(item => {
    const row = item.data();
    return { id: item.id, user_id: String(row.user_id || ""), nickname: String(row.nickname || "혈맹원").slice(0, 24), server_id: Number(row.server_id || 0), cut_at: row.cut_at || null };
  }).filter(row => [1, 2, 3].includes(row.server_id) && row.user_id && row.cut_at);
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
  const db = getDb(), ref = doc(db, "profiles", id);
  const snap = await getDoc(ref);
  if (!snap.exists()) throw new Error("회원을 찾을 수 없습니다.");
  const now = new Date().toISOString();
  const updatedProfile = { ...snap.data(), account_status: status, updated_at: now };
  const batch = writeBatch(db);
  batch.update(ref, { account_status: status, updated_at: now });
  batch.set(doc(db, "public_members", id), publicMemberData(id, updatedProfile));
  await batch.commit();
  return { success: true };
};

export const adminSetMemberAccessStatus = async (userId, status) => {
  const adminUid = await requireAdminClient();
  const id = String(userId || "").trim();
  if (!id || !["approved", "rejected"].includes(status)) {
    throw new Error("가입 승인 상태가 올바르지 않습니다.");
  }

  const db = getDb();
  const profileRef = doc(db, "profiles", id);
  const accessRef = doc(db, "member_access", id);
  const [profileSnap, accessSnap] = await Promise.all([
    getDoc(profileRef),
    getDoc(accessRef)
  ]);
  if (!profileSnap.exists() || !accessSnap.exists()) {
    throw new Error("회원 프로필 또는 가입 신청 기록을 찾을 수 없습니다.");
  }

  // 승인 처리는 재시도해도 같은 결과가 되도록 두 문서를 항상 함께 동기화합니다.
  // 이미 승인된 신청도 profile.account_status가 누락된 경우 active로 복구합니다.
  const now = new Date().toISOString();
  const accountStatus = status === "approved" ? "active" : "banned";
  const batch = writeBatch(db);
  const updatedProfile = { ...profileSnap.data(), account_status: accountStatus, updated_at: now };
  batch.update(profileRef, {
    account_status: accountStatus,
    updated_at: now
  });
  batch.update(accessRef, {
    status,
    reviewed_at: now,
    reviewed_by: adminUid
  });
  batch.set(doc(db, "public_members", id), publicMemberData(id, updatedProfile));
  await batch.commit();

  // 화면에 성공을 표시하기 전에 실제 저장된 두 상태를 다시 확인합니다.
  const [savedProfile, savedAccess] = await Promise.all([
    getDoc(profileRef),
    getDoc(accessRef)
  ]);
  if (!savedProfile.exists()
      || savedProfile.data().account_status !== accountStatus
      || !savedAccess.exists()
      || savedAccess.data().status !== status) {
    throw new Error("승인 정보 저장 상태가 일치하지 않습니다. 관리자 화면을 새로고침해 다시 확인해 주세요.");
  }
  return { success: true, status, account_status: accountStatus };
};


// Read helpers for the existing main and mini screens.
function publicMemberData(id, data) {
  return {
    id: String(id),
    nickname: String(data.nickname || ""),
    character_class: data.character_class || null,
    role: data.role || "member",
    account_status: data.account_status || "active",
    created_at: data.created_at || null
  };
}

export async function getPublicMembers() {
  const uid = window.botamFirebase?.auth?.currentUser?.uid;
  if (!uid) throw new Error("로그인이 필요합니다.");
  const profile = await getProfile(uid);
  if (profile.account_status !== "active") throw new Error("승인된 혈맹원 계정만 이용할 수 있습니다.");
  const snap = await getDocs(query(
    collection(getDb(), "public_members"),
    where("account_status", "==", "active")
  ));
  return snap.docs.map(d => publicMemberData(d.id, d.data()));
}

export async function getMembers() {
  const uid = window.botamFirebase?.auth?.currentUser?.uid;
  if (!uid) throw new Error("로그인이 필요합니다.");
  const ownProfile = await getProfile(uid);
  if (ownProfile.account_status !== "active") throw new Error("승인된 혈맹원 계정만 이용할 수 있습니다.");
  if (ownProfile.role !== "admin") return getPublicMembers();

  const snap = await getDocs(collection(getDb(), "profiles"));
  const rows = snap.docs.map(d => ({ id: d.id, ...d.data() }));
  const publicSnap = await getDocs(collection(getDb(), "public_members"));
  const existing = new Map(publicSnap.docs.map(d => [d.id, d.data()]));
  let batch = writeBatch(getDb());
  let pendingWrites = 0;
  for (const row of rows) {
    const next = publicMemberData(row.id, row);
    const old = existing.get(row.id);
    const changed = !old || ["id", "nickname", "character_class", "role", "account_status", "created_at"]
      .some(key => (old[key] ?? null) !== (next[key] ?? null));
    if (!changed) continue;
    batch.set(doc(getDb(), "public_members", row.id), next);
    pendingWrites++;
    if (pendingWrites >= 450) {
      await batch.commit();
      batch = writeBatch(getDb());
      pendingWrites = 0;
    }
  }
  if (pendingWrites) await batch.commit();
  return rows.map(row => ({
    id: row.id, nickname: row.nickname || "", character_class: row.character_class || "",
    role: row.role || "member", account_status: row.account_status || "active",
    created_at: row.created_at || null
  }));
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

// Account recovery requests are read-only for admins in the Spark client.
export async function getAccountRecoveryRequests() {
  await requireAdminClient();
  const snap = await getDocs(query(
    collection(getDb(), "account_recovery_requests"),
    where("status", "==", "pending")
  ));
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}
export async function saveMyProfile(uid, changes) {
  if (!uid || uid !== window.botamFirebase?.auth?.currentUser?.uid) throw new Error("본인 프로필만 수정할 수 있습니다.");
  const db = getDb();
  const current = await getProfile(uid);
  const allowed = {};
  if (Object.hasOwn(changes, "nickname")) allowed.nickname = String(changes.nickname).trim();
  if (Object.hasOwn(changes, "character_class")) allowed.character_class = changes.character_class || null;
  if (Object.hasOwn(changes, "last_server_id")) {
    const serverId=Number(changes.last_server_id);
    if (![1,2,3].includes(serverId)) throw new Error("잘못된 서버 번호입니다.");
    allowed.last_server_id=serverId;
  }
  if (Object.hasOwn(changes, "updated_at")) allowed.updated_at = changes.updated_at;
  const updatedProfile = { ...current, ...allowed };
  const batch = writeBatch(db);
  batch.update(doc(db, "profiles", uid), allowed);
  batch.set(doc(db, "public_members", uid), publicMemberData(uid, updatedProfile));
  await batch.commit();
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


