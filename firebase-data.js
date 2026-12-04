// Firebase Firestore data layer for the staging migration.
// Firebase Firestore data layer for the Spark-compatible migration staging branch.
import {
  collection, doc, getDoc, getDocs, query, where, orderBy, limit, startAfter, onSnapshot, setDoc, updateDoc, writeBatch, runTransaction
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";

function getDb() {
  const db = window.botamFirebase?.db;
  if (!db) throw new Error("Firebase가 아직 초기화되지 않았습니다.");
  return db;
}

function sortCutsByRegistration(rows) {
  return rows.sort((a, b) =>
    new Date(b.cut_input_at || b.updated_at || b.cut_at || 0) -
    new Date(a.cut_input_at || a.updated_at || a.cut_at || 0)
  );
}

export async function getMainScreenData(uid, serverId) {
  if (!uid) throw new Error("로그인이 필요합니다.");
  const [profile, bosses, cuts, members] = await Promise.all([
    getProfile(uid),
    getBosses(),
    getCuts(serverId, 150),
    getMembers()
  ]);
  if (profile.account_status !== "active") {
    throw new Error("승인된 혈맹원 계정만 이용할 수 있습니다.");
  }
  return { profile, bosses, cuts, members, serverId: 1 };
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

export async function getCuts(serverId = 1, maxRows = 500, includePending = false) {
  const safeLimit = Math.max(1, Math.min(2000, Number(maxRows) || 500));
  // 필수 컷 시각 필드 기준으로 조회 범위를 제한한 뒤 등록 시각순으로 정렬합니다.
  // 보스별 원본은 최대 3개 보관하므로 현재 운영 데이터는 충분히 포함됩니다.
  const snap = await getDocs(query(
    collection(getDb(), "cut_records"),
    orderBy("cut_at", "desc"),
    limit(safeLimit)
  ));
  return sortCutsByRegistration(
    snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(row => includePending || !row.pending_delete_at)
  );
}

function cutTimestamp(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error("컷 시각이 올바르지 않습니다.");
  return date.toISOString();
}



async function readBossCutDocs(tx, db, bossId) {
  // Merge the former server partitions into one timeline per boss.
  const records = collection(db, "cut_records");
  const stringQuery = query(records, where("boss_id", "==", String(bossId)));
  const numericId = Number(bossId);
  const numericQuery = Number.isFinite(numericId)
    ? query(records, where("boss_id", "==", numericId))
    : null;
  // Read matching documents through the active transaction exactly once.
  const [stringSnap, numericSnap] = await Promise.all([
    tx.get(stringQuery),
    numericQuery ? tx.get(numericQuery) : Promise.resolve(null)
  ]);
  const docs = [...stringSnap.docs, ...(numericSnap ? numericSnap.docs : [])]
    .filter((item, index, all) => all.findIndex(other => other.id === item.id) === index);
  return docs.map(item => ({ ref: item.ref, id: item.id, data: item.data() }));
}



export async function addCut({ bossId, serverId, cutAt }) {
  const db = getDb(), uid = window.botamFirebase?.auth?.currentUser?.uid;
  const sid = 1, boss = String(bossId || ""), timestamp = cutTimestamp(cutAt);
  if (!uid) throw new Error("로그인이 필요합니다.");
  if (!boss) throw new Error("보스 이름을 확인해 주세요.");
  const profile = await getProfile(uid);
  if (profile.account_status !== "active") throw new Error("승인된 혈맹원만 컷을 등록할 수 있습니다.");
  const bossRef = doc(db, "bosses", boss), recordRef = doc(collection(db, "cut_records"));
  const bossSnap = await getDoc(bossRef);
  if (!bossSnap.exists() || bossSnap.data().is_active === false) throw new Error("활성 보스를 찾을 수 없습니다.");
  const now = new Date().toISOString(), pendingAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  const record = { boss_id: boss, server_id: sid, cut_at: timestamp, cut_input_at: now,
     updated_at: now,  pending_delete_at: null };

  // 신규 컷 본문을 먼저 저장합니다. 이력 기록의 권한/규칙 오류가
  // 핵심 컷 등록까지 롤백시키지 않도록 저장 경로를 분리합니다.
  await setDoc(recordRef, record);

  // 보스별 컷 원본은 최근 3개까지만 보관합니다.
  // 최근 2개는 활성 기록, 3번째는 복구용 이전 기록으로 남기고
  // 그보다 오래된 문서는 실제 삭제하여 Firestore 저장량을 제한합니다.
  try {
    await runTransaction(db, async tx => {
      const rows = (await readBossCutDocs(tx, db, boss)).sort((a,b) =>
        new Date(b.data.cut_input_at || b.data.updated_at || b.data.cut_at || 0) -
        new Date(a.data.cut_input_at || a.data.updated_at || a.data.cut_at || 0)
      );
      rows.forEach((row, index) => {
        if (index < 2) {
          if (row.data.pending_delete_at) {
            tx.update(row.ref, { pending_delete_at: null, updated_at: now });
          }
        } else if (index === 2) {
          tx.update(row.ref, { pending_delete_at: pendingAt, updated_at: now });
        } else {
          tx.delete(row.ref);
        }
      });
    });
  } catch (cleanupError) {
    console.warn("보스별 이전 컷 기록 정리는 보류했지만 신규 컷 저장은 완료되었습니다.", cleanupError);
  }
  return { ok: true, id: recordRef.id };
}

export async function updateCutTime({ recordId, serverId, cutAt }) {
  const db = getDb(), uid = window.botamFirebase?.auth?.currentUser?.uid;
  const id = String(recordId || ""), timestamp = cutTimestamp(cutAt);
  if (!uid) throw new Error("로그인이 필요합니다.");
  if (!id) throw new Error("수정할 기록을 확인해 주세요.");

  const recordRef = doc(db, "cut_records", id);
  const now = new Date().toISOString();
  const pendingAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

  await runTransaction(db, async tx => {
    const snap = await tx.get(recordRef);
    if (!snap.exists()) throw new Error("수정할 컷 기록이 없습니다.");

    const old = snap.data();
    const rows = await readBossCutDocs(tx, db, old.boss_id);

    if (!rows.some(row => row.id === id)) {
      throw new Error("수정할 컷 기록을 찾을 수 없습니다.");
    }

    const ordered = rows.map(row => ({
      ...row,
      data: row.id === id
        ? { ...row.data, cut_at: timestamp, cut_input_at: now, updated_at: now }
        : row.data
    })).sort((a, b) =>
      new Date(b.data.cut_input_at || b.data.updated_at || b.data.cut_at || 0) -
      new Date(a.data.cut_input_at || a.data.updated_at || a.data.cut_at || 0)
    );

    ordered.forEach((row, index) => {
      if (index < 2) {
        tx.update(row.ref, {
          ...(row.id === id ? { cut_at: timestamp, cut_input_at: now } : {}),
          pending_delete_at: null,
          updated_at: now
        });
      } else if (index === 2) {
        tx.update(row.ref, {
          ...(row.id === id ? { cut_at: timestamp, cut_input_at: now } : {}),
          pending_delete_at: pendingAt,
          updated_at: now
        });
      } else {
        tx.delete(row.ref);
      }
    });
  });

  return { ok: true };
}

export async function cancelOwnCut({ recordId, serverId }) {
  const db = getDb(), uid = window.botamFirebase?.auth?.currentUser?.uid;
  const id = String(recordId || "");
  if (!uid) throw new Error("로그인이 필요합니다.");
  if (!id) throw new Error("취소할 기록을 확인해 주세요.");

  const recordRef = doc(db, "cut_records", id);
  const now = new Date().toISOString();
  const pendingAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

  await runTransaction(db, async tx => {
    const snap = await tx.get(recordRef);
    if (!snap.exists()) throw new Error("취소할 컷 기록이 없습니다.");

    const row = snap.data();
    const profileSnap = await tx.get(doc(db, "profiles", uid));
    if (!profileSnap.exists() || profileSnap.data().account_status !== "active") {
      throw new Error("승인된 혈맹원만 컷 기록을 취소할 수 있습니다.");
    }

    const rows = await readBossCutDocs(tx, db, row.boss_id);
    const remaining = rows
      .filter(item => item.id !== id)
      .sort((a, b) =>
        new Date(b.data.cut_input_at || b.data.updated_at || b.data.cut_at || 0) -
        new Date(a.data.cut_input_at || a.data.updated_at || a.data.cut_at || 0)
      );

    tx.delete(recordRef);

    remaining.forEach((item, index) => {
      if (index < 2) {
        tx.update(item.ref, { pending_delete_at: null, updated_at: now });
      } else if (index === 2) {
        tx.update(item.ref, { pending_delete_at: pendingAt, updated_at: now });
      } else {
        tx.delete(item.ref);
      }
    });
  });

  return { ok: true };
}

export async function rollbackCut({ bossId, serverId, selectedRecordId, resetAt = 0 }) {
  const db = getDb(), uid = window.botamFirebase?.auth?.currentUser?.uid;
  const boss = String(bossId || ""), selected = String(selectedRecordId || "");
  if (!uid) throw new Error("로그인이 필요합니다.");
  if (!boss || !selected) throw new Error("복구할 기록을 확인해 주세요.");

  const now = new Date().toISOString();
  const pendingAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  const resetTime = Number(resetAt) || 0;

  await runTransaction(db, async tx => {
    const rows = (await readBossCutDocs(tx, db, boss))
      .filter(row => new Date(row.data.cut_at || 0).getTime() > resetTime)
      .sort((a,b) =>
        new Date(b.data.cut_input_at || b.data.updated_at || b.data.cut_at || 0) -
        new Date(a.data.cut_input_at || a.data.updated_at || a.data.cut_at || 0)
      );

    const index = rows.findIndex(row => row.id === selected);
    if (index < 0) throw new Error("복구할 컷 기록을 찾을 수 없습니다.");

    // 선택한 기록과 바로 이전 기록만 활성화하고 나머지는 복구 대기로 보관합니다.
    rows.forEach((row, i) => {
      const keepActive = i === index || i === index + 1;
      tx.update(row.ref, {
        pending_delete_at: keepActive ? null : pendingAt,
        updated_at: now
      });
    });
  });

  return { ok: true };
}

export function watchCuts(serverId, callback, onError = console.error) {
  const q = query(collection(getDb(), "cut_records"));
  return onSnapshot(q, snap => {
    const rows = sortCutsByRegistration(
      snap.docs.map(d => ({ id: d.id, ...d.data() }))
        .filter(row => !row.pending_delete_at)
    );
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

// Member administration. Revoked members lose application access.
export const adminSetMemberStatus = async (userId, status) => {
  await requireAdminClient();

  const id = String(userId || "");
  if (!id || !["banned", "withdrawn"].includes(status)) {
    throw new Error("회원 상태 값이 올바르지 않습니다.");
  }

  const db = getDb();
  const ref = doc(db, "profiles", id);
  const snap = await getDoc(ref);

  if (!snap.exists()) throw new Error("회원을 찾을 수 없습니다.");

  const profile = snap.data();
  if (profile.role === "admin") {
    throw new Error("관리자 계정은 처리할 수 없습니다.");
  }

  const batch = writeBatch(db);
  const publicRef = doc(db, "public_members", id);

  batch.update(ref, {
    account_status: status,
    updated_at: new Date().toISOString()
  });

  batch.delete(publicRef);

  await batch.commit();

  return {
    success: true,
    status,
    app_access_removed: status !== "active"
  };
};

export const adminSetMemberAccessStatus = async (userId, status) => {
  await requireAdminClient();

  const id = String(userId || "");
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
    throw new Error("승인 대기 중인 가입 신청을 찾을 수 없습니다.");
  }

  const profile = profileSnap.data();
  const access = accessSnap.data();

  if (
    profile.role !== "member" ||
    profile.account_status !== "pending" ||
    access.status !== "pending"
  ) {
    throw new Error("일반 회원의 승인 대기 신청만 처리할 수 있습니다.");
  }

  const now = new Date().toISOString();
  const nextAccountStatus = status === "approved" ? "active" : "banned";
  const batch = writeBatch(db);

  batch.update(profileRef, {
    account_status: nextAccountStatus,
    updated_at: now
  });

  batch.set(doc(db, "public_members", id), {
    nickname: profile.nickname || "",
    character_class: profile.character_class || "",
    role: profile.role || "member",
    account_status: nextAccountStatus,
    created_at: profile.created_at || null
  });

  batch.update(accessRef, {
    status,
    reviewed_at: now,
    reviewed_by: window.botamFirebase.auth.currentUser.uid
  });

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
    const snap = await getDocs(collection(db, "profiles"));
    return snap.docs.map(d => {
      const p = d.data();
      return {
        id: d.id,
        nickname: p.nickname || "",
        character_class: p.character_class || "",
        role: p.role || "member",
        account_status: p.account_status || "unknown",
        created_at: p.created_at || null
      };
    }).filter(member => member.account_status === "active");
  }

  const snap = await getDocs(collection(db, "public_members"));
  return snap.docs.map(d => {
    const p = d.data();
    return {
      id: d.id,
      nickname: p.nickname || "",
      character_class: p.character_class || "",
      role: p.role || "member",
      account_status: p.account_status || "unknown",
      created_at: p.created_at || null
    };
  }).filter(member => member.account_status === "active");
}

export async function getMemberAccessRequests() {
  await requireAdminClient();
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
  // 서버 선택 기능은 제거되었습니다. 기존 프로필의 서버 번호는 변경하지 않습니다.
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
          const missing = snap.docs.filter(d =>
  !publicIds.has(d.id) &&
  d.data().account_status === "active"
);
          if (missing.length) {
            const batch = writeBatch(getDb());
            missing.forEach(d => {
              const p = d.data();
              batch.set(doc(getDb(), "public_members", d.id), {
                nickname: p.nickname || "",
                character_class: p.character_class || "",
                role: p.role || "member",
                account_status: p.account_status || "unknown",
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
            account_status: p.account_status || "unknown",
            created_at: p.created_at || null
          };
        }).filter(member => member.account_status === "active");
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
