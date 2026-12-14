import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.8";
import { collection, doc, getDocs } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";

const SUPABASE_URL = "https://jswekbrsjkylrwhgvvre.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_s4gO0UlJvICe6eQSzFA9MQ_RWxo02po";
const FUNCTION_NAME = "botam-firebase-shadow-sync";
const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false }
});

async function invokeShadow(body, admin = false) {
  const headers = {};
  if (admin) {
    const user = window.botamFirebase?.auth?.currentUser;
    if (!user) throw new Error("Supabase 동기화에는 Firebase 관리자 로그인이 필요합니다.");
    headers.Authorization = `Bearer ${await user.getIdToken()}`;
  }
  const { data, error } = await supabase.functions.invoke(FUNCTION_NAME, { body, headers });
  if (error) throw error;
  if (!data?.ok) throw new Error(data?.error || "Supabase 복제에 실패했습니다.");
  return data;
}

// Public cut registration is mirrored after Firebase has already accepted the write.
// A failed mirror never rolls back or blocks the primary Firebase record.
export async function mirrorCutToSupabase({ bossId, cutAt, cutInputAt }) {
  return invokeShadow({ action: "cut", bossId, cutAt, cutInputAt });
}

export async function mirrorBossChangesToSupabase(bosses) {
  if (!Array.isArray(bosses) || !bosses.length) return;
  return invokeShadow({ action: "admin_bosses", bosses }, true);
}

export async function mirrorFixedScheduleToSupabase(schedule) {
  return invokeShadow({ action: "admin_fixed_schedule", schedule }, true);
}

export async function mirrorWeeklyScheduleToSupabase(rows) {
  return invokeShadow({ action: "admin_weekly_schedule", rows }, true);
}

// One-time admin bootstrap: populate the existing Supabase mirror from Firebase.
// This is event-driven on admin sign-in, not a recurring poll.
export async function bootstrapSupabaseMirrorFromFirebase() {
  const user = window.botamFirebase?.auth?.currentUser;
  const db = window.botamFirebase?.db;
  if (!user || !db) return { skipped: true };

  const [bossSnap, cutSnap, fixedSnap, weeklySnap] = await Promise.all([
    getDocs(collection(db, "bosses")),
    getDocs(collection(db, "cut_records")),
    getDocs(collection(db, "fixed_boss_schedule")),
    getDocs(collection(db, "weekly_loot_schedule"))
  ]);

  const bosses = bossSnap.docs.map(item => ({ id: item.id, ...item.data() }));
  const cuts = cutSnap.docs
    .filter(item => item.id === String(item.data().boss_id || ""))
    .map(item => ({ id: item.id, ...item.data() }));
  const fixed = fixedSnap.docs.find(item => item.id === "1");
  const fixedSchedule = Array.isArray(fixed?.data()?.schedule) ? fixed.data().schedule : [];
  const weeklySchedule = weeklySnap.docs.map(item => ({ id: item.id, ...item.data() }));

  return invokeShadow({
    action: "admin_snapshot",
    bosses,
    cuts,
    fixedSchedule,
    weeklySchedule
  }, true);
}
