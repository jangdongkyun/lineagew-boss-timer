import "./firebase-config.js";
import {
  firebaseSignIn, firebaseSignUp, firebaseSignOut, watchFirebaseAuth,
  firebaseChangePassword, submitFirebaseAccountRecovery,
  reviewFirebaseAccountRecovery, completeFirebaseAccountRecovery
} from "./firebase-auth.js";
import {
  getProfile, getMainScreenData, getBosses, getCuts, addCut, updateCutTime, cancelOwnCut, rollbackCut,
  getServerHistory, getFixedBossSchedule, getWeeklyLootSchedule,
  getAlertSettings, getMembers, getPresence, getParticipationSummary,
  getMemberAccessRequests, getAccountRecoveryRequests, watchMemberAccessRequests, watchAccountRecoveryRequests, getMemberActivity,
  adminSetBossRespawnMultiplier, adminSetSelectedBossMultipliers,
  adminSaveBossBaseTimes, adminResetAllBossTimes, adminSetMemberStatus, adminSaveBoss, adminSetBossActive,
  adminSaveWeeklyLootSchedule, adminSaveFixedBossSchedule, adminSetMemberAccessStatus,
  saveMyProfile, saveMyAlertSettings, watchCuts, watchProfile, watchMembers,
  watchPresence, watchBosses, watchFixedBossSchedule, watchWeeklyLootSchedule,
  watchAlertSettings, watchServerHistory, saveMyPresence,
  watchParticipationSummary, watchMemberActivity,
  registerGameChatDevice, saveGameChatNicknameMapping, getGameChatBridgeData
} from "./firebase-data.js";

await window.botamFirebaseReady;

const api = {
  signIn: firebaseSignIn,
  signUp: firebaseSignUp,
  signOut: firebaseSignOut,
  watchAuth: watchFirebaseAuth,
  changePassword: firebaseChangePassword,
  submitAccountRecovery: submitFirebaseAccountRecovery,
  reviewAccountRecovery: reviewFirebaseAccountRecovery,
  completeAccountRecovery: completeFirebaseAccountRecovery,
  getProfile, getMainScreenData, getBosses, getCuts, addCut, updateCutTime, cancelOwnCut, rollbackCut,
  getServerHistory, getFixedBossSchedule, getWeeklyLootSchedule,
  getAlertSettings, getMembers, getPresence, getParticipationSummary,
  getMemberAccessRequests, getAccountRecoveryRequests, watchMemberAccessRequests, watchAccountRecoveryRequests, getMemberActivity,
  adminSetBossRespawnMultiplier, adminSetSelectedBossMultipliers,
  adminSaveBossBaseTimes, adminResetAllBossTimes, adminSetMemberStatus,
  adminSaveWeeklyLootSchedule, adminSaveFixedBossSchedule, adminSetMemberAccessStatus,
  adminSaveBoss, adminSetBossActive,
  saveMyProfile, saveMyAlertSettings, watchCuts, watchProfile, watchMembers,
  watchPresence, watchBosses, watchFixedBossSchedule, watchWeeklyLootSchedule,
  watchAlertSettings, watchServerHistory, saveMyPresence,
  watchParticipationSummary, watchMemberActivity,
  registerGameChatDevice, saveGameChatNicknameMapping, getGameChatBridgeData
};
window.botamFirebaseAPI = api;
window.dispatchEvent(new CustomEvent("botam-firebase-api-ready", { detail: api }));
