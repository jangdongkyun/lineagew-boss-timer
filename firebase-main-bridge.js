import "./firebase-config.js";
import { enableAppPush, disableAppPush } from "./firebase-messaging.js";
import {
  firebaseSignIn, firebaseSignUp, firebaseSignOut, watchFirebaseAuth,
  firebaseChangePassword
} from "./firebase-auth.js";
import {
  getProfile, getMainScreenData, getBosses, getCuts, addCut, updateCutTime, cancelOwnCut, rollbackCut,
  getServerHistory, getFixedBossSchedule, getWeeklyLootSchedule,
  getAlertSettings, getMembers, getPresence, getParticipationSummary,
  getMemberAccessRequests, getAccountRecoveryRequests, getMemberActivity,
  adminSetBossRespawnMultiplier, adminSetSelectedBossMultipliers,
  adminSaveBossBaseTimes, adminResetAllBossTimes, adminSetMemberStatus, adminSaveBoss, adminSetBossActive,
  adminSaveWeeklyLootSchedule, adminSaveFixedBossSchedule, adminSetMemberAccessStatus,
  saveMyProfile, saveMyAlertSettings, watchCuts, watchProfile, watchMembers,
  watchPresence, watchBosses, watchFixedBossSchedule, watchWeeklyLootSchedule,
  watchAlertSettings, watchServerHistory, saveMyPresence,
  watchParticipationSummary
} from "./firebase-data.js";

await window.botamFirebaseReady;

const api = {
  signIn: firebaseSignIn,
  signUp: firebaseSignUp,
  signOut: firebaseSignOut,
  watchAuth: watchFirebaseAuth,
  changePassword: firebaseChangePassword,
  enableAppPush, disableAppPush,
  getProfile, getMainScreenData, getBosses, getCuts, addCut, updateCutTime, cancelOwnCut, rollbackCut,
  getServerHistory, getFixedBossSchedule, getWeeklyLootSchedule,
  getAlertSettings, getMembers, getPresence, getParticipationSummary,
  getMemberAccessRequests, getAccountRecoveryRequests, getMemberActivity,
  adminSetBossRespawnMultiplier, adminSetSelectedBossMultipliers,
  adminSaveBossBaseTimes, adminResetAllBossTimes, adminSetMemberStatus,
  adminSaveWeeklyLootSchedule, adminSaveFixedBossSchedule, adminSetMemberAccessStatus,
  adminSaveBoss, adminSetBossActive,
  saveMyProfile, saveMyAlertSettings, watchCuts, watchProfile, watchMembers,
  watchPresence, watchBosses, watchFixedBossSchedule, watchWeeklyLootSchedule,
  watchAlertSettings, watchServerHistory, saveMyPresence,
  watchParticipationSummary
};
window.botamFirebaseAPI = api;
window.dispatchEvent(new CustomEvent("botam-firebase-api-ready", { detail: api }));
