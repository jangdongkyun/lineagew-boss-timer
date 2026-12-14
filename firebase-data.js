// Firebase Firestore data layer for the staging migration.
// Firebase Firestore data layer for the Spark-compatible migration staging branch.
import {
  collection, doc, getDoc, getDocs, onSnapshot, setDoc, updateDoc, writeBatch
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";
import {
  mirrorCutToSupabase, mirrorBossChangesToSupabase,
  mirrorFixedScheduleToSupabase, mirrorWeeklyScheduleToSupabase
} from "./supabase-shadow.js";

function getDb() {
  const db = window.botamFirebase?.db;
  if (!db) throw new Error("Firebase가 아직 초기화되지 않았습니다.");
  return db;
}

export async function getMainScreenData(uid) {
  if (!uid) throw new Error("로그인이 필요합니다.");
  const [profile, bosses, cuts] = await Promise.all([
    getProfile(uid),
    getBosses(),
    getCuts(150)
  ]);
  if (profile.account_status !== "active") {
    throw new Error("이용할 수 없는 계정입니다.");
  }
  return { profile, bosses, cuts };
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

let cutCompactionPromise = null;

async function compactLegacyCutRecordsForAdmin() {
  if (cutCompactionPromise) return cutCompactionPromise;
  const uid = window.botamFirebase?.auth?.currentUser?.uid;
  if (!uid) return;
  const profile = await getProfile(uid);
  if (profile.role !== "admin" || profile.account_status !== "active") return;

  cutCompactionPromise = (async () => {
    const db = getDb();
    const [snap, historySnap] = await Promise.all([
      getDocs(collection(db, "cut_records")),
      getDocs(collection(db, "cut_record_history"))
    ]);
    const grouped = new Map();
    snap.docs.forEach(item => {
      const row = item.data();
      const bossId = String(row.boss_id || "");
      if (!bossId) return;
      const previous = grouped.get(bossId);
      if (!previous || new Date(row.cut_at || 0).getTime() > new Date(previous.data.cut_at || 0).getTime()) {
        grouped.set(bossId, { ref: item.ref, id: item.id, data: row });
      }
    });

    // 먼저 보스별 최신 1건을 보스 ID 문서에 고정한 뒤, 나머지 누적 문서를 삭제합니다.
    const keepIds = new Set(grouped.keys());
    const groups = [...grouped.entries()];
    for (let offset = 0; offset < groups.length; offset += 450) {
      const batch = writeBatch(db);
      groups.slice(offset, offset + 450).forEach(([bossId, item]) => {
        batch.set(doc(db, "cut_records", bossId), {
          boss_id: bossId,
          cut_at: cutTimestamp(item.data.cut_at),
          cut_input_at: String(item.data.cut_input_at || item.data.updated_at || item.data.cut_at),
          updated_at: new Date().toISOString()
        });
      });
      await batch.commit();
    }

    const deleteRefs = snap.docs
      .filter(item => !keepIds.has(item.id))
      .map(item => item.ref);
    const historyRefs = historySnap.docs.map(item => item.ref);
    const allDeleteRefs = [...deleteRefs, ...historyRefs];
    for (let offset = 0; offset < allDeleteRefs.length; offset += 450) {
      const batch = writeBatch(db);
      allDeleteRefs.slice(offset, offset + 450).forEach(ref => batch.delete(ref));
      await batch.commit();
    }
  })().catch(error => {
    cutCompactionPromise = null;
    throw error;
  });
  return cutCompactionPromise;
}

export async function getCuts(maxRows = 500) {
  const db = getDb();
  const snap = await getDocs(collection(db, "cut_records"));
  return snap.docs
    .filter(item => item.id === String(item.data().boss_id || ""))
    .map(item => ({ id: item.id, ...item.data() }))
    .sort((a, b) => new Date(b.cut_at || 0) - new Date(a.cut_at || 0))
    .slice(0, Math.max(1, Math.min(500, Number(maxRows) || 500)));
}

function cutTimestamp(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error("컷 시각이 올바르지 않습니다.");
  return date.toISOString();
}

export async function updateCutTime({ recordId, cutAt }) {
  await requireAdminClient();
  const id = String(recordId || "");
  const timestamp = cutTimestamp(cutAt);
  if (!id) throw new Error("수정할 보스를 확인해 주세요.");
  const now = new Date().toISOString();
  await updateDoc(doc(getDb(), "cut_records", id), {
    cut_at: timestamp,
    cut_input_at: now,
    updated_at: now
  });
  await mirrorCutToSupabase({ bossId: id, cutAt: timestamp, cutInputAt: now }).catch(error => {
    console.warn("[보탐봇] Firebase 저장은 완료됐지만 Supabase 컷 복제에 실패했습니다.", error);
  });
  return { ok: true };
}

export async function addCut({ bossId, cutAt }) {
  const db = getDb();
  const boss = String(bossId || "");
  const timestamp = cutTimestamp(cutAt);
  if (!boss) throw new Error("보스 이름을 확인해 주세요.");
  const now = new Date().toISOString();
  // 문서 ID를 보스 ID로 고정해 보스마다 최신 컷 시각 한 건만 유지합니다.
  // 보스 존재/활성 여부는 Firestore 보안 규칙에서 검증하므로 별도 읽기를 하지 않습니다.
  const row = {
    boss_id: boss,
    cut_at: timestamp,
    cut_input_at: now,
    updated_at: now
  };
  await setDoc(doc(db, "cut_records", boss), row);
  await mirrorCutToSupabase({ bossId: boss, cutAt: timestamp, cutInputAt: now }).catch(error => {
    console.warn("[보탐봇] Firebase 저장은 완료됐지만 Supabase 컷 복제에 실패했습니다.", error);
  });
  return { ok: true, id: boss, ...row };
}

export function watchCuts(callback, onError = console.error) {
  return onSnapshot(collection(getDb(), "cut_records"), snap => {
    const rows = snap.docs
      .filter(item => item.id === String(item.data().boss_id || ""))
      .map(item => ({ id: item.id, ...item.data() }))
      .sort((a, b) => new Date(b.cut_at || 0) - new Date(a.cut_at || 0));
    callback(rows);
  }, onError);
}

export function watchProfile(uid, callback, onError = console.error) {
  return onSnapshot(doc(getDb(), "profiles", uid), snap => {
    callback(snap.exists() ? { id: snap.id, ...snap.data() } : null);
  }, onError);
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
  await mirrorBossChangesToSupabase(updates.map(item => ({ id: item.ref.id, ...item.data }))).catch(error => {
    console.warn("[보탐봇] Firebase 보스 설정 저장은 완료됐지만 Supabase 복제에 실패했습니다.", error);
  });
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
  await mirrorWeeklyScheduleToSupabase(cleanRows).catch(error => {
    console.warn("[보탐봇] Firebase 주간 시간표 저장은 완료됐지만 Supabase 복제에 실패했습니다.", error);
  });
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
  await mirrorFixedScheduleToSupabase(cleanRows).catch(error => {
    console.warn("[보탐봇] Firebase 고정보스 시간표 저장은 완료됐지만 Supabase 복제에 실패했습니다.", error);
  });
  return { success: true, count: cleanRows.length };
};

export async function saveMyProfile(uid, changes) {
  if (!uid || uid !== window.botamFirebase?.auth?.currentUser?.uid) throw new Error("본인 프로필만 수정할 수 있습니다.");
  const allowed = {};
  if (Object.hasOwn(changes, "nickname")) allowed.nickname = String(changes.nickname).trim();
  if (Object.hasOwn(changes, "character_class")) allowed.character_class = changes.character_class || null;
  if (Object.hasOwn(changes, "updated_at")) allowed.updated_at = changes.updated_at;
  await updateDoc(doc(getDb(), "profiles", uid), allowed);
}
export async function saveMyAlertSettings(uid, settings) {
  if (!uid || uid !== window.botamFirebase?.auth?.currentUser?.uid) throw new Error("본인 알림 설정만 수정할 수 있습니다.");
  const allowedKeys = [
    "voice_enabled", "push_enabled",
    "voice_alert_5m", "voice_alert_3m", "voice_alert_1m",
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
    await mirrorBossChangesToSupabase([{ id: bossId, ...data }]).catch(error => {
      console.warn("[보탐봇] Firebase 보스 저장은 완료됐지만 Supabase 복제에 실패했습니다.", error);
    });
    return { id: bossId };
  }
  const ref = doc(collection(db, "bosses"));
  const created = { ...data, created_at: new Date().toISOString() };
  await setDoc(ref, created);
  await mirrorBossChangesToSupabase([{ id: ref.id, ...created }]).catch(error => {
    console.warn("[보탐봇] Firebase 보스 등록은 완료됐지만 Supabase 복제에 실패했습니다.", error);
  });
  return { id: ref.id };
};

export const adminSetBossActive = async (bossId, isActive) => {
  await requireAdminClient();
  if (!bossId) throw new Error("보스 ID가 없습니다.");
  const ref = doc(getDb(), "bosses", String(bossId));
  const snap = await getDoc(ref);
  if (!snap.exists()) throw new Error("보스를 찾을 수 없습니다.");
  const changes = { is_active: isActive === true, updated_at: new Date().toISOString() };
  await updateDoc(ref, changes);
  await mirrorBossChangesToSupabase([{ id: String(bossId), ...snap.data(), ...changes }]).catch(error => {
    console.warn("[보탐봇] Firebase 보스 상태 저장은 완료됐지만 Supabase 복제에 실패했습니다.", error);
  });
  return { success: true };
};
