// One-way, low-frequency mirror: Firebase remains primary; Supabase stays warm for failover.
import { supabase } from "./supabase-config.js";
import { firebaseApp } from "./firebase-config.js";
import { getFirestore, collection, getDocs } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";

const db = getFirestore(firebaseApp);
function toIso(value) {
  if (!value) return null;
  const date = typeof value.toDate === "function" ? value.toDate() : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}
function check(error) { if (error) throw new Error(error.message || "Supabase mirror failed"); }

export async function mirrorAdminSignIn(email, password) {
  const { data, error } = await supabase.auth.signInWithPassword({
    email: String(email || "").trim(), password
  });
  check(error);
  const { data: profile, error: profileError } = await supabase.from("profiles")
    .select("role,account_status").eq("id", data.user.id).maybeSingle();
  check(profileError);
  if (!profile || profile.role !== "admin" || profile.account_status !== "active") {
    await supabase.auth.signOut();
    throw new Error("Supabase 대체 서버의 관리자 계정 권한을 확인할 수 없습니다.");
  }
  return true;
}

export async function mirrorAdminSignOut() {
  const { error } = await supabase.auth.signOut();
  check(error);
}

export async function mirrorFirebaseCut(firebaseBossId, cutAt) {
  const { error } = await supabase.rpc("botam_mirror_firebase_cut", {
    p_firebase_boss_id: String(firebaseBossId || ""),
    p_cut_at: new Date(cutAt).toISOString()
  });
  check(error);
}

export async function mirrorFirebaseBosses() {
  const snapshot = await getDocs(collection(db, "bosses"));
  const rows = snapshot.docs.map(docSnap => {
    const row = docSnap.data();
    return {
      firebase_boss_id: docSnap.id,
      name: String(row.name || "").trim(),
      aliases: Array.isArray(row.aliases) ? row.aliases : [],
      respawn_hours: Number(row.respawn_hours),
      base_respawn_hours: row.base_respawn_hours == null ? null : Number(row.base_respawn_hours),
      respawn_multiplier: Number(row.respawn_multiplier || 1),
      initial_spawn_at: toIso(row.initial_spawn_at),
      timer_reset_at: toIso(row.timer_reset_at),
      is_active: row.is_active !== false
    };
  });
  if (rows.some(row => !row.name || !Number.isFinite(row.respawn_hours) || row.respawn_hours <= 0)) {
    throw new Error("Firebase 보스 설정에 잘못된 항목이 있어 동기화를 중단했습니다.");
  }
  const { data, error } = await supabase.rpc("botam_sync_firebase_bosses", { p_bosses: rows });
  check(error);
  return Number(data || 0);
}

export async function mirrorFirebaseSchedules() {
  const [fixedSnapshot, weeklySnapshot] = await Promise.all([
    getDocs(collection(db, "fixed_boss_schedule")),
    getDocs(collection(db, "weekly_loot_schedule"))
  ]);
  const fixedDoc = fixedSnapshot.docs.find(item => item.id === "1") || fixedSnapshot.docs[0];
  const fixedSchedule = Array.isArray(fixedDoc?.data()?.schedule) ? fixedDoc.data().schedule : [];
  const { error: fixedError } = await supabase.rpc("botam_sync_fixed_schedule", {
    p_schedule: fixedSchedule
  });
  check(fixedError);

  const weekly = weeklySnapshot.docs.map(item => {
    const row = item.data();
    return {
      day_of_week: Number(row.day_of_week),
      boss_name: String(row.boss_name || "").trim(),
      spawn_time: String(row.spawn_time || "").slice(0, 5),
      sort_order: Number(row.sort_order || 0)
    };
  });
  const { error: weeklyError } = await supabase.rpc("botam_replace_weekly_loot_schedule", {
    p_rows: weekly
  });
  check(weeklyError);
  return { fixed: fixedSchedule.length, weekly: weekly.length };
}

export async function mirrorFirebaseCutsSnapshot() {
  const snapshot = await getDocs(collection(db, "cut_records"));
  const rows = snapshot.docs
    .map(item => ({ id: item.id, ...item.data() }))
    .filter(row => row.boss_id && row.id === String(row.boss_id) && toIso(row.cut_at))
    .map(row => ({
      firebase_boss_id: String(row.boss_id),
      cut_at: toIso(row.cut_at),
      cut_input_at: toIso(row.cut_input_at || row.updated_at || row.cut_at)
    }));
  const { data, error } = await supabase.rpc("botam_replace_live_cuts", { p_cuts: rows });
  check(error);
  return Number(data || 0);
}

export async function mirrorAllFirebaseCore() {
  const bossCount = await mirrorFirebaseBosses();
  const cutCount = await mirrorFirebaseCutsSnapshot();
  const schedules = await mirrorFirebaseSchedules();
  return { bossCount, cutCount, ...schedules };
}
