import "./firebase-config.js";
import {
  firebaseSignIn, firebaseSignUp, firebaseSignOut, watchFirebaseAuth,
  firebaseChangePassword
} from "./firebase-auth.js";
import {
  getProfile, getMainScreenData, getBosses, getCuts, addCut, updateCutTime, cancelOwnCut, rollbackCut,
  getFixedBossSchedule, getWeeklyLootSchedule,
  getAlertSettings, getMembers,
  getMemberAccessRequests, getAccountRecoveryRequests,
  adminSetBossRespawnMultiplier, adminSetSelectedBossMultipliers,
  adminSaveBossBaseTimes, adminResetAllBossTimes, adminSetMemberStatus, adminSaveBoss, adminSetBossActive,
  adminSaveWeeklyLootSchedule, adminSaveFixedBossSchedule, adminSetMemberAccessStatus,
  saveMyProfile, saveMyAlertSettings, watchCuts, watchProfile, watchMembers,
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
  getProfile, getMainScreenData, getBosses, getCuts, addCut, updateCutTime, cancelOwnCut, rollbackCut,
  getFixedBossSchedule, getWeeklyLootSchedule,
  getAlertSettings, getMembers,
  getMemberAccessRequests, getAccountRecoveryRequests,
  adminSetBossRespawnMultiplier, adminSetSelectedBossMultipliers,
  adminSaveBossBaseTimes, adminResetAllBossTimes, adminSetMemberStatus,
  adminSaveWeeklyLootSchedule, adminSaveFixedBossSchedule, adminSetMemberAccessStatus,
  adminSaveBoss, adminSetBossActive,
  saveMyProfile, saveMyAlertSettings, watchCuts, watchProfile, watchMembers,
  watchBosses, watchFixedBossSchedule, watchWeeklyLootSchedule,
  watchAlertSettings,

};
window.botamFirebaseAPI = api;
window.dispatchEvent(new CustomEvent("botam-firebase-api-ready", { detail: api }));
