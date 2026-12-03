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

function sortCutsByRegistration(rows) {
  return rows.sort((a, b) =>
    new Date(b.updated_at || b.cut_at || 0) - new Date(a.updated_at || a.cut_at || 0)
  );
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
    where("server_id", "==", Number(serverId))
  );
  const snap = await getDocs(q);
  return sortCutsByRegistration(
    snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(row => !row.pending_delete_at)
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

export async function addCut({ bossId, serverId, cutAt }) {
  const db = getDb(), uid = window.botamFirebase?.auth?.currentUser?.uid;
  const sid = Number(serverId), boss = String(bossId || ""), timestamp = cutTimestamp(cutAt);
  if (!uid) throw new Error("로그인이 필요합니다.");
  if (![1, 2, 3].includes(sid) || !boss) throw new Error("보스 또는 서버 번호가 올바르지 않습니다.");
  const profile = await getProfile(uid);
  if (profile.account_status !== "active") throw new Error("승인된 혈맹원만 컷을 등록할 수 있습니다.");
  const profileServerId = Number(profile.last_server_id);
  if (profileServerId !== sid) {
    throw new Error("서버 정보 불일치로 컷 등록을 중단했습니다. 선택 서버: " + sid + "번 / 회원 서버: " + (profileServerId || "미확인") + "번. 화면에서 서버를 다시 선택해 주세요.");
  }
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
  return { ok: true };
}

export function watchCuts(serverId, callback, onError = console.error) {
  if (![1, 2, 3].includes(Number(serverId))) throw new Error("잘못된 서버 번호입니다.");
  const q = query(
    collection(getDb(), "cut_records"),
    where("server_id", "==", Number(serverId))
  );
  return onSnapshot(q, snap => {
    const rows = sortCutsByRegistration(
      snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(row => !row.pending_delete_at)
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
  if (!Number.isFinite(multiplier) || multiplier < 0.1 || multiplier > 100) {
    throw new Error("배율은 0.1부터 100 사이로 입력해 주세요.");
  }
  return multiplier;
}

function getBossBaseRespawnHours(data) {
  const storedBase = Number(data?.base_respawn_hours);
  if (Number.isFinite(storedBase) && storedBase > 0) return storedBase;
  const current = Number(data?.respawn_hours);
  const multiplier = Number(data?.respawn_multiplier || 1);
  if (!Number.isFinite(current) || current <= 0 || !Number.isFinite(multiplier) || multiplier <= 0) return NaN;
  return current / multiplier;
}

async function commitBossUpdates(db, updates) {
  const chunkSize = 450;
  for (let offset = 0; offset < updates.length; offset += chunkSize) {
    const batch = writeBatch(db);
    updates.slice(offset, offset + chunkSize).forEach(item => batch.update(item.ref, item.data));
    await batch.commit();
  }
}

// Boss and schedule administration uses Firestore directly. Security rules independently
// enforce the admin role, so changing browser code cannot grant administrator access.
export const adminSetBossRespawnMultiplier = async value => {
  await requireAdminClient();
  const multiplier = validBossMultiplier(value);
  const db = getDb(), snap = await getDocs(collection(db, "bosses"));
  const now = new Date().toISOString(), updates = [];
  for (const item of snap.docs) {
    const base = getBossBaseRespawnHours(item.data());
    if (!Number.isFinite(base) || base <= 0) continue;
    updates.push({ ref: item.ref, data: {
      base_respawn_hours: base,
      respawn_multiplier: multiplier,
      respawn_hours: Number((base * multiplier).toFixed(2)),
      updated_at: now
    }});
  }
  await commitBossUpdates(db, updates);
  return updates.length;
};

export const adminSetSelectedBossMultipliers = async updates => {
  await requireAdminClient();
  if (!Array.isArray(updates) || updates.length > 5000) throw new Error("보스 배율 저장 목록이 올바르지 않습니다.");
  const db = getDb(), now = new Date().toISOString();
  const rows = await Promise.all(updates.map(async item => {
    const id = String(item?.id || "");
    const multiplier = validBossMultiplier(item?.multiplier);
    if (!id) throw new Error("보스 ID가 없습니다.");
    const ref = doc(db, "bosses", id), snap = await getDoc(ref);
    if (!snap.exists()) throw new Error("보스를 찾을 수 없습니다: " + id);
    const base = getBossBaseRespawnHours(snap.data());
    if (!Number.isFinite(base) || base <= 0) throw new Error("보스 기준 재출현 시간이 올바르지 않습니다: " + id);
    return { ref, data: {
      base_respawn_hours: base,
      respawn_multiplier: multiplier,
      respawn_hours: Number((base * multiplier).toFixed(2)),
      updated_at: now
    }};
  }));
  await commitBossUpdates(db, rows);
  return rows.length;
};

export const adminSaveBossBaseTimes = async updates => {
  await requireAdminClient();
  if (!Array.isArray(updates) || updates.length > 5000) throw new Error("저장 목록이 올바르지 않습니다.");
  const db = getDb(), now = new Date().toISOString();
  const rows = await Promise.all(updates.map(async item => {
    const id = String(item?.id || ""), base = Number(item?.base_respawn_hours);
    if (!id || !Number.isFinite(base) || base <= 0 || base > 10000) throw new Error("기준 시간 입력이 올바르지 않습니다.");
    const ref = doc(db, "bosses", id), snap = await getDoc(ref);
    if (!snap.exists()) throw new Error("보스를 찾을 수 없습니다: " + id);
    return { ref, data: {
      base_respawn_hours: base,
      respawn_hours: Number((base * Number(snap.data().respawn_multiplier || 1)).toFixed(2)),
      updated_at: now
    }};
  }));
  await commitBossUpdates(db, rows);
  return rows.length;
};

export const adminResetAllBossTimes = async () => {
  await requireAdminClient();
  const db = getDb(), snap = await getDocs(collection(db, "bosses"));
  const now = new Date().toISOString();
  const updates = snap.docs.map(item => ({ ref: item.ref, data: {
    timer_reset_at: now,
    initial_spawn_at: null,
    updated_at: now
  }}));
  await commitBossUpdates(db, updates);
  return updates.length;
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

// Permanently purge Firestore data associated with a withdrawn member.
// Firebase Authentication users cannot be deleted by another client on the Spark plan;
// the Auth user must be removed separately in Firebase Console.
async function deleteMatchingDocs(db, collectionName, field, value) {
  if (value == null || value === "") return 0;
  let total = 0;
  while (true) {
    const snap = await getDocs(query(collection(db, collectionName), where(field, "==", value), limit(400)));
    if (snap.empty) break;
    const batch = writeBatch(db);
    snap.docs.forEach(item => batch.delete(item.ref));
    await batch.commit();
    total += snap.size;
    if (snap.size < 400) break;
  }
  return total;
}

async function deleteMemberDocument(db, collectionName, id) {
  const ref = doc(db, collectionName, id);
  const snap = await getDoc(ref);
  if (snap.exists()) {
    const batch = writeBatch(db);
    batch.delete(ref);
    await batch.commit();
    return 1;
  }
  return 0;
}

async function purgeMemberFirestoreData(userId, email) {
  const db = getDb();
  let deleted = 0;
  // Delete every cut row created or last edited by this member.
  deleted += await deleteMatchingDocs(db, "cut_records", "created_by", userId);
  deleted += await deleteMatchingDocs(db, "cut_records", "updated_by", userId);
  // Delete history rows where this member performed the action or appears in snapshots.
  for (const field of [
    "changed_by", "old_data.created_by", "new_data.created_by",
    "old_data.updated_by", "new_data.updated_by"
  ]) {
    deleted += await deleteMatchingDocs(db, "cut_record_history", field, userId);
  }
  deleted += await deleteMatchingDocs(db, "member_activity_log", "user_id", userId);
  deleted += await deleteMatchingDocs(db, "monthly_participation_summary", "user_id", userId);
  deleted += await deleteMatchingDocs(db, "account_recovery_requests", "user_id", userId);
  if (email) deleted += await deleteMatchingDocs(db, "account_recovery_requests", "email", email);
  deleted += await deleteMemberDocument(db, "presence", userId);
  deleted += await deleteMemberDocument(db, "user_alert_settings", userId);
  deleted += await deleteMemberDocument(db, "member_access", userId);
  deleted += await deleteMemberDocument(db, "public_members", userId);
  // Remove the profile last so admin authorization remains valid throughout cleanup.
  deleted += await deleteMemberDocument(db, "profiles", userId);
  return { success: true, deleted_documents: deleted, auth_deletion_required: true };
}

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
  if (status === "withdrawn") {
    if (id === window.botamFirebase?.auth?.currentUser?.uid) {
      throw new Error("현재 로그인한 관리자 계정은 여기서 탈퇴 처리할 수 없습니다.");
    }
    return await purgeMemberFirestoreData(id, snap.data().email || "");
  }
  const now = new Date().toISOString();
  const p = snap.data();
  const batch = writeBatch(getDb());
  batch.update(ref, { account_status: status, updated_at: now });
  batch.set(doc(getDb(), "public_members", id), {
    nickname: p.nickname || "", character_class: p.character_class || "",
    role: p.role || "member", account_status: status, created_at: p.created_at || null
  });
  await batch.commit();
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
  const nextAccountStatus = status === "approved" ? "active" : "banned";
  const p = profileSnap.data();
  batch.update(profileRef, { account_status: nextAccountStatus, updated_at: now });
  batch.set(doc(db, "public_members", id), {
    nickname: p.nickname || "", character_class: p.character_class || "",
    role: p.role || "member", account_status: nextAccountStatus, created_at: p.created_at || null
  });
  batch.update(accessRef, { status, reviewed_at: now, reviewed_by: window.botamFirebase.auth.currentUser.uid });
  await batch.commit();
  return { success: true, status };
};


// Read helpers for the existing main and mini screens.
export async function getMembers() {
  const uid = window.botamFirebase?.auth?.currentUser?.uid;
  if (!uid) throw new Error("로그인이 필요합니다.");
  const ownProfile = await getProfile(uid);
  if (ownProfile.account_status !== "active") throw new Error("승인된 혈맹원 계정만 이용할 수 있습니다.");
  const db = getDb();
  if (ownProfile.role === "admin") {
    const [snap, publicSnap] = await Promise.all([
      getDocs(collection(db, "profiles")),
      getDocs(collection(db, "public_members"))
    ]);
    // Backfill only missing safe roster rows for existing members. Do not
    // rewrite every public row during the 30-second roster refresh.
    const publicIds = new Set(publicSnap.docs.map(d => d.id));
    const missing = snap.docs.filter(d => !publicIds.has(d.id));
    if (missing.length) {
      const batch = writeBatch(db);
      missing.forEach(d => {
        const p = d.data();
        batch.set(doc(db, "public_members", d.id), {
          nickname: p.nickname || "",
          character_class: p.character_class || "",
          role: p.role || "member",
          account_status: p.account_status || "active",
          created_at: p.created_at || null
        });
      });
      await batch.commit();
    }
    return snap.docs.map(d => {
      const p = d.data();
      return { id: d.id, nickname: p.nickname || "", character_class: p.character_class || "",
        role: p.role || "member", account_status: p.account_status || "active",
        created_at: p.created_at || null };
    }).filter(member => member.account_status !== "withdrawn");
  }
  const snap = await getDocs(collection(db, "public_members"));
  return snap.docs.map(d => {
    const p = d.data();
    return { id: d.id, nickname: p.nickname || "", character_class: p.character_class || "",
      role: p.role || "member", account_status: p.account_status || "active",
      created_at: p.created_at || null };
  }).filter(member => member.account_status === "active");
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
  const allowed = {};
  if (Object.hasOwn(changes, "nickname")) allowed.nickname = String(changes.nickname).trim();
  if (Object.hasOwn(changes, "character_class")) allowed.character_class = changes.character_class || null;
  if (Object.hasOwn(changes, "last_server_id")) {
    const serverId=Number(changes.last_server_id);
    if (![1,2,3].includes(serverId)) throw new Error("잘못된 서버 번호입니다.");
    allowed.last_server_id=serverId;
  }
  if (Object.hasOwn(changes, "updated_at")) allowed.updated_at = changes.updated_at;
  const db = getDb();
  const current = await getProfile(uid);
  const next = { ...current, ...allowed };
  const batch = writeBatch(db);
  batch.update(doc(db, "profiles", uid), allowed);
  batch.set(doc(db, "public_members", uid), {
    nickname: next.nickname || "",
    character_class: Object.hasOwn(next, "character_class") ? next.character_class : "",
    role: next.role || "member",
    account_status: next.account_status || "active",
    created_at: next.created_at || null
  });
  await batch.commit();
}
export async function saveMyAlertSettings(uid, settings) {
  if (!uid || uid !== window.botamFirebase?.auth?.currentUser?.uid) throw new Error("본인 알림 설정만 수정할 수 있습니다.");
  const allowedKeys = [
    "voice_enabled", "voice_alert_5m", "voice_alert_3m", "voice_alert_1m",
    "voice_alert_30s", "voice_alert_10s", "voice_alert_spawn",
    "boss_settings",
    "voice_quiet_hours_enabled", "voice_quiet_hours_start", "voice_quiet_hours_end",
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
// Subscribe to role-scoped member data; avoid periodic full-roster reads.
export function watchMembers(callback, onError = console.error) {
  let stopped = false;
  let unsubscribe = null;

  (async () => {
    try {
      const uid = window.botamFirebase?.auth?.currentUser?.uid;
      if (!uid) throw new Error("로그인이 필요합니다.");
      const ownProfile = await getProfile(uid);
      if (ownProfile.account_status !== "active") {
        throw new Error("승인된 혈맹원 계정만 이용할 수 있습니다.");
      }
      if (stopped) return;

      const collectionName = ownProfile.role === "admin" ? "profiles" : "public_members";
      // Preserve the legacy admin compatibility backfill without recurring full-profile reads.
      const publicIds = new Set();
      if (ownProfile.role === "admin") {
        const publicSnap = await getDocs(collection(getDb(), "public_members"));
        publicSnap.docs.forEach(d => publicIds.add(d.id));
      }
      if (stopped) return;

      unsubscribe = onSnapshot(collection(getDb(), collectionName), snap => {
        if (stopped) return;
        if (ownProfile.role === "admin") {
          const missing = snap.docs.filter(d => !publicIds.has(d.id));
          if (missing.length) {
            const batch = writeBatch(getDb());
            missing.forEach(d => {
              const p = d.data();
              batch.set(doc(getDb(), "public_members", d.id), {
                nickname: p.nickname || "",
                character_class: p.character_class || "",
                role: p.role || "member",
                account_status: p.account_status || "active",
                created_at: p.created_at || null
              });
              publicIds.add(d.id);
            });
            batch.commit().catch(error => {
              if (!stopped) onError(error);
            });
          }
        }
        const rows = snap.docs.map(d => {
          const p = d.data();
          return {
            id: d.id,
            nickname: p.nickname || "",
            character_class: p.character_class || "",
            role: p.role || "member",
            account_status: p.account_status || "active",
            created_at: p.created_at || null
          };
        }).filter(member => ownProfile.role === "admin"
          ? member.account_status !== "withdrawn"
          : member.account_status === "active");
        callback(rows);
      }, error => {
        if (!stopped) onError(error);
      });
    } catch (error) {
      if (!stopped) onError(error);
    }
  })();

  return () => {
    stopped = true;
    if (unsubscribe) unsubscribe();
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


