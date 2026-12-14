import { createClient } from "npm:@supabase/supabase-js@2.49.8";

const FIREBASE_PROJECT_ID = "lineagew-boss-timer-seoul";
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json"
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: corsHeaders });

function normalizeName(value: unknown) {
  return String(value || "").normalize("NFKC").replace(/\s+/g, "").toLocaleLowerCase("ko-KR");
}

function isoOrNull(value: unknown): string | null {
  if (value == null || value === "") return null;
  let date: Date;
  if (typeof value === "object" && value !== null && "seconds" in value) {
    const stamp = value as { seconds?: number; nanoseconds?: number };
    date = new Date(Number(stamp.seconds || 0) * 1000 + Number(stamp.nanoseconds || 0) / 1e6);
  } else if (typeof value === "object" && value !== null && "toDate" in value && typeof (value as any).toDate === "function") {
    date = (value as any).toDate();
  } else {
    date = new Date(value as string | number);
  }
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function firebaseField(fields: Record<string, any>, key: string) {
  const value = fields?.[key];
  return value?.stringValue ?? value?.integerValue ?? value?.doubleValue ?? null;
}

async function verifyFirebaseAdmin(req: Request) {
  const authorization = req.headers.get("Authorization") || "";
  if (!authorization.startsWith("Bearer ")) throw new Error("Firebase 관리자 로그인이 필요합니다.");
  const token = authorization.slice(7).trim();
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("Firebase 인증 토큰 형식이 올바르지 않습니다.");

  let claims: Record<string, any>;
  try {
    claims = JSON.parse(atob(parts[1].replace(/-/g, "+").replace(/_/g, "/")));
  } catch {
    throw new Error("Firebase 인증 토큰을 확인할 수 없습니다.");
  }
  const uid = String(claims.sub || "");
  if (!uid || claims.aud !== FIREBASE_PROJECT_ID ||
      claims.iss !== `https://securetoken.google.com/${FIREBASE_PROJECT_ID}` ||
      Number(claims.exp || 0) * 1000 <= Date.now()) {
    throw new Error("유효하지 않은 Firebase 인증 토큰입니다.");
  }

  // Firestore validates the Firebase ID token and applies the user's Firestore read rules.
  const profileUrl = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents/profiles/${encodeURIComponent(uid)}`;
  const response = await fetch(profileUrl, { headers: { Authorization: `Bearer ${token}` } });
  if (!response.ok) throw new Error("Firebase 관리자 프로필을 확인하지 못했습니다.");
  const profile = await response.json();
  const role = firebaseField(profile.fields || {}, "role");
  const status = firebaseField(profile.fields || {}, "account_status");
  if (role !== "admin" || status !== "active") throw new Error("관리자만 Supabase 동기화를 실행할 수 있습니다.");
  return uid;
}

function getSupabase() {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("Supabase 서버 환경 설정이 누락되었습니다.");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function syncBosses(supabase: ReturnType<typeof getSupabase>, bosses: any[]) {
  if (!Array.isArray(bosses) || bosses.length > 2000) throw new Error("보스 동기화 자료가 올바르지 않습니다.");
  const { data: mapRows, error: mapError } = await supabase
    .from("botam_firebase_boss_map").select("firebase_boss_id,supabase_boss_id");
  if (mapError) throw mapError;
  const { data: existingRows, error: bossError } = await supabase.from("bosses").select("id,name");
  if (bossError) throw bossError;

  const idMap = new Map((mapRows || []).map((row: any) => [String(row.firebase_boss_id), String(row.supabase_boss_id)]));
  const nameMap = new Map((existingRows || []).map((row: any) => [normalizeName(row.name), String(row.id)]));
  const bossRows: any[] = [];
  const newMaps: any[] = [];

  for (const boss of bosses) {
    const firebaseId = String(boss?.id || "");
    const name = String(boss?.name || "").trim();
    const base = Number(boss?.base_respawn_hours);
    const hours = Number(boss?.respawn_hours);
    const multiplier = Number(boss?.respawn_multiplier || 1);
    if (!firebaseId || !name || !Number.isFinite(hours) || hours <= 0 ||
        !Number.isFinite(multiplier) || multiplier <= 0) continue;

    const supabaseId = idMap.get(firebaseId) || nameMap.get(normalizeName(name)) || crypto.randomUUID();
    const row = {
      id: supabaseId,
      name: name.slice(0, 80),
      aliases: Array.isArray(boss.aliases) ? boss.aliases.map((x: unknown) => String(x).trim()).filter(Boolean).slice(0, 30) : [],
      respawn_hours: hours,
      base_respawn_hours: Number.isFinite(base) && base > 0 ? base : null,
      respawn_multiplier: multiplier,
      initial_spawn_at: isoOrNull(boss.initial_spawn_at),
      timer_reset_at: isoOrNull(boss.timer_reset_at),
      is_active: boss.is_active !== false,
      updated_at: new Date().toISOString()
    };
    bossRows.push(row);
    newMaps.push({ firebase_boss_id: firebaseId, supabase_boss_id: supabaseId, synced_at: new Date().toISOString() });
    idMap.set(firebaseId, supabaseId);
    nameMap.set(normalizeName(name), supabaseId);
  }

  for (let i = 0; i < bossRows.length; i += 200) {
    const { error } = await supabase.from("bosses").upsert(bossRows.slice(i, i + 200), { onConflict: "id" });
    if (error) throw error;
  }
  for (let i = 0; i < newMaps.length; i += 200) {
    const { error } = await supabase.from("botam_firebase_boss_map").upsert(newMaps.slice(i, i + 200), { onConflict: "firebase_boss_id" });
    if (error) throw error;
  }
  return idMap;
}

async function syncBossChanges(supabase: ReturnType<typeof getSupabase>, bosses: any[]) {
  if (!Array.isArray(bosses) || bosses.length > 2000) throw new Error("보스 변경 자료가 올바르지 않습니다.");
  const { data: mapRows, error } = await supabase.from("botam_firebase_boss_map").select("firebase_boss_id,supabase_boss_id");
  if (error) throw error;
  const idMap = new Map((mapRows || []).map((row: any) => [String(row.firebase_boss_id), String(row.supabase_boss_id)]));
  for (const boss of bosses) {
    const firebaseId = String(boss?.id || "");
    const supabaseId = idMap.get(firebaseId);
    if (!firebaseId || !supabaseId) {
      if (boss?.name && boss?.respawn_hours) {
        await syncBosses(supabase, [boss]);
        continue;
      }
      throw new Error("보스 연결 정보가 없습니다. 관리자 초기 동기화를 먼저 실행해 주세요.");
    }
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    for (const key of ["name", "aliases", "respawn_hours", "base_respawn_hours", "respawn_multiplier", "initial_spawn_at", "timer_reset_at", "is_active"]) {
      if (Object.prototype.hasOwnProperty.call(boss, key)) {
        patch[key] = key.endsWith("_at") ? isoOrNull(boss[key]) : boss[key];
      }
    }
    const { error: updateError } = await supabase.from("bosses").update(patch).eq("id", supabaseId);
    if (updateError) throw updateError;
  }
}

async function syncCuts(supabase: ReturnType<typeof getSupabase>, cuts: any[], idMap?: Map<string, string>) {
  if (!Array.isArray(cuts) || cuts.length > 2000) throw new Error("컷 동기화 자료가 올바르지 않습니다.");
  let map = idMap;
  if (!map) {
    const { data, error } = await supabase.from("botam_firebase_boss_map").select("firebase_boss_id,supabase_boss_id");
    if (error) throw error;
    map = new Map((data || []).map((row: any) => [String(row.firebase_boss_id), String(row.supabase_boss_id)]));
  }
  const rows = cuts.flatMap(cut => {
    const firebaseId = String(cut?.boss_id || cut?.id || "");
    const bossId = map!.get(firebaseId);
    const cutAt = isoOrNull(cut?.cut_at);
    if (!bossId || !cutAt) return [];
    return [{
      boss_id: bossId,
      cut_at: cutAt,
      cut_input_at: isoOrNull(cut?.cut_input_at) || cutAt,
      updated_at: isoOrNull(cut?.updated_at) || new Date().toISOString()
    }];
  });
  for (let i = 0; i < rows.length; i += 200) {
    const { error } = await supabase.from("botam_live_cuts").upsert(rows.slice(i, i + 200), { onConflict: "boss_id" });
    if (error) throw error;
  }
}

async function syncFixedSchedule(supabase: ReturnType<typeof getSupabase>, schedule: any[]) {
  if (!Array.isArray(schedule) || schedule.length > 200) throw new Error("고정보스 시간표 자료가 올바르지 않습니다.");
  const { error } = await supabase.from("fixed_boss_schedule").upsert({
    id: 1, schedule, updated_at: new Date().toISOString(), updated_by: null
  }, { onConflict: "id" });
  if (error) throw error;
}

async function syncWeeklySchedule(supabase: ReturnType<typeof getSupabase>, rows: any[]) {
  if (!Array.isArray(rows) || rows.length > 200) throw new Error("주간 시간표 자료가 올바르지 않습니다.");
  const clean = rows.map(row => ({
    day_of_week: Number(row.day_of_week),
    boss_name: String(row.boss_name || "").trim().slice(0, 80),
    spawn_time: String(row.spawn_time || ""),
    sort_order: Number(row.sort_order || 0)
  }));
  for (const row of clean) {
    if (!Number.isInteger(row.day_of_week) || row.day_of_week < 0 || row.day_of_week > 6 ||
        !row.boss_name || !/^(([01]\d|2[0-3]):[0-5]\d|24:00)$/.test(row.spawn_time)) {
      throw new Error("주간 시간표 항목이 올바르지 않습니다.");
    }
  }
  const { error: deleteError } = await supabase.from("weekly_loot_schedule").delete().neq("id", "00000000-0000-0000-0000-000000000000");
  if (deleteError) throw deleteError;
  if (clean.length) {
    const { error: insertError } = await supabase.from("weekly_loot_schedule").insert(clean);
    if (insertError) throw insertError;
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ ok: false, error: "POST 요청만 허용됩니다." }, 405);

  try {
    const body = await req.json();
    const action = String(body?.action || "");
    const supabase = getSupabase();

    if (action === "cut") {
      const firebaseBossId = String(body?.bossId || "");
      const cutAt = isoOrNull(body?.cutAt);
      const cutInputAt = isoOrNull(body?.cutInputAt) || new Date().toISOString();
      if (!firebaseBossId || !cutAt || new Date(cutAt).getTime() > Date.now()) {
        return json({ ok: false, error: "보스 ID 또는 과거 컷 시각을 확인해 주세요." }, 400);
      }
      const { data: mapping, error: mapError } = await supabase
        .from("botam_firebase_boss_map").select("supabase_boss_id").eq("firebase_boss_id", firebaseBossId).maybeSingle();
      if (mapError) throw mapError;
      if (!mapping?.supabase_boss_id) return json({ ok: false, error: "보스 연결 정보가 아직 준비되지 않았습니다." }, 409);
      const { data: mappedBoss, error: bossError } = await supabase
        .from("bosses").select("is_active").eq("id", mapping.supabase_boss_id).maybeSingle();
      if (bossError) throw bossError;
      if (!mappedBoss || mappedBoss.is_active !== true) {
        return json({ ok: false, error: "비활성 보스에는 컷을 복제할 수 없습니다." }, 409);
      }
      const { error } = await supabase.from("botam_live_cuts").upsert({
        boss_id: mapping.supabase_boss_id, cut_at: cutAt, cut_input_at: cutInputAt, updated_at: new Date().toISOString()
      }, { onConflict: "boss_id" });
      if (error) throw error;
      return json({ ok: true, mirrored: "cut" });
    }

    await verifyFirebaseAdmin(req);

    if (action === "admin_snapshot") {
      const bosses = Array.isArray(body.bosses) ? body.bosses : [];
      const cuts = Array.isArray(body.cuts) ? body.cuts : [];
      const idMap = await syncBosses(supabase, bosses);
      await syncCuts(supabase, cuts, idMap);
      await syncFixedSchedule(supabase, Array.isArray(body.fixedSchedule) ? body.fixedSchedule : []);
      await syncWeeklySchedule(supabase, Array.isArray(body.weeklySchedule) ? body.weeklySchedule : []);
      return json({ ok: true, mirrored: { bosses: bosses.length, cuts: cuts.length } });
    }
    if (action === "admin_bosses") {
      await syncBossChanges(supabase, Array.isArray(body.bosses) ? body.bosses : []);
      return json({ ok: true, mirrored: "bosses" });
    }
    if (action === "admin_fixed_schedule") {
      await syncFixedSchedule(supabase, Array.isArray(body.schedule) ? body.schedule : []);
      return json({ ok: true, mirrored: "fixed_schedule" });
    }
    if (action === "admin_weekly_schedule") {
      await syncWeeklySchedule(supabase, Array.isArray(body.rows) ? body.rows : []);
      return json({ ok: true, mirrored: "weekly_schedule" });
    }
    return json({ ok: false, error: "지원하지 않는 동기화 작업입니다." }, 400);
  } catch (error) {
    console.error("[botam-firebase-shadow-sync]", error);
    return json({ ok: false, error: error instanceof Error ? error.message : "Supabase 동기화에 실패했습니다." }, 500);
  }
});
