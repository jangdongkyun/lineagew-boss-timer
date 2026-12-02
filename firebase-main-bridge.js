import "./firebase-config.js?v=20261202-stability2";
import {
  firebaseSignIn, firebaseSignUp, firebaseSignOut, watchFirebaseAuth,
  firebaseChangePassword
} from "./firebase-auth.js?v=20261202-stability2";
import {
  getProfile, getMainScreenData, getBosses, getCuts, addCut, updateCutTime, cancelOwnCut, rollbackCut,
  getServerHistory, getFixedBossSchedule, getWeeklyLootSchedule,
  getAlertSettings, getMembers, getParticipationSummary,
  getAccountRecoveryRequests, getMemberActivity,
  adminSetBossRespawnMultiplier, adminSetSelectedBossMultipliers,
  adminSaveBossBaseTimes, adminResetAllBossTimes, adminSetMemberStatus, adminSaveBoss, adminSetBossActive,
  adminSaveWeeklyLootSchedule, adminSaveFixedBossSchedule,
  saveMyProfile, saveMyAlertSettings, watchCuts, watchProfile, watchMembers,
  watchBosses, watchFixedBossSchedule, watchWeeklyLootSchedule,
  watchAlertSettings, watchServerHistory,
  watchParticipationSummary
} from "./firebase-data.js?v=20261202-stability2";

await window.botamFirebaseReady;

const api = {
  signIn: firebaseSignIn,
  signUp: firebaseSignUp,
  signOut: firebaseSignOut,
  watchAuth: watchFirebaseAuth,
  changePassword: firebaseChangePassword,
  getProfile, getMainScreenData, getBosses, getCuts, addCut, updateCutTime, cancelOwnCut, rollbackCut,
  getServerHistory, getFixedBossSchedule, getWeeklyLootSchedule,
  getAlertSettings, getMembers, getParticipationSummary,
  getAccountRecoveryRequests, getMemberActivity,
  adminSetBossRespawnMultiplier, adminSetSelectedBossMultipliers,
  adminSaveBossBaseTimes, adminResetAllBossTimes, adminSetMemberStatus,
  adminSaveWeeklyLootSchedule, adminSaveFixedBossSchedule,
  adminSaveBoss, adminSetBossActive,
  saveMyProfile, saveMyAlertSettings, watchCuts, watchProfile, watchMembers,
  watchBosses, watchFixedBossSchedule, watchWeeklyLootSchedule,
  watchAlertSettings, watchServerHistory,
  watchParticipationSummary
};
window.botamFirebaseAPI = api;
window.dispatchEvent(new CustomEvent("botam-firebase-api-ready", { detail: api }));
