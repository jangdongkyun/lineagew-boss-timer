import "./firebase-config.js";
import { bootstrapSupabaseMirrorFromFirebase } from "./supabase-shadow.js";
import {
  firebaseSignIn, firebaseSignOut, watchFirebaseAuth,
  firebaseChangePassword
} from "./firebase-auth.js";
import {
  getProfile, getMainScreenData, getBosses, getCuts, addCut, updateCutTime,
  getFixedBossSchedule, getWeeklyLootSchedule,
  getAlertSettings,
  adminSetBossRespawnMultiplier, adminSetSelectedBossMultipliers,
  adminSaveBossBaseTimes, adminResetAllBossTimes, adminSaveBoss, adminSetBossActive,
  adminSaveWeeklyLootSchedule, adminSaveFixedBossSchedule,
  saveMyProfile, saveMyAlertSettings, watchCuts, watchProfile,
  watchBosses, watchFixedBossSchedule, watchWeeklyLootSchedule,
  watchAlertSettings,

} from "./firebase-data.js";

await window.botamFirebaseReady;

let supabaseBootstrapPromise = null;
function watchAuth(callback, onError = console.error) {
  return watchFirebaseAuth(state => {
    callback(state);
    if (state.user && state.profile?.role === "admin" && !supabaseBootstrapPromise) {
      supabaseBootstrapPromise = bootstrapSupabaseMirrorFromFirebase().catch(error => {
        console.warn("[보탐봇] Firebase 관리자 로그인 후 Supabase 최초 복제에 실패했습니다.", error);
        supabaseBootstrapPromise = null;
      });
    }
  }, onError);
}

const api = {
  signIn: firebaseSignIn,
  signOut: firebaseSignOut,
  watchAuth,
  changePassword: firebaseChangePassword,
  getProfile, getMainScreenData, getBosses, getCuts, addCut, updateCutTime,
  getFixedBossSchedule, getWeeklyLootSchedule,
  getAlertSettings,
  adminSetBossRespawnMultiplier, adminSetSelectedBossMultipliers,
  adminSaveBossBaseTimes, adminResetAllBossTimes,
  adminSaveWeeklyLootSchedule, adminSaveFixedBossSchedule,
  adminSaveBoss, adminSetBossActive,
  saveMyProfile, saveMyAlertSettings, watchCuts, watchProfile,
  watchBosses, watchFixedBossSchedule, watchWeeklyLootSchedule,
  watchAlertSettings,

};
window.botamFirebaseAPI = api;
window.dispatchEvent(new CustomEvent("botam-firebase-api-ready", { detail: api }));
