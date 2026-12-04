import "./firebase-config.js";
import {
  firebaseSignIn, firebaseSignUp, firebaseSignOut, watchFirebaseAuth,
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

const api = {
  signIn: firebaseSignIn,
  signUp: firebaseSignUp,
  signOut: firebaseSignOut,
  watchAuth: watchFirebaseAuth,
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
