import { supabase } from "./supabase-config.js";

const LIVE_CUT_TABLE = "botam_live_cuts";
const SERVER_ID = 1;

function fail(error) {
  if (error) throw new Error(error.message || "Supabase 요청에 실패했습니다.");
}
function cutTimestamp(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error("컷 시각이 올바르지 않습니다.");
  return date.toISOString();
}
function normalizeTime(value) {
  const text = String(value || "");
  if (text === "24:00:00" || text === "24:00") return "24:00";
  return text.slice(0, 5);
}
function activeBosses(rows) {
  return (rows || [])
    .filter(row => row.is_active !== false)
    .sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""), "ko"));
}
function mapCut(row) {
  return { id: row.boss_id, boss_id: row.boss_id, cut_at: row.cut_at,
    cut_input_at: row.cut_input_at || row.updated_at, updated_at: row.updated_at };
}
async function requireAdmin() {
  const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
  fail(sessionError);
  const uid = sessionData.session?.user?.id;
  if (!uid) throw new Error("로그인이 필요합니다.");
  const profile = await getProfile(uid);
  if (profile.role !== "admin" || profile.account_status !== "active") {
    throw new Error("관리자만 실행할 수 있습니다.");
  }
  return uid;
}

export async function getProfile(uid) {
  if (!uid) throw new Error("회원 프로필을 확인할 수 없습니다.");
  const { data, error } = await supabase.from("profiles").select("*").eq("id", uid).maybeSingle();
  fail(error);
  if (!data) throw new Error("회원 프로필을 찾을 수 없습니다.");
  return data;
}

export async function getMainScreenData(uid) {
  const [profile, bosses, cuts] = await Promise.all([getProfile(uid), getBosses(), getCuts(150)]);
  if (profile.account_status !== "active") throw new Error("이용할 수 없는 계정입니다.");
  return { profile, bosses, cuts };
}

export async function getBosses() {
  const [{ data: bosses, error: bossError }, { data: mappings, error: mapError }] = await Promise.all([
    supabase.from("bosses").select("*").order("name", { ascending: true }).limit(250),
    supabase.from("botam_firebase_boss_map").select("firebase_boss_id,supabase_boss_id").limit(250)
  ]);
  fail(bossError); fail(mapError);
  const idByUuid = new Map((mappings || []).map(row => [String(row.supabase_boss_id), String(row.firebase_boss_id)]));
  return activeBosses(bosses).map(row => ({ ...row, id: idByUuid.get(String(row.id)) || String(row.id) }));
}

export async function getCuts(maxRows = 500) {
  const limit = Math.max(1, Math.min(250, Number(maxRows) || 150));
  const [{ data: cuts, error: cutError }, { data: mappings, error: mapError }] = await Promise.all([
    supabase.from(LIVE_CUT_TABLE).select("boss_id,cut_at,cut_input_at,updated_at").order("cut_at", { ascending: false }).limit(limit),
    supabase.from("botam_firebase_boss_map").select("firebase_boss_id,supabase_boss_id").limit(250)
  ]);
  fail(cutError); fail(mapError);
  const idByUuid = new Map((mappings || []).map(row => [String(row.supabase_boss_id), String(row.firebase_boss_id)]));
  return (cuts || []).map(row => ({
    id: idByUuid.get(String(row.boss_id)) || String(row.boss_id),
    boss_id: idByUuid.get(String(row.boss_id)) || String(row.boss_id),
    cut_at: row.cut_at, cut_input_at: row.cut_input_at, updated_at: row.updated_at
  }));
}

export async function addCut({ bossId, cutAt }) {
  const id = String(bossId || "");
  if (!id) throw new Error("보스 이름을 확인해 주세요.");
  const { error } = await supabase.rpc("botam_mirror_firebase_cut", {
    p_firebase_boss_id: id, p_cut_at: cutTimestamp(cutAt)
  });
  fail(error);
  return { ok: true, id, boss_id: id, cut_at: cutTimestamp(cutAt) };
}

export async function updateCutTime({ recordId, cutAt }) {
  await requireAdmin();
  const id = String(recordId || "");
  if (!id) throw new Error("수정할 보스를 확인해 주세요.");
  const { error } = await supabase.rpc("botam_update_firebase_cut", {
    p_firebase_boss_id: id, p_cut_at: cutTimestamp(cutAt)
  });
  fail(error);
  return { ok: true };
}

export function watchCuts(callback, onError = console.error) {
  let active = true;
  let channel;
  const refresh = async () => {
    try {
      const rows = await getCuts(250);
      if (active) callback(rows);
    } catch (error) {
      if (active) onError(error);
    }
  };
  channel = supabase.channel("botam-live-cuts")
    .on("postgres_changes", { event: "*", schema: "public", table: LIVE_CUT_TABLE }, refresh)
    .subscribe(status => {
      if (status === "SUBSCRIBED") refresh();
      if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") onError(new Error("컷 실시간 연결이 끊겼습니다."));
    });
  return () => { active = false; supabase.removeChannel(channel); };
}

function watchTable(table, callback, onError = console.error, filter = null, mapper = rows => rows) {
  let active = true;
  let channel;
  const refresh = async () => {
    try {
      let query = supabase.from(table).select("*");
      if (filter?.column) query = query.eq(filter.column, filter.value);
      const { data, error } = await query.limit(250);
      fail(error);
      if (active) callback(mapper(data || []));
    } catch (error) {
      if (active) onError(error);
    }
  };
  channel = supabase.channel("botam-" + table + "-" + (filter?.value || "all"))
    .on("postgres_changes", { event: "*", schema: "public", table, ...(filter ? { filter: filter.column + "=eq." + filter.value } : {}) }, refresh)
    .subscribe(status => {
      if (status === "SUBSCRIBED") refresh();
      if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") onError(new Error(table + " 실시간 연결이 끊겼습니다."));
    });
  return () => { active = false; supabase.removeChannel(channel); };
}

export function watchProfile(uid, callback, onError = console.error) {
  return watchTable("profiles", rows => callback(rows[0] || null), onError, { column: "id", value: uid });
}

export async function getFixedBossSchedule() {
  const { data, error } = await supabase.from("fixed_boss_schedule").select("*").eq("id", 1).maybeSingle();
  fail(error);
  return data ? [{ id: "1", ...data }] : [];
}
export async function getWeeklyLootSchedule() {
  const { data, error } = await supabase.from("weekly_loot_schedule")
    .select("*").order("day_of_week").order("sort_order").limit(200);
  fail(error);
  return (data || []).map(row => ({ ...row, spawn_time: normalizeTime(row.spawn_time) }));
}
export async function getAlertSettings(uid) {
  if (!uid) throw new Error("로그인이 필요합니다.");
  const { data, error } = await supabase.from("user_alert_settings").select("*").eq("user_id", uid).maybeSingle();
  fail(error);
  return data ? { id: uid, ...data } : null;
}

async function updateBossRows(rows) {
  const { data: mappings, error: mapError } = await supabase.from("botam_firebase_boss_map")
    .select("firebase_boss_id,supabase_boss_id").limit(250);
  fail(mapError);
  const uuidById = new Map((mappings || []).map(row => [String(row.firebase_boss_id), String(row.supabase_boss_id)]));
  for (const row of rows) {
    const uuid = uuidById.get(String(row.id));
    if (!uuid) throw new Error("Firebase 보스 ID 매핑이 없습니다: " + row.id);
    const { error } = await supabase.from("bosses").update(row.patch).eq("id", uuid);
    fail(error);
  }
}
function bossBaseHours(boss) {
  const base = Number(boss.base_respawn_hours);
  if (Number.isFinite(base) && base > 0) return base;
  const current = Number(boss.respawn_hours);
  const multiplier = Number(boss.respawn_multiplier || 1);
  return Number.isFinite(current) && current > 0 && multiplier > 0 ? current / multiplier : NaN;
}
function validMultiplier(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0.1 || number > 100) throw new Error("배율은 0.1부터 100 사이로 입력해 주세요.");
  return number;
}

export const adminSetBossRespawnMultiplier = async value => {
  await requireAdmin();
  const multiplier = validMultiplier(value);
  const bosses = await getBosses();
  const now = new Date().toISOString();
  const rows = bosses.map(boss => {
    const base = bossBaseHours(boss);
    if (!Number.isFinite(base) || base <= 0) return null;
    return { id: boss.id, patch: { base_respawn_hours: base, respawn_multiplier: multiplier,
      respawn_hours: Number((base * multiplier).toFixed(2)), updated_at: now } };
  }).filter(Boolean);
  await updateBossRows(rows);
  return rows.length;
};
export const adminSetSelectedBossMultipliers = async updates => {
  await requireAdmin();
  if (!Array.isArray(updates) || updates.length > 500) throw new Error("보스 배율 저장 목록이 올바르지 않습니다.");
  const bosses = await getBosses(), byId = new Map(bosses.map(b => [String(b.id), b]));
  const now = new Date().toISOString();
  const rows = updates.map(item => {
    const boss = byId.get(String(item?.id || ""));
    if (!boss) throw new Error("보스를 찾을 수 없습니다.");
    const multiplier = validMultiplier(item.multiplier), base = bossBaseHours(boss);
    if (!Number.isFinite(base) || base <= 0) throw new Error("보스 기준 재출현 시간이 올바르지 않습니다.");
    return { id: boss.id, patch: { base_respawn_hours: base, respawn_multiplier: multiplier,
      respawn_hours: Number((base * multiplier).toFixed(2)), updated_at: now } };
  });
  await updateBossRows(rows);
  return rows.length;
};
export const adminSaveBossBaseTimes = async updates => {
  await requireAdmin();
  if (!Array.isArray(updates) || updates.length > 500) throw new Error("저장 목록이 올바르지 않습니다.");
  const bosses = await getBosses(), byId = new Map(bosses.map(b => [String(b.id), b]));
  const now = new Date().toISOString();
  const rows = updates.map(item => {
    const boss = byId.get(String(item?.id || ""));
    const base = Number(item?.base_respawn_hours);
    if (!boss || !Number.isFinite(base) || base <= 0 || base > 10000) throw new Error("기준 시간 입력이 올바르지 않습니다.");
    return { id: boss.id, patch: { base_respawn_hours: base,
      respawn_hours: Number((base * Number(boss.respawn_multiplier || 1)).toFixed(2)), updated_at: now } };
  });
  await updateBossRows(rows);
  return rows.length;
};
export const adminResetAllBossTimes = async () => {
  await requireAdmin();
  const now = new Date().toISOString();
  const { data, error } = await supabase.from("bosses")
    .update({ timer_reset_at: now, initial_spawn_at: null, updated_at: now })
    .select("id");
  fail(error);
  return data?.length || 0;
};

export const adminSaveBoss = async payload => {
  await requireAdmin();
  const name = String(payload?.name || "").trim();
  const base = Number(payload?.base_respawn_hours);
  const multiplier = validMultiplier(payload?.respawn_multiplier || 1);
  if (!name || name.length > 80 || !Number.isFinite(base) || base <= 0 || base > 10000) {
    throw new Error("보스 이름 또는 재출현 시간이 올바르지 않습니다.");
  }
  const row = {
    name,
    aliases: Array.isArray(payload?.aliases) ? payload.aliases.map(x => String(x).trim()).filter(Boolean).slice(0, 30) : [],
    base_respawn_hours: base,
    respawn_hours: Number((base * multiplier).toFixed(2)),
    respawn_multiplier: multiplier,
    initial_spawn_at: payload?.initial_spawn_at || null,
    is_active: true,
    updated_at: new Date().toISOString()
  };
  const firebaseId = String(payload?.bossId || crypto.randomUUID());
  const { error } = await supabase.rpc("botam_upsert_firebase_boss", {
    p_boss: { ...row, firebase_boss_id: firebaseId }
  });
  fail(error);
  return { id: firebaseId };
};

export const adminSetBossActive = async (bossId, isActive) => {
  await requireAdmin();
  if (!bossId) throw new Error("보스 ID가 없습니다.");
  const { data: mapping, error: mapError } = await supabase.from("botam_firebase_boss_map")
    .select("supabase_boss_id").eq("firebase_boss_id", String(bossId)).maybeSingle();
  fail(mapError);
  if (!mapping) throw new Error("Firebase 보스 ID 매핑이 없습니다.");
  const { error } = await supabase.from("bosses")
    .update({ is_active: isActive === true, updated_at: new Date().toISOString() })
    .eq("id", mapping.supabase_boss_id);
  fail(error);
  return { success: true };
};

export const adminSaveWeeklyLootSchedule = async rows => {
  await requireAdmin();
  if (!Array.isArray(rows) || rows.length > 200) throw new Error("시간표 항목이 올바르지 않습니다.");
  const cleanRows = rows.map(row => {
    const day = Number(row?.day_of_week), time = String(row?.spawn_time || ""), name = String(row?.boss_name || "").trim();
    if (!Number.isInteger(day) || day < 0 || day > 6 || !name ||
        !/^(([01]\\d|2[0-3]):[0-5]\\d|24:00)$/.test(time)) throw new Error("요일, 보스 이름 또는 출현 시각이 올바르지 않습니다.");
    return { day_of_week: day, boss_name: name.slice(0, 80), spawn_time: time + (time.length === 5 ? ":00" : ""),
      sort_order: Number(row?.sort_order || 0) };
  });
  const { data, error } = await supabase.rpc("botam_replace_weekly_loot_schedule", { p_rows: cleanRows });
  fail(error);
  return { count: Number(data || 0) };
};

export const adminSaveFixedBossSchedule = async rows => {
  const uid = await requireAdmin();
  if (!Array.isArray(rows) || rows.length > 200) throw new Error("고정보스 시간표 항목이 올바르지 않습니다.");
  const schedule = rows.map(row => {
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
  const { error } = await supabase.from("fixed_boss_schedule").upsert({
    id: 1, schedule, updated_at: new Date().toISOString(), updated_by: uid
  }, { onConflict: "id" });
  fail(error);
  return { success: true, count: schedule.length };
};

export async function saveMyProfile(uid, changes) {
  const { data } = await supabase.auth.getSession();
  if (!uid || uid !== data.session?.user?.id) throw new Error("본인 프로필만 수정할 수 있습니다.");
  const allowed = {};
  if (Object.hasOwn(changes || {}, "nickname")) allowed.nickname = String(changes.nickname).trim();
  if (Object.hasOwn(changes || {}, "character_class")) allowed.character_class = changes.character_class || null;
  const { error } = await supabase.from("profiles").update(allowed).eq("id", uid);
  fail(error);
}
export async function saveMyAlertSettings(uid, settings) {
  const { data } = await supabase.auth.getSession();
  if (!uid || uid !== data.session?.user?.id) throw new Error("본인 알림 설정만 수정할 수 있습니다.");
  const allowedKeys = [
    "voice_enabled", "push_enabled", "voice_alert_5m", "voice_alert_3m", "voice_alert_1m",
    "voice_alert_30s", "voice_alert_10s", "voice_alert_spawn",
    "push_alert_5m", "push_alert_3m", "push_alert_1m", "push_alert_30s", "push_alert_10s", "push_alert_spawn",
    "push_boss_settings", "push_quiet_hours_enabled", "push_quiet_hours_start", "push_quiet_hours_end", "boss_settings",
    "voice_quiet_hours_enabled", "voice_quiet_hours_start", "voice_quiet_hours_end",
    "timezone", "voice_name"
  ];
  const safe = Object.fromEntries(Object.entries(settings || {}).filter(([key]) => allowedKeys.includes(key)));
  const { error } = await supabase.from("user_alert_settings").upsert({
    ...safe, user_id: uid, updated_at: new Date().toISOString()
  }, { onConflict: "user_id" });
  fail(error);
}

export function watchBosses(callback, onError = console.error) {
  let active = true;
  let stop = null;
  const refresh = async () => {
    try {
      const rows = await getBosses();
      if (active) callback(rows);
    } catch (error) {
      if (active) onError(error);
    }
  };
  stop = supabase.channel("botam-bosses")
    .on("postgres_changes", { event: "*", schema: "public", table: "bosses" }, refresh)
    .subscribe(status => {
      if (status === "SUBSCRIBED") refresh();
      if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") onError(new Error("보스 실시간 연결이 끊겼습니다."));
    });
  return () => { active = false; if (stop) supabase.removeChannel(stop); };
}
export function watchFixedBossSchedule(callback, onError = console.error) {
  return watchTable("fixed_boss_schedule", rows => callback(rows.map(row => ({ ...row, id: String(row.id) }))), onError);
}
export function watchWeeklyLootSchedule(callback, onError = console.error) {
  return watchTable("weekly_loot_schedule", rows => callback(rows.map(row => ({ ...row, spawn_time: normalizeTime(row.spawn_time) }))), onError);
}
export function watchAlertSettings(uid, callback, onError = console.error) {
  return watchTable("user_alert_settings", rows => callback(rows[0] ? { id: uid, ...rows[0] } : null),
    onError, { column: "user_id", value: uid });
}
