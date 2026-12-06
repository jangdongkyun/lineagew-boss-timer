import { supabase } from "./supabase-config.js";
import {
  supabaseSignIn, supabaseSignOut, watchSupabaseAuth, supabaseChangePassword
} from "./supabase-auth.js";
import {
  getProfile, getMainScreenData, getBosses, getCuts, addCut, updateCutTime,
  getFixedBossSchedule, getWeeklyLootSchedule, getAlertSettings,
  adminSetBossRespawnMultiplier, adminSetSelectedBossMultipliers,
  adminSaveBossBaseTimes, adminResetAllBossTimes, adminSaveBoss, adminSetBossActive,
  adminSaveWeeklyLootSchedule, adminSaveFixedBossSchedule, saveMyProfile,
  saveMyAlertSettings, watchCuts, watchProfile, watchBosses,
  watchFixedBossSchedule, watchWeeklyLootSchedule, watchAlertSettings
} from "./supabase-data.js";

const api = {
  signIn: supabaseSignIn,
  signOut: supabaseSignOut,
  watchAuth: watchSupabaseAuth,
  changePassword: supabaseChangePassword,
  getProfile, getMainScreenData, getBosses, getCuts, addCut, updateCutTime,
  getFixedBossSchedule, getWeeklyLootSchedule, getAlertSettings,
  adminSetBossRespawnMultiplier, adminSetSelectedBossMultipliers,
  adminSaveBossBaseTimes, adminResetAllBossTimes, adminSaveBoss, adminSetBossActive,
  adminSaveWeeklyLootSchedule, adminSaveFixedBossSchedule, saveMyProfile,
  saveMyAlertSettings, watchCuts, watchProfile, watchBosses,
  watchFixedBossSchedule, watchWeeklyLootSchedule, watchAlertSettings
};
window.botamFirebaseAPI = api;
window.botamSupabaseAPI = api;
window.dispatchEvent(new CustomEvent("botam-firebase-api-ready", { detail: api }));
window.dispatchEvent(new CustomEvent("botam-supabase-api-ready", { detail: api }));
console.info("[보탐봇] Supabase 대체 백엔드 API 준비 완료", supabase.supabaseUrl);
