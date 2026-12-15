import "./firebase-config.js";
import {
  firebaseSignIn, firebaseSignOut, watchFirebaseAuth, firebaseChangePassword
} from "./firebase-auth.js";
import {
  getProfile, getMainScreenData, getBosses, getCuts, addCut, updateCutTime,
  getFixedBossSchedule, getWeeklyLootSchedule, getAlertSettings,
  adminSetBossRespawnMultiplier, adminSetSelectedBossMultipliers,
  adminSaveBossBaseTimes, adminResetAllBossTimes, adminSaveBoss, adminSetBossActive,
  adminSaveWeeklyLootSchedule, adminSaveFixedBossSchedule,
  saveMyProfile, saveMyAlertSettings, watchCuts, watchProfile,
  watchBosses, watchFixedBossSchedule, watchWeeklyLootSchedule, watchAlertSettings,
  getVapidPublicKey, registerAdminPushDevice, disableAdminPushDevice, testAdminPushDevice
} from "./supabase-data.js";

await window.botamFirebaseReady;

const api = {
  signIn: firebaseSignIn,
  signOut: firebaseSignOut,
  watchAuth: watchFirebaseAuth,
  changePassword: firebaseChangePassword,
  getProfile, getMainScreenData, getBosses, getCuts, addCut, updateCutTime,
  getFixedBossSchedule, getWeeklyLootSchedule, getAlertSettings,
  adminSetBossRespawnMultiplier, adminSetSelectedBossMultipliers,
  adminSaveBossBaseTimes, adminResetAllBossTimes,
  adminSaveWeeklyLootSchedule, adminSaveFixedBossSchedule,
  adminSaveBoss, adminSetBossActive,
  saveMyProfile, saveMyAlertSettings, watchCuts, watchProfile,
  watchBosses, watchFixedBossSchedule, watchWeeklyLootSchedule, watchAlertSettings,
  getVapidPublicKey, registerAdminPushDevice, disableAdminPushDevice, testAdminPushDevice
};
window.botamFirebaseAPI = api;
window.dispatchEvent(new CustomEvent("botam-firebase-api-ready", { detail: api }));
