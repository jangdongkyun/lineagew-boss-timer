const { onCall, onRequest, HttpsError } = require("firebase-functions/v2/https");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { getAuth } = require("firebase-admin/auth");
const { getMessaging } = require("firebase-admin/messaging");
const { getFunctions } = require("firebase-admin/functions");
const { onTaskDispatched } = require("firebase-functions/tasks");
const crypto = require("node:crypto");

initializeApp();
const db = getFirestore();

function requireServerId(value) {
  const n = Number(value);
  if (![1, 2, 3].includes(n)) throw new HttpsError("invalid-argument", "서버 번호가 올바르지 않습니다.");
  return n;
}
exports.getPublicMemberActivity = onCall({ region: "asia-northeast3" }, async request => {
  if (!request.auth) throw new HttpsError("unauthenticated", "로그인이 필요합니다.");
  await requireActiveUser(request.auth.uid);
  const limit = Math.max(1, Math.min(5000, Number(request.data?.limit) || 200));
  const snap = await db.collection("member_activity_log").orderBy("cut_at", "desc").limit(limit).get();
  return snap.docs.map(d => {
    const row = d.data();
    return {
      id: d.id,
      user_id: String(row.user_id || ""),
      nickname: String(row.nickname || "혈맹원").slice(0, 24),
      server_id: Number(row.server_id || 0),
      cut_at: row.cut_at || null
    };
  }).filter(row => [1, 2, 3].includes(row.server_id) && row.user_id && row.cut_at);
});

exports.getPublicMembers = onCall({ region: "asia-northeast3" }, async request => {
  if (!request.auth) throw new HttpsError("unauthenticated", "로그인이 필요합니다.");
  const { data: requester } = await requireActiveUser(request.auth.uid);
  const isAdmin = requester.role === "admin";
  const snap = await db.collection("profiles").get();
  const publicFields = ["nickname", "role", "account_status", "created_at", "last_server_id", "character_class", "class_name"];
  return snap.docs
    .filter(d => isAdmin || d.data().account_status === "active")
    .map(d => {
      const data = d.data();
      const safe = { id: d.id };
      for (const key of publicFields) if (data[key] !== undefined) safe[key] = data[key];
      return safe;
    })
    .sort((a,b)=>String(a.created_at||"").localeCompare(String(b.created_at||"")));
});

async function requireActiveUser(uid) {
  const ref = db.collection("profiles").doc(uid);
  const snap = await ref.get();
  if (!snap.exists || snap.data().account_status !== "active") {
    throw new HttpsError("permission-denied", "승인된 혈맹원만 사용할 수 있습니다.");
  }
  return { ref, data: snap.data() };
}
function timestampMillis(value) {
  if (value && typeof value.toDate === "function") return value.toDate().getTime();
  const parsed = new Date(value || 0).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
}

const FIELD_PUSH_OFFSETS = [
  { ms: 5 * 60 * 1000, field: "push_alert_5m", label: "5분 후 출현 예정" },
  { ms: 3 * 60 * 1000, field: "push_alert_3m", label: "3분 후 출현 예정" },
  { ms: 60 * 1000, field: "push_alert_1m", label: "1분 후 출현 예정" },
  { ms: 30 * 1000, field: "push_alert_30s", label: "30초 후 출현 예정" },
  { ms: 10 * 1000, field: "push_alert_10s", label: "10초 후 출현 예정" },
  { ms: 0, field: "push_alert_spawn", label: "보스 출현 시간입니다." }
];

async function enqueueBossPushTasks({ recordId, bossId, serverId, cutAt, boss }) {
  const hours = Number(boss.respawn_hours);
  if (!Number.isFinite(hours) || hours <= 0) return;
  const spawnAt = new Date(new Date(cutAt).getTime() + hours * 60 * 60 * 1000);
  if (!Number.isFinite(spawnAt.getTime())) return;
  const queue = getFunctions().taskQueue("dispatchBossPush");
  const tasks = FIELD_PUSH_OFFSETS
    .map(offset => ({ ...offset, at: new Date(spawnAt.getTime() - offset.ms) }))
    .filter(item => item.at.getTime() > Date.now() + 5000 && item.at.getTime() <= Date.now() + 30 * 24 * 60 * 60 * 1000);
  await Promise.all(tasks.map(item => queue.enqueue({
    recordId, bossId: String(bossId), serverId: Number(serverId),
    cutAt: new Date(cutAt).toISOString(), expectedSpawnAt: spawnAt.toISOString(),
    offsetMs: item.ms, settingField: item.field, message: item.label
  }, { scheduleDelaySeconds: Math.max(1, Math.ceil((item.at.getTime() - Date.now()) / 1000)), dispatchDeadlineSeconds: 60 })));
}

function isInPushQuietHours(settings) {
  if (!settings.push_quiet_hours_enabled) return false;
  const now = new Date().toLocaleTimeString("en-GB", {
    timeZone: "Asia/Seoul", hour: "2-digit", minute: "2-digit", hour12: false
  });
  const start = String(settings.push_quiet_hours_start || "22:00").slice(0, 5);
  const end = String(settings.push_quiet_hours_end || "08:00").slice(0, 5);
  if (start === end) return true;
  return start < end ? now >= start && now < end : now >= start || now < end;
}

exports.dispatchBossPush = onTaskDispatched({
  region: "asia-northeast3",
  retryConfig: { maxAttempts: 5, minBackoffSeconds: 30, maxBackoffSeconds: 300 },
  rateLimits: { maxConcurrentDispatches: 10 }
}, async request => {
  const task = request.data || {};
  const recordId = String(task.recordId || "");
  const bossId = String(task.bossId || "");
  const serverId = Number(task.serverId);
  const offsetMs = Number(task.offsetMs);
  if (!recordId || !bossId || ![1, 2, 3].includes(serverId) ||
      !FIELD_PUSH_OFFSETS.some(x => x.ms === offsetMs)) return;

  const recordRef = db.collection("cut_records").doc(recordId);
  const [recordSnap, bossSnap] = await Promise.all([
    recordRef.get(), db.collection("bosses").doc(bossId).get()
  ]);
  if (!recordSnap.exists || !bossSnap.exists) return;
  const record = recordSnap.data();
  if (record.pending_delete_at || Number(record.server_id) !== serverId ||
      String(record.boss_id) !== bossId ||
      new Date(record.cut_at).toISOString() !== String(task.cutAt) ||
      !Number.isFinite(Number(bossSnap.data().respawn_hours))) return;

  const actualSpawn = new Date(new Date(record.cut_at).getTime() +
    Number(bossSnap.data().respawn_hours) * 60 * 60 * 1000);
  if (actualSpawn.toISOString() !== String(task.expectedSpawnAt)) return;

  const settingsSnap = await db.collection("user_alert_settings").where("push_enabled", "==", true).get();
  if (settingsSnap.empty) return;
  const bossName = String(bossSnap.data().name || bossSnap.data().boss_name || "보스");
  const tokens = [];
  for (const settingDoc of settingsSnap.docs) {
    const settings = settingDoc.data();
    if (settings[task.settingField] !== true) continue;
    const bossSettings = settings.push_boss_settings || {};
    if (bossSettings[bossId] === false || isInPushQuietHours(settings)) continue;
    const uid = String(settings.user_id || settingDoc.id);
    const profileSnap = await db.collection("profiles").doc(uid).get();
    if (!profileSnap.exists || profileSnap.data().account_status !== "active" ||
        Number(profileSnap.data().last_server_id) !== serverId) continue;
    const tokenSnap = await db.collection("push_tokens").where("user_id", "==", uid).get();
    tokenSnap.docs.forEach(doc => {
      const token = String(doc.data().token || "");
      if (token) tokens.push({ token, ref: doc.ref });
    });
  }
  if (!tokens.length) return;

  const unique = [...new Map(tokens.map(x => [x.token, x])).values()];
  for (let i = 0; i < unique.length; i += 500) {
    const batch = unique.slice(i, i + 500);
    const result = await getMessaging().sendEachForMulticast({
      tokens: batch.map(x => x.token),
      data: {
        title: bossName + " 보스 알림",
        body: String(task.message || "보스 출현 예정입니다."),
        tag: "botam-" + recordId + "-" + offsetMs,
        url: "https://botam-lineagew-staging.web.app/"
      },
      webpush: { headers: { Urgency: "high" } }
    });
    const invalid = [];
    result.responses.forEach((response, index) => {
      if (!response.success && [
        "messaging/registration-token-not-registered",
        "messaging/invalid-registration-token"
      ].includes(response.error?.code)) invalid.push(batch[index].ref.delete());
    });
    if (invalid.length) await Promise.all(invalid);
  }
});


const SCHEDULE_PUSH_OFFSETS = [
  { ms: 300000, field: "push_alert_5m", text: "5분 전" },
  { ms: 60000, field: "push_alert_1m", text: "1분 전" },
  { ms: 0, field: "push_alert_spawn", text: "출현 시각" }
];
function nextWeekdayDate(day, time, from = new Date()) {
  const parts = String(time || "").split(":").map(Number);
  let hour = parts[0], minute = parts[1], targetDay = Number(day);
  if (hour === 24) { hour = 0; targetDay = (targetDay + 1) % 7; }
  const now = new Date(from), result = new Date(from);
  result.setSeconds(0,0); result.setHours(hour,minute,0,0);
  result.setDate(result.getDate() + (targetDay - result.getDay() + 7) % 7);
  if (result.getTime() <= now.getTime() + 5000) result.setDate(result.getDate() + 7);
  return result;
}
async function enqueueSchedulePushOccurrence(data, occurrence) {
  const at = new Date(occurrence.getTime() - Number(data.offsetMs || 0));
  if (at.getTime() <= Date.now() + 5000) return;
  await getFunctions().taskQueue("dispatchSchedulePush").enqueue(
    { ...data, occurrenceAt: occurrence.toISOString() },
    { scheduleDelaySeconds: Math.max(1, Math.ceil((at.getTime() - Date.now()) / 1000)), dispatchDeadlineSeconds: 60 }
  );
}
async function enqueueWeeklyLootPushes() {
  const snap = await db.collection("weekly_loot_schedule").get();
  for (const doc of snap.docs) {
    const row=doc.data(), day=Number(row.day_of_week), time=String(row.spawn_time||"");
    if (!Number.isInteger(day) || !/^(([01]\d|2[0-3]):[0-5]\d|24:00)$/.test(time)) continue;
    const occurrence=nextWeekdayDate(day,time);
    for (const offset of SCHEDULE_PUSH_OFFSETS) await enqueueSchedulePushOccurrence({
      kind:"weekly",entryId:doc.id,day,time,bossName:String(row.boss_name||""),
      offsetMs:offset.ms,settingField:offset.field,label:offset.text
    },occurrence);
  }
}
async function enqueueFixedBossPushes() {
  const snap=await db.collection("fixed_boss_schedule").doc("1").get();
  if(!snap.exists)return;
  const rows=Array.isArray(snap.data().schedule)?snap.data().schedule:[];
  for(let rowIndex=0;rowIndex<rows.length;rowIndex++){
    const row=rows[rowIndex]||{},time=String(row.time||"");
    if(!/^(([01]\d|2[0-3]):[0-5]\d|24:00)$/.test(time))continue;
    for(let dayIndex=0;dayIndex<7;dayIndex++){
      const names=String(row.days?.[dayIndex]||"").split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
      for(const bossName of names){
        const occurrence=nextWeekdayDate((dayIndex+1)%7,time);
        for(const offset of SCHEDULE_PUSH_OFFSETS) await enqueueSchedulePushOccurrence({
          kind:"fixed",rowIndex,dayIndex,time,bossName,offsetMs:offset.ms,
          settingField:offset.field,label:offset.text
        },occurrence);
      }
    }
  }
}
exports.dispatchSchedulePush = onTaskDispatched({
  region:"asia-northeast3",
  retryConfig:{maxAttempts:4,minBackoffSeconds:30,maxBackoffSeconds:180},
  rateLimits:{maxConcurrentDispatches:10}
},async request=>{
  const task=request.data||{},occurrence=new Date(task.occurrenceAt);
  if(!Number.isFinite(occurrence.getTime()))return;
  let valid=false,key="";
  if(task.kind==="weekly"){
    const d=await db.collection("weekly_loot_schedule").doc(String(task.entryId||"")).get();
    valid=d.exists&&Number(d.data().day_of_week)===Number(task.day)&&String(d.data().spawn_time)===String(task.time)&&String(d.data().boss_name)===String(task.bossName);
    key="weekly_day:"+task.day+":"+task.entryId;
  }else if(task.kind==="fixed"){
    const d=await db.collection("fixed_boss_schedule").doc("1").get();
    const row=d.exists?d.data().schedule?.[Number(task.rowIndex)]:null;
    const names=String(row?.days?.[Number(task.dayIndex)]||"").split(/\r?\n/).map(x=>x.trim());
    valid=!!row&&String(row.time)===String(task.time)&&names.includes(String(task.bossName));
    key="fixed:"+task.rowIndex+":"+task.dayIndex+":"+encodeURIComponent(String(task.bossName));
  }
  if(!valid)return;
  const settings=await db.collection("user_alert_settings").where("push_enabled","==",true).get();
  const recipients=[];
  for(const doc of settings.docs){
    const s=doc.data(),bs=s.push_boss_settings||{};
    if(s[task.settingField]!==true||isInPushQuietHours(s))continue;
    if(task.kind==="weekly"&&(bs.__weekly_enabled!==true||bs[key]===false||(bs[key]===undefined&&bs["weekly:"+task.entryId]===false)))continue;
    if(task.kind==="fixed"&&(bs.__fixed_enabled!==true||bs[key]===false))continue;
    const uid=String(s.user_id||doc.id),tokens=await db.collection("push_tokens").where("user_id","==",uid).get();
    tokens.docs.forEach(t=>{if(t.data().token)recipients.push({token:String(t.data().token),ref:t.ref});});
  }
  const unique=[...new Map(recipients.map(x=>[x.token,x])).values()];
  if(unique.length){
    const batch=unique.slice(0,500);
    const sent=await getMessaging().sendEachForMulticast({
      tokens:batch.map(x=>x.token),
      data:{title:String(task.bossName||"보스")+" 알림",body:String(task.bossName||"보스")+" · "+String(task.label||"출현 예정"),
        tag:"botam-schedule-"+task.kind+"-"+(task.entryId||task.rowIndex+"-"+task.dayIndex)+"-"+occurrence.toISOString()+"-"+task.offsetMs,
        url:"https://botam-lineagew-staging.web.app/"},
      webpush:{headers:{Urgency:"high"}}
    });
    const invalid=[];
    sent.responses.forEach((r,i)=>{if(!r.success&&["messaging/registration-token-not-registered","messaging/invalid-registration-token"].includes(r.error?.code))invalid.push(batch[i].ref.delete());});
    if(invalid.length)await Promise.all(invalid);
  }
  await enqueueSchedulePushOccurrence(task,new Date(occurrence.getTime()+7*86400000));
});

function historyDoc(tx, payload) {
  const ref = db.collection("cut_record_history").doc();
  tx.set(ref, {
    ...payload,
    changed_at: new Date().toISOString(),
    created_at: new Date().toISOString()
  });
}

exports.registerCut = onCall({ region: "asia-northeast3" }, async request => {
  if (!request.auth) throw new HttpsError("unauthenticated", "로그인이 필요합니다.");
  const uid = request.auth.uid;
  const { data: profile } = await requireActiveUser(uid);
  const bossId = String(request.data?.bossId || "");
  const serverId = requireServerId(request.data?.serverId);
  const cutAt = new Date(request.data?.cutAt);
  if (!bossId || !Number.isFinite(cutAt.getTime())) {
    throw new HttpsError("invalid-argument", "보스 또는 컷 시각이 올바르지 않습니다.");
  }
  const bossRef = db.collection("bosses").doc(bossId);
  const bossSnap = await bossRef.get();
  if (!bossSnap.exists || bossSnap.data().is_active === false) {
    throw new HttpsError("not-found", "활성 보스를 찾을 수 없습니다.");
  }
  const recordsRef = db.collection("cut_records");
  const newRef = recordsRef.doc();
  const now = new Date().toISOString();
  const cutTimestamp = cutAt.toISOString();
  const pendingAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

  await db.runTransaction(async tx => {
    const stringQuery = recordsRef.where("boss_id", "==", bossId).where("server_id", "==", serverId);
    const numericBossId = Number(bossId);
    const numericQuery = Number.isFinite(numericBossId) ? recordsRef.where("boss_id", "==", numericBossId).where("server_id", "==", serverId) : null;
    const [stringExisting, numericExisting] = await Promise.all([
      tx.get(stringQuery),
      numericQuery ? tx.get(numericQuery) : Promise.resolve(null)
    ]);
    const existingDocs = [...stringExisting.docs, ...(numericExisting ? numericExisting.docs : [])]
      .filter((d, i, all) => all.findIndex(x => x.id === d.id) === i);
    const rows = existingDocs.map(d => ({ ref: d.ref, data: d.data(), id: d.id }))
      .filter(x => !x.data.pending_delete_at)
      .sort((a,b) => timestampMillis(b.data.updated_at || b.data.cut_at) - timestampMillis(a.data.updated_at || a.data.cut_at));
    const record = {
      boss_id: bossId,
      server_id: serverId,
      cut_at: cutTimestamp,
      created_by: uid,
      created_by_nickname: profile.nickname || "혈맹원",
      updated_at: now,
      updated_by: uid,
      pending_delete_at: null
    };
    tx.set(newRef, record);
    historyDoc(tx, { server_id: serverId, action: "INSERT", record_id: newRef.id, new_data: { id: newRef.id, ...record }, changed_by: uid });
    for (const row of existingDocs) {
      if (row.data().pending_delete_at) {
        tx.update(row.ref, { pending_delete_at: null, updated_at: now, updated_by: uid });
        historyDoc(tx, { server_id: serverId, action: "UPDATE", record_id: row.id, old_data: row.data(), new_data: { ...row.data(), pending_delete_at: null }, changed_by: uid });
      }
    }
    for (const row of rows.slice(2)) {
      tx.update(row.ref, { pending_delete_at: pendingAt, updated_at: now, updated_by: uid });
      historyDoc(tx, { server_id: serverId, action: "UPDATE", record_id: row.id, old_data: row.data, new_data: { ...row.data, pending_delete_at: pendingAt }, changed_by: uid });
    }
  });
  try {
    await enqueueBossPushTasks({ recordId: newRef.id, bossId, serverId, cutAt: cutTimestamp, boss: bossSnap.data() });
  } catch (error) {
    console.error("보스 푸시 예약 등록 실패:", error);
  }
  return { ok: true, id: newRef.id };
});


exports.updateCutTime = onCall({ region: "asia-northeast3" }, async request => {
  if (!request.auth) throw new HttpsError("unauthenticated", "로그인이 필요합니다.");
  const uid = request.auth.uid;
  await requireActiveUser(uid);
  const recordId = String(request.data?.recordId || "");
  const serverId = requireServerId(request.data?.serverId);
  const cutAt = new Date(request.data?.cutAt);
  if (!recordId || !Number.isFinite(cutAt.getTime())) {
    throw new HttpsError("invalid-argument", "수정할 기록 또는 컷 시각이 올바르지 않습니다.");
  }
  const recordRef = db.collection("cut_records").doc(recordId);
  await db.runTransaction(async tx => {
    const snap = await tx.get(recordRef);
    if (!snap.exists) throw new HttpsError("not-found", "수정할 컷 기록이 없습니다.");
    const old = snap.data();
    if (Number(old.server_id) !== serverId) {
      throw new HttpsError("permission-denied", "선택한 서버의 기록이 아닙니다.");
    }
    const bossId = String(old.boss_id);
    const recordsRef = db.collection("cut_records");
    const [stringSnap, numericSnap] = await Promise.all([
      tx.get(recordsRef.where("boss_id", "==", bossId).where("server_id", "==", serverId)),
      Number.isFinite(Number(bossId))
        ? tx.get(recordsRef.where("boss_id", "==", Number(bossId)).where("server_id", "==", serverId))
        : Promise.resolve(null)
    ]);
    const now = new Date().toISOString();
    const updates = { cut_at: cutAt.toISOString(), updated_at: now, updated_by: uid, pending_delete_at: null };
    tx.update(recordRef, updates);
    historyDoc(tx, {
      server_id: serverId, action: "UPDATE", record_id: recordId,
      old_data: old, new_data: { ...old, ...updates }, changed_by: uid
    });
    const docs = [...stringSnap.docs, ...(numericSnap ? numericSnap.docs : [])]
      .filter((d, i, all) => all.findIndex(x => x.id === d.id) === i);
    for (const row of docs) {
      if (row.id !== recordId && row.data().pending_delete_at) {
        tx.update(row.ref, { pending_delete_at: null, updated_at: now, updated_by: uid });
        historyDoc(tx, {
          server_id: serverId, action: "UPDATE", record_id: row.id,
          old_data: row.data(),
          new_data: { ...row.data(), pending_delete_at: null, updated_at: now, updated_by: uid },
          changed_by: uid
        });
      }
    }
  });
  try {
    const bossSnap = await db.collection("bosses").doc(String((await recordRef.get()).data()?.boss_id || "")).get();
    if (bossSnap.exists) {
      const updatedSnap = await recordRef.get();
      await enqueueBossPushTasks({
        recordId, bossId: String(updatedSnap.data().boss_id), serverId,
        cutAt: updatedSnap.data().cut_at, boss: bossSnap.data()
      });
    }
  } catch (error) {
    console.error("수정된 컷의 푸시 예약 등록 실패:", error);
  }
  return { ok: true };
});

exports.cancelOwnCut = onCall({ region: "asia-northeast3" }, async request => {
  if (!request.auth) throw new HttpsError("unauthenticated", "로그인이 필요합니다.");
  const uid = request.auth.uid;
  await requireActiveUser(uid);
  const recordId = String(request.data?.recordId || "");
  const serverId = requireServerId(request.data?.serverId);
  if (!recordId) throw new HttpsError("invalid-argument", "취소할 컷 기록을 지정해 주세요.");
  const ref = db.collection("cut_records").doc(recordId);
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError("not-found", "취소할 컷 기록이 없습니다.");
    const row = snap.data();
    if (Number(row.server_id) !== serverId || row.created_by !== uid) {
      throw new HttpsError("permission-denied", "본인이 현재 서버에 등록한 컷 기록만 취소할 수 있습니다.");
    }
    tx.delete(ref);
    historyDoc(tx, {
      server_id: serverId, action: "DELETE", record_id: recordId,
      old_data: row, changed_by: uid
    });
  });
  return { ok: true };
});

exports.rollbackCut = onCall({ region: "asia-northeast3" }, async request => {
  if (!request.auth) throw new HttpsError("unauthenticated", "로그인이 필요합니다.");
  const uid = request.auth.uid;
  await requireActiveUser(uid);
  const bossId = String(request.data?.bossId || "");
  const serverId = requireServerId(request.data?.serverId);
  const selectedId = String(request.data?.selectedRecordId || "");
  if (!bossId || !selectedId) throw new HttpsError("invalid-argument", "복구할 기록을 지정해 주세요.");
  const recordsRef = db.collection("cut_records");
  await db.runTransaction(async tx => {
    const stringQuery = recordsRef.where("boss_id", "==", bossId).where("server_id", "==", serverId);
    const numericBossId = Number(bossId);
    const numericQuery = Number.isFinite(numericBossId) ? recordsRef.where("boss_id", "==", numericBossId).where("server_id", "==", serverId) : null;
    const [stringSnap, numericSnap] = await Promise.all([
      tx.get(stringQuery),
      numericQuery ? tx.get(numericQuery) : Promise.resolve(null)
    ]);
    const snapDocs = [...stringSnap.docs, ...(numericSnap ? numericSnap.docs : [])]
      .filter((d, i, all) => all.findIndex(x => x.id === d.id) === i);
    const rows = snapDocs.map(d => ({ ref: d.ref, id: d.id, data: d.data() }))
      .filter(x => !x.data.pending_delete_at)
      .sort((a,b) => timestampMillis(b.data.updated_at || b.data.cut_at) -
                      timestampMillis(a.data.updated_at || a.data.cut_at));
    const selectedIndex = rows.findIndex(x => x.id === selectedId);
    if (selectedIndex < 0 || rows.length < 2) throw new HttpsError("failed-precondition", "복구할 컷 기록을 찾을 수 없습니다.");
    const now = new Date().toISOString();
    const pendingAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    rows.forEach((row, i) => {
      const pending = i < selectedIndex ? pendingAt : null;
      tx.update(row.ref, { pending_delete_at: pending, updated_at: now, updated_by: uid });
      historyDoc(tx, { server_id: serverId, action: "UPDATE", record_id: row.id, old_data: row.data, new_data: { ...row.data, pending_delete_at: pending }, changed_by: uid });
    });
  });
  return { ok: true };
});


// Shared administrator authorization for all privileged operations.
async function requireAdmin(uid) {
  const result = await requireActiveUser(uid);
  if (result.data.role !== "admin") {
    throw new HttpsError("permission-denied", "관리자만 사용할 수 있습니다.");
  }
  return result;
}
function validMultiplier(value) {
  const n = Number(value);
  if (![0.5, 1, 2].includes(n)) throw new HttpsError("invalid-argument", "배율은 0.5, 1, 2 중 하나여야 합니다.");
  return n;
}
async function updateBossMultipliers(updates) {
  if (!Array.isArray(updates) || updates.length > 100) throw new HttpsError("invalid-argument", "보스 변경 목록이 올바르지 않습니다.");
  const refs = updates.map(u => ({ id: String(u.id || ""), multiplier: validMultiplier(u.multiplier) }));
  if (refs.some(x => !x.id)) throw new HttpsError("invalid-argument", "보스 ID가 없습니다.");
  const batch = db.batch();
  for (const item of refs) {
    const ref = db.collection("bosses").doc(item.id);
    const snap = await ref.get();
    if (!snap.exists) throw new HttpsError("not-found", "보스를 찾을 수 없습니다: " + item.id);
    const data = snap.data();
    const base = Number(data.base_respawn_hours || data.respawn_hours);
    if (!Number.isFinite(base) || base <= 0) throw new HttpsError("failed-precondition", "보스 기준 시간이 올바르지 않습니다.");
    batch.update(ref, { respawn_multiplier: item.multiplier, respawn_hours: Number((base * item.multiplier).toFixed(2)), updated_at: new Date().toISOString() });
  }
  await batch.commit();
  return refs.length;
}

exports.adminSetBossRespawnMultiplier = onCall({ region: "asia-northeast3" }, async request => {
  if (!request.auth) throw new HttpsError("unauthenticated", "로그인이 필요합니다.");
  await requireAdmin(request.auth.uid);
  const multiplier = validMultiplier(request.data?.multiplier);
  const snap = await db.collection("bosses").get();
  const batch = db.batch();
  snap.docs.forEach(d => {
    const data = d.data();
    const base = Number(data.base_respawn_hours || data.respawn_hours);
    if (Number.isFinite(base) && base > 0) batch.update(d.ref, { respawn_multiplier: multiplier, respawn_hours: Number((base * multiplier).toFixed(2)), updated_at: new Date().toISOString() });
  });
  await batch.commit();
  return snap.size;
});

exports.adminSetSelectedBossMultipliers = onCall({ region: "asia-northeast3" }, async request => {
  if (!request.auth) throw new HttpsError("unauthenticated", "로그인이 필요합니다.");
  await requireAdmin(request.auth.uid);
  return updateBossMultipliers(request.data?.updates);
});

exports.adminSaveBossBaseTimes = onCall({ region: "asia-northeast3" }, async request => {
  if (!request.auth) throw new HttpsError("unauthenticated", "로그인이 필요합니다.");
  await requireAdmin(request.auth.uid);
  const updates = request.data?.updates;
  if (!Array.isArray(updates) || updates.length > 100) throw new HttpsError("invalid-argument", "저장 목록이 올바르지 않습니다.");
  const batch = db.batch();
  for (const item of updates) {
    const id = String(item.id || "");
    const base = Number(item.base_respawn_hours);
    if (!id || !Number.isFinite(base) || base <= 0) throw new HttpsError("invalid-argument", "기준 시간 입력이 올바르지 않습니다.");
    const ref = db.collection("bosses").doc(id);
    const snap = await ref.get();
    if (!snap.exists) throw new HttpsError("not-found", "보스를 찾을 수 없습니다.");
    const multiplier = Number(snap.data().respawn_multiplier || 1);
    batch.update(ref, { base_respawn_hours: base, respawn_hours: Number((base * multiplier).toFixed(2)), updated_at: new Date().toISOString() });
  }
  await batch.commit();
  return updates.length;
});

exports.adminResetAllBossTimes = onCall({ region: "asia-northeast3" }, async request => {
  if (!request.auth) throw new HttpsError("unauthenticated", "로그인이 필요합니다.");
  await requireAdmin(request.auth.uid);
  const snap = await db.collection("bosses").get();
  const batch = db.batch();
  const now = new Date().toISOString();
  snap.docs.forEach(d => batch.update(d.ref, { timer_reset_at: now, updated_at: now }));
  await batch.commit();
  return snap.size;
});

exports.adminSetMemberStatus = onCall({ region: "asia-northeast3" }, async request => {
  if (!request.auth) throw new HttpsError("unauthenticated", "로그인이 필요합니다.");
  await requireAdmin(request.auth.uid);
  const userId = String(request.data?.userId || "");
  const status = String(request.data?.status || "");
  if (!userId || !["active", "banned", "withdrawn"].includes(status)) throw new HttpsError("invalid-argument", "회원 상태 값이 올바르지 않습니다.");
  if (userId === request.auth.uid) throw new HttpsError("failed-precondition", "본인 계정 상태는 여기서 변경할 수 없습니다.");
  const ref = db.collection("profiles").doc(userId);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpsError("not-found", "회원을 찾을 수 없습니다.");
  await ref.update({ account_status: status, updated_at: new Date().toISOString() });
  try { await getAuth().updateUser(userId, { disabled: status !== "active" }); } catch (e) { /* Keep profile status authoritative if Auth account is not found. */ }
  return { ok: true };
});

exports.adminSaveWeeklyLootSchedule = onCall({ region: "asia-northeast3" }, async request => {
  if (!request.auth) throw new HttpsError("unauthenticated", "로그인이 필요합니다.");
  await requireAdmin(request.auth.uid);
  const rows = request.data?.rows;
  if (!Array.isArray(rows) || rows.length > 200) throw new HttpsError("invalid-argument", "시간표 항목이 올바르지 않습니다.");
  for (const row of rows) {
    const day = Number(row.day_of_week);
    const time = String(row.spawn_time || "");
    if (!Number.isInteger(day) || day < 0 || day > 6 || !String(row.boss_name || "").trim() || !/^(([01]\d|2[0-3]):[0-5]\d|24:00)$/.test(time)) {
      throw new HttpsError("invalid-argument", "요일, 보스 이름 또는 출현 시각이 올바르지 않습니다.");
    }
  }
  const col = db.collection("weekly_loot_schedule");
  const old = await col.get();
  const batch = db.batch();
  old.docs.forEach(d => batch.delete(d.ref));
  rows.forEach(row => {
    const ref = col.doc();
    batch.set(ref, { day_of_week: Number(row.day_of_week), boss_name: String(row.boss_name).trim(), spawn_time: String(row.spawn_time), sort_order: Number(row.sort_order || 0), updated_at: new Date().toISOString() });
  });
  await batch.commit();
  try { await enqueueWeeklyLootPushes(); } catch (error) { console.error("주간 룻권 푸시 예약 실패:",error); }
  return rows.length;
});


exports.adminSetMemberAccessStatus = onCall({ region: "asia-northeast3" }, async request => {
  if (!request.auth) throw new HttpsError("unauthenticated", "로그인이 필요합니다.");
  await requireAdmin(request.auth.uid);
  const userId = String(request.data?.userId || "");
  const status = String(request.data?.status || "");
  if (!userId || !["approved", "rejected"].includes(status)) {
    throw new HttpsError("invalid-argument", "가입 승인 상태가 올바르지 않습니다.");
  }
  if (userId === request.auth.uid) {
    throw new HttpsError("failed-precondition", "관리자 본인의 가입 신청은 처리할 수 없습니다.");
  }

  const accessQuery = await db.collection("member_access").where("user_id", "==", userId).get();
  if (accessQuery.empty) throw new HttpsError("not-found", "가입 신청을 찾을 수 없습니다.");
  const profileRef = db.collection("profiles").doc(userId);
  const now = new Date().toISOString();
  const processingStatus = status === "approved" ? "processing_approved" : "processing_rejected";

  // Claim the pending request before changing Firebase Auth, preventing concurrent admins
  // from racing and leaving Auth enabled/disabled contrary to the final profile status.
  await db.runTransaction(async tx => {
    const accessSnaps = await Promise.all(accessQuery.docs.map(doc => tx.get(doc.ref)));
    const profileSnap = await tx.get(profileRef);
    if (!profileSnap.exists) throw new HttpsError("not-found", "회원 프로필을 찾을 수 없습니다.");
    if (accessSnaps.some(snap => !snap.exists || snap.data().status !== "pending")) {
      throw new HttpsError("failed-precondition", "이미 처리 중이거나 완료된 가입 신청입니다. 목록을 새로고침해 주세요.");
    }
    for (const snap of accessSnaps) tx.update(snap.ref, { status: processingStatus, processing_by: request.auth.uid, processing_at: now });
  });

  try {
    await getAuth().updateUser(userId, { disabled: status !== "approved" });
  } catch (error) {
    console.error("가입 승인 Firebase Auth 상태 변경 실패:", error);
    await db.runTransaction(async tx => {
      const snaps = await Promise.all(accessQuery.docs.map(doc => tx.get(doc.ref)));
      for (const snap of snaps) {
        if (snap.exists && snap.data().status === processingStatus && snap.data().processing_by === request.auth.uid) {
          tx.update(snap.ref, { status: "pending", processing_by: FieldValue.delete(), processing_at: FieldValue.delete() });
        }
      }
    });
    throw new HttpsError("internal", "로그인 계정 상태 변경에 실패했습니다. 신청 상태를 복구했으니 다시 시도해 주세요.");
  }

  await db.runTransaction(async tx => {
    const accessSnaps = await Promise.all(accessQuery.docs.map(doc => tx.get(doc.ref)));
    const profileSnap = await tx.get(profileRef);
    if (!profileSnap.exists || accessSnaps.some(snap =>
      !snap.exists || snap.data().status !== processingStatus || snap.data().processing_by !== request.auth.uid
    )) {
      throw new HttpsError("aborted", "가입 신청 처리 상태가 변경되었습니다. 관리자에게 확인해 주세요.");
    }
    for (const snap of accessSnaps) {
      tx.update(snap.ref, { status, reviewed_by: request.auth.uid, reviewed_at: now, processing_by: FieldValue.delete(), processing_at: FieldValue.delete() });
    }
    tx.update(profileRef, {
      account_status: status === "approved" ? "active" : "rejected",
      updated_at: now
    });
  });

  return { ok: true };
});

// Create the initial Firestore records after Firebase email/password sign-up.
exports.createMemberProfile = onCall({ region: "asia-northeast3" }, async request => {
  if (!request.auth) throw new HttpsError("unauthenticated", "회원가입 인증이 필요합니다.");
  const uid = request.auth.uid;
  const email = String(request.auth.token.email || "").trim().toLowerCase();
  const nickname = String(request.data?.nickname || "").trim();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new HttpsError("invalid-argument", "이메일 주소를 확인할 수 없습니다.");
  }
  if (nickname.length < 1 || nickname.length > 24) {
    throw new HttpsError("invalid-argument", "닉네임은 1~24자로 입력해 주세요.");
  }
  const profileRef = db.collection("profiles").doc(uid);
  const accessRef = db.collection("member_access").doc(uid);
  await db.runTransaction(async tx => {
    const [profileSnap, accessSnap] = await Promise.all([tx.get(profileRef), tx.get(accessRef)]);
    if (profileSnap.exists || accessSnap.exists) {
      throw new HttpsError("already-exists", "이미 회원 정보가 등록되어 있습니다.");
    }
    const now = new Date().toISOString();
    tx.create(profileRef, {
      id: uid,
      email,
      nickname,
      role: "member",
      account_status: "pending",
      last_server_id: 1,
      created_at: now,
      updated_at: now
    });
    tx.create(accessRef, {
      user_id: uid,
      email,
      nickname,
      status: "pending",
      requested_at: now,
      created_at: now
    });
  });
  try { await getAuth().updateUser(uid, { disabled: true }); } catch (e) {}
  return { ok: true, status: "pending" };
});


// Accept account recovery requests without exposing account existence to the requester.
exports.submitAccountRecovery = onCall({ region: "asia-northeast3" }, async request => {
  const type = String(request.data?.request_type || "");
  // Accept the field names used by the current main-page recovery forms.
  const email = String(request.data?.email || request.data?.requested_email || "").trim().toLowerCase();
  const nickname = String(request.data?.nickname || request.data?.requested_nickname || "").trim();
  const newEmail = String(request.data?.new_email || "").trim().toLowerCase();
  const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (type === "password_reset") {
    if (!emailPattern.test(email)) throw new HttpsError("invalid-argument", "가입 당시 이메일 주소를 올바르게 입력해 주세요.");
  } else if (type === "email_recovery") {
    if (!nickname || nickname.length > 24 || !emailPattern.test(newEmail)) {
      throw new HttpsError("invalid-argument", "가입 당시 닉네임과 변경할 이메일 주소를 확인해 주세요.");
    }
  } else {
    throw new HttpsError("invalid-argument", "계정 복구 유형이 올바르지 않습니다.");
  }

  // Throttle anonymous recovery submissions to prevent request/document abuse.
  const windowStart = Math.floor(Date.now() / (60 * 60 * 1000));
  const identity = type === "password_reset" ? email : nickname.toLocaleLowerCase("ko-KR") + "|" + newEmail;
  const ip = String(request.rawRequest?.ip || "unknown");
  const identityKey = crypto.createHash("sha256").update(type + "|" + identity).digest("hex");
  const ipKey = crypto.createHash("sha256").update(ip).digest("hex");
  const identityLimitRef = db.collection("account_recovery_rate_limits").doc("identity_" + identityKey);
  const ipLimitRef = db.collection("account_recovery_rate_limits").doc("ip_" + ipKey);
  await db.runTransaction(async tx => {
    const [identitySnap, ipSnap] = await Promise.all([
      tx.get(identityLimitRef), tx.get(ipLimitRef)
    ]);
    const identityCount = identitySnap.exists && identitySnap.data().window === windowStart
      ? Number(identitySnap.data().count || 0) : 0;
    const ipCount = ipSnap.exists && ipSnap.data().window === windowStart
      ? Number(ipSnap.data().count || 0) : 0;
    if (identityCount >= 5 || ipCount >= 20) {
      throw new HttpsError("resource-exhausted", "계정 복구 신청이 너무 많습니다. 한 시간 후 다시 시도해 주세요.");
    }
    tx.set(identityLimitRef, { window: windowStart, count: identityCount + 1, updated_at: new Date().toISOString() });
    tx.set(ipLimitRef, { window: windowStart, count: ipCount + 1, updated_at: new Date().toISOString() });
  });

  const ref = db.collection("account_recovery_requests").doc();
  const now = new Date().toISOString();
  const record = {
    request_type: type,
    status: "pending_admin",
    created_at: now,
    updated_at: now
  };
  if (type === "password_reset") record.requested_email = email;
  if (type === "email_recovery") {
    record.requested_nickname = nickname;
    record.new_email = newEmail;
  }
  await ref.set(record);
  return {
    success: true,
    message: "계정 복구 신청이 접수되었습니다. 관리자 확인 후 안내를 기다려 주세요."
  };
});


function hashRecoveryToken(token) {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}

// Admin approves/rejects a recovery request and issues a one-time 15-minute token.
exports.adminReviewAccountRecovery = onCall({ region: "asia-northeast3" }, async request => {
  if (!request.auth) throw new HttpsError("unauthenticated", "로그인이 필요합니다.");
  await requireAdmin(request.auth.uid);
  const requestId = String(request.data?.request_id || "");
  const action = String(request.data?.action || "");
  const matchedUserId = String(request.data?.matched_user_id || "");
  const adminNote = String(request.data?.admin_note || "").slice(0, 300);
  if (!requestId || !["approve", "reject"].includes(action)) {
    throw new HttpsError("invalid-argument", "요청 또는 처리 유형이 올바르지 않습니다.");
  }

  const requestRef = db.collection("account_recovery_requests").doc(requestId);
  const requestSnap = await requestRef.get();
  if (!requestSnap.exists || requestSnap.data().status !== "pending_admin") {
    throw new HttpsError("failed-precondition", "이미 처리 중이거나 완료된 복구 요청입니다.");
  }
  const data = requestSnap.data();
  if (action === "reject") {
    await db.runTransaction(async tx => {
      const snap = await tx.get(requestRef);
      if (!snap.exists || snap.data().status !== "pending_admin") {
        throw new HttpsError("failed-precondition", "이미 처리된 복구 요청입니다.");
      }
      tx.update(requestRef, {
        status: "rejected", reviewed_by: request.auth.uid,
        reviewed_at: new Date().toISOString(), admin_note: adminNote
      });
    });
    return { success: true };
  }

  if (!matchedUserId) throw new HttpsError("invalid-argument", "본인 확인된 회원을 선택해 주세요.");
  const profileRef = db.collection("profiles").doc(matchedUserId);
  const profileSnap = await profileRef.get();
  if (!profileSnap.exists) throw new HttpsError("not-found", "선택한 회원 프로필을 찾을 수 없습니다.");
  const profile = profileSnap.data();
  let authUser;
  try {
    authUser = await getAuth().getUser(matchedUserId);
  } catch (error) {
    throw new HttpsError("not-found", "선택한 회원의 Firebase 로그인 계정을 찾을 수 없습니다.");
  }
  if (authUser.disabled || profile.account_status !== "active") {
    throw new HttpsError("failed-precondition", "현재 로그인할 수 없는 회원 계정은 복구할 수 없습니다.");
  }
  const authEmail = String(authUser.email || "").trim().toLowerCase();
  const profileEmail = String(profile.email || "").trim().toLowerCase();
  if (authEmail && profileEmail && authEmail !== profileEmail) {
    throw new HttpsError("failed-precondition", "Firebase 로그인 이메일과 회원 프로필 이메일이 달라 관리자 확인이 필요합니다.");
  }

  if (data.request_type === "password_reset") {
    const requestedEmail = String(data.requested_email || data.email || "").trim().toLowerCase();
    if (!requestedEmail || String(profile.email || "").trim().toLowerCase() !== requestedEmail) {
      throw new HttpsError("failed-precondition", "신청 이메일과 선택한 회원의 이메일이 일치하지 않습니다.");
    }
  } else if (data.request_type === "email_recovery") {
    const requestedNickname = String(data.requested_nickname || data.nickname || "").trim();
    if (!requestedNickname || String(profile.nickname || "").trim() !== requestedNickname) {
      throw new HttpsError("failed-precondition", "신청 닉네임과 선택한 회원의 닉네임이 일치하지 않습니다.");
    }
  } else {
    throw new HttpsError("failed-precondition", "지원하지 않는 복구 유형입니다.");
  }

  const token = crypto.randomBytes(24).toString("hex");
  const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
  await db.runTransaction(async tx => {
    const [latestRequest, latestProfile] = await Promise.all([tx.get(requestRef), tx.get(profileRef)]);
    if (!latestRequest.exists || latestRequest.data().status !== "pending_admin") {
      throw new HttpsError("failed-precondition", "다른 관리자가 이미 처리한 복구 요청입니다.");
    }
    if (!latestProfile.exists) throw new HttpsError("not-found", "선택한 회원 프로필을 찾을 수 없습니다.");
    const current = latestProfile.data();
    if (data.request_type === "password_reset" &&
        String(current.email || "").trim().toLowerCase() !== String(data.requested_email || data.email || "").trim().toLowerCase()) {
      throw new HttpsError("failed-precondition", "회원 이메일이 변경되었습니다. 다시 확인해 주세요.");
    }
    if (data.request_type === "email_recovery" &&
        String(current.nickname || "").trim() !== String(data.requested_nickname || data.nickname || "").trim()) {
      throw new HttpsError("failed-precondition", "회원 닉네임이 변경되었습니다. 다시 확인해 주세요.");
    }
    tx.update(requestRef, {
      status: "approved", matched_user_id: matchedUserId,
      recovery_token_hash: hashRecoveryToken(token),
      recovery_token_expires_at: expiresAt,
      reviewed_by: request.auth.uid, reviewed_at: new Date().toISOString(),
      admin_note: adminNote
    });
  });
  return { success: true, recovery_token: token, expires_at: expiresAt };
});

// Redeem a one-time token without requiring an existing login session.
exports.completeAccountRecovery = onCall({ region: "asia-northeast3" }, async request => {
  const token = String(request.data?.token || "").trim();
  const newEmail = String(request.data?.new_email || "").trim().toLowerCase();
  const newPassword = String(request.data?.new_password || "");
  if (!/^[a-f0-9]{48}$/i.test(token)) throw new HttpsError("invalid-argument", "복구 토큰이 올바르지 않습니다.");
  const tokenHash = hashRecoveryToken(token);
  const matches = await db.collection("account_recovery_requests")
    .where("recovery_token_hash", "==", tokenHash).limit(1).get();
  if (matches.empty) throw new HttpsError("permission-denied", "복구 토큰이 유효하지 않거나 이미 사용되었습니다.");

  const ref = matches.docs[0].ref;
  let data;
  // Atomically claim the one-time token so simultaneous requests cannot redeem it twice.
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError("permission-denied", "복구 요청을 찾을 수 없습니다.");
    data = snap.data();
    if (data.status !== "approved" || !data.matched_user_id ||
        !data.recovery_token_expires_at || new Date(data.recovery_token_expires_at).getTime() < Date.now()) {
      throw new HttpsError("deadline-exceeded", "복구 토큰이 만료되었거나 이미 사용 중입니다.");
    }
    tx.update(ref, { status: "redeeming", redemption_started_at: new Date().toISOString() });
  });

  const userId = String(data.matched_user_id);
  try {
    if (data.request_type === "email_recovery") {
      const approvedEmail = String(data.new_email || "").trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail) || !approvedEmail || newEmail !== approvedEmail) {
        throw new HttpsError("permission-denied", "관리자가 승인한 이메일 주소와 일치하지 않습니다. 다시 신청해 주세요.");
      }
      // Keep Firebase Auth and the public profile email aligned. If the profile
      // write fails after Auth succeeds, compensate by restoring the prior Auth email.
      const authUserBefore = await getAuth().getUser(userId);
      await getAuth().updateUser(userId, { email: approvedEmail, emailVerified: false });
      try {
        await db.collection("profiles").doc(userId).update({
          email: approvedEmail,
          updated_at: new Date().toISOString()
        });
      } catch (profileUpdateError) {
        const previousEmail = String(authUserBefore.email || "").trim().toLowerCase();
        if (previousEmail && previousEmail !== approvedEmail) {
          try {
            await getAuth().updateUser(userId, {
              email: previousEmail,
              emailVerified: authUserBefore.emailVerified === true
            });
          } catch (rollbackError) {
            console.error("계정 복구 이메일 변경 보상 처리 실패:", {
              uid: userId,
              message: rollbackError.message
            });
          }
        }
        throw profileUpdateError;
      }
    } else if (data.request_type === "password_reset") {
      if (newPassword.length < 8 || newPassword.length > 72) {
        throw new HttpsError("invalid-argument", "새 비밀번호는 8~72자로 입력해 주세요.");
      }
      await getAuth().updateUser(userId, { password: newPassword });
    } else {
      throw new HttpsError("failed-precondition", "지원하지 않는 복구 유형입니다.");
    }

    await ref.update({
      status: "completed", completed_at: new Date().toISOString(),
      recovery_token_hash: null, recovery_token_expires_at: null
    });
    return { success: true, message: "계정 복구가 완료되었습니다. 변경된 계정 정보로 로그인해 주세요." };
  } catch (error) {
    // Allow a retry if the external Auth update failed before completion.
    await ref.update({ status: "approved", redemption_started_at: null }).catch(() => {});
    throw error;
  }
});

// Save the full fixed-boss weekly schedule as one atomic document.
exports.adminSaveFixedBossSchedule = onCall({ region: "asia-northeast3" }, async request => {
  if (!request.auth) throw new HttpsError("unauthenticated", "로그인이 필요합니다.");
  await requireAdmin(request.auth.uid);
  const rows = request.data?.rows;
  if (!Array.isArray(rows) || rows.length > 200) {
    throw new HttpsError("invalid-argument", "고정보스 시간표 항목이 올바르지 않습니다.");
  }
  const cleanRows = rows.map(row => {
    const time = String(row?.time || "").trim();
    if (!/^(([01]\d|2[0-3]):[0-5]\d|24:00)$/.test(time)) {
      throw new HttpsError("invalid-argument", "고정보스 출현 시각이 올바르지 않습니다.");
    }
    const days = Array.from({ length: 7 }, (_, i) => String(row?.days?.[i] || "").slice(0, 2000));
    const locations = Array.from({ length: 7 }, (_, i) => String(row?.locations?.[i] || "").slice(0, 500));
    const merges = Array.isArray(row?.merges) ? row.merges.slice(0, 7).map(m => ({
      start: Math.max(0, Math.min(6, Number(m.start) || 0)),
      end: Math.max(0, Math.min(6, Number(m.end) || 0))
    })) : [];
    return {
      time,
      days,
      defaultLocation: String(row?.defaultLocation || "").slice(0, 500),
      locations,
      merges
    };
  });
  await db.collection("fixed_boss_schedule").doc("1").set({
    id: 1,
    schedule: cleanRows,
    updated_at: new Date().toISOString(),
    updated_by: request.auth.uid
  });
  try { await enqueueFixedBossPushes(); } catch (error) { console.error("고정보스 푸시 예약 실패:",error); }
  return { success: true, count: cleanRows.length };
});


// Admin-only boss create/update and soft-delete operations.
exports.adminSaveBoss = onCall({ region: "asia-northeast3" }, async request => {
  if (!request.auth) throw new HttpsError("unauthenticated", "로그인이 필요합니다.");
  await requireAdmin(request.auth.uid);
  const p = request.data || {};
  const name = String(p.name || "").trim();
  const base = Number(p.base_respawn_hours);
  if (!name || name.length > 80 || !Number.isFinite(base) || base <= 0 || base > 10000) {
    throw new HttpsError("invalid-argument", "보스 이름 또는 재출현 시간이 올바르지 않습니다.");
  }
  const multiplier = Number(p.respawn_multiplier || 1);
  if (![0.5, 1, 2].includes(multiplier)) throw new HttpsError("invalid-argument", "배율이 올바르지 않습니다.");
  const payload = {
    name,
    aliases: Array.isArray(p.aliases) ? p.aliases.map(x => String(x).trim()).filter(Boolean).slice(0, 30) : [],
    base_respawn_hours: base,
    respawn_hours: Number((base * multiplier).toFixed(2)),
    respawn_multiplier: multiplier,
    initial_spawn_at: p.initial_spawn_at || null,
    is_active: true,
    updated_at: new Date().toISOString()
  };
  const bossId = p.bossId ? String(p.bossId) : "";
  const ref = bossId ? db.collection("bosses").doc(bossId) : db.collection("bosses").doc();
  if (bossId) {
    const snap = await ref.get();
    if (!snap.exists) throw new HttpsError("not-found", "수정할 보스를 찾을 수 없습니다.");
    await ref.update(payload);
  } else {
    payload.created_at = new Date().toISOString();
    await ref.set(payload);
  }
  return { id: ref.id };
});

exports.adminSetBossActive = onCall({ region: "asia-northeast3" }, async request => {
  if (!request.auth) throw new HttpsError("unauthenticated", "로그인이 필요합니다.");
  await requireAdmin(request.auth.uid);
  const bossId = String(request.data?.bossId || "");
  if (!bossId) throw new HttpsError("invalid-argument", "보스 ID가 없습니다.");
  const ref = db.collection("bosses").doc(bossId);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpsError("not-found", "보스를 찾을 수 없습니다.");
  await ref.update({ is_active: request.data?.isActive === true, updated_at: new Date().toISOString() });
  return { success: true };
});


function normalizeGameNickname(value) {
  return String(value || "").normalize("NFKC").trim().replace(/\s+/gu, "").toLocaleLowerCase("ko-KR");
}

exports.registerGameChatDevice = onCall({ region: "asia-northeast3" }, async request => {
  if (!request.auth) throw new HttpsError("unauthenticated", "로그인이 필요합니다.");
  const uid = request.auth.uid;
  const { data: profile } = await requireActiveUser(uid);
  const membership = await db.collection("member_access").doc(uid).get();
  if (!membership.exists || membership.data().status !== "approved") {
    throw new HttpsError("permission-denied", "승인된 혈맹원 계정만 기기를 등록할 수 있습니다.");
  }
  const platform = String(request.data?.platform || "");
  if (!["android", "windows"].includes(platform)) throw new HttpsError("invalid-argument", "지원하지 않는 기기 종류입니다.");
  const serverId = requireServerId(request.data?.server_id ?? profile.last_server_id ?? 1);
  const deviceName = String(request.data?.device_name || platform).trim().slice(0, 80);
  const token = crypto.randomBytes(32).toString("hex");
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const ref = db.collection("chat_capture_devices").doc();
  const now = new Date().toISOString();
  await ref.set({ owner_user_id: uid, platform, device_name: deviceName, server_id: serverId,
    token_hash: tokenHash, enabled: true, created_at: now, last_seen_at: null });
  return { ok: true, device: { id: ref.id, platform, device_name: deviceName, server_id: serverId, created_at: now }, device_token: token };
});

exports.saveGameChatNicknameMapping = onCall({ region: "asia-northeast3" }, async request => {
  if (!request.auth) throw new HttpsError("unauthenticated", "로그인이 필요합니다.");
  const uid = request.auth.uid;
  await requireActiveUser(uid);
  const serverId = requireServerId(request.data?.server_id);
  const nickname = String(request.data?.game_nickname || "").trim().slice(0, 60);
  const normalized = normalizeGameNickname(nickname);
  if (!nickname || !normalized) throw new HttpsError("invalid-argument", "게임 닉네임을 입력해 주세요.");
  const rows = await db.collection("game_chat_member_mappings").where("server_id", "==", serverId).get();
  const matched = rows.docs.find(d => normalizeGameNickname(d.data().normalized_game_nickname || d.data().game_nickname) === normalized);
  if (matched && matched.data().user_id !== uid) {
    throw new HttpsError("already-exists", "이미 다른 회원이 사용 중인 게임 닉네임입니다.");
  }
  const ref = matched ? matched.ref : db.collection("game_chat_member_mappings").doc();
  const now = new Date().toISOString();
  await ref.set({ server_id: serverId, game_nickname: nickname, normalized_game_nickname: normalized,
    user_id: uid, created_at: matched ? (matched.data().created_at || now) : now, updated_at: now }, { merge: true });
  return { ok: true };
});

exports.getGameChatBridgeData = onCall({ region: "asia-northeast3" }, async request => {
  if (!request.auth) throw new HttpsError("unauthenticated", "로그인이 필요합니다.");
  const uid = request.auth.uid;
  await requireActiveUser(uid);
  const serverId = requireServerId(request.data?.server_id);
  const [mappingSnap, deviceSnap, logSnap] = await Promise.all([
    db.collection("game_chat_member_mappings").where("user_id", "==", uid).where("server_id", "==", serverId).get(),
    db.collection("chat_capture_devices").where("owner_user_id", "==", uid).get(),
    db.collection("game_chat_command_logs").where("owner_user_id", "==", uid).get()
  ]);
  const devices = deviceSnap.docs.map(d => { const x=d.data(); return { id:d.id, platform:x.platform, device_name:x.device_name,
    server_id:x.server_id, enabled:x.enabled !== false, last_seen_at:x.last_seen_at || null, created_at:x.created_at || null }; })
    .sort((a,b)=>String(b.created_at||"").localeCompare(String(a.created_at||"")));
  const logs = logSnap.docs.map(d => { const x=d.data(); return { id:d.id, game_nickname:x.game_nickname, action:x.action,
    cut_at:x.cut_at, raw_message:x.raw_message, status:x.status, result_detail:x.result_detail, created_at:x.created_at }; })
    .sort((a,b)=>String(b.created_at||"").localeCompare(String(a.created_at||""))).slice(0,10);
  return { mappings:mappingSnap.docs.map(d=>({id:d.id,...d.data()})), devices, logs };
});


function normalizeChatKey(value) {
  return String(value || "").normalize("NFKC").trim().replace(/\s+/gu, "").toLocaleLowerCase("ko-KR");
}
function seoulDateParts(date) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone:"Asia/Seoul", year:"numeric", month:"2-digit", day:"2-digit" }).formatToParts(date);
  const get = k => Number(parts.find(p=>p.type===k)?.value);
  return { year:get("year"), month:get("month"), day:get("day") };
}
function resolveChatCutAt(hour, minute, reference) {
  const d=seoulDateParts(reference);
  const candidates=[-1,0,1].map(offset=>Date.UTC(d.year,d.month-1,d.day+offset,hour-9,minute));
  candidates.sort((a,b)=>Math.abs(a-reference.getTime())-Math.abs(b-reference.getTime()));
  return new Date(candidates[0]).toISOString();
}
function parseChatCommand(message, bosses) {
  const source=String(message||"").normalize("NFKC").trim().replace(/\s+/gu," ");
  const m=source.match(/^(컷|취소)\s+(.+?)\s+(\d{1,2}):(\d{2})$/u);
  if(!m) return {ok:false,reason:"not_command"};
  const hour=Number(m[3]),minute=Number(m[4]);
  if(hour<0||hour>23||minute<0||minute>59) return {ok:false,reason:"invalid_time"};
  const key=normalizeChatKey(m[2]);
  const found=bosses.filter(b=>b.is_active!==false&&[b.name,...(Array.isArray(b.aliases)?b.aliases:[])].some(n=>typeof n==="string"&&normalizeChatKey(n)===key));
  const unique=[...new Map(found.map(b=>[String(b.id),b])).values()];
  if(!unique.length)return {ok:false,reason:"unknown_boss"};
  if(unique.length>1)return {ok:false,reason:"ambiguous_boss",candidates:unique.map(b=>b.name)};
  return {ok:true,action:m[1]==="컷"?"cut":"cancel",bossId:String(unique[0].id),bossName:unique[0].name,hour,minute,time:m[3].padStart(2,"0")+":"+m[4]};
}

exports.gameChatIngest = onRequest({ region:"asia-northeast3", cors:false }, async (req,res) => {
  res.set("Access-Control-Allow-Origin","*");
  res.set("Access-Control-Allow-Headers","content-type,x-device-token");
  res.set("Access-Control-Allow-Methods","POST,OPTIONS");
  if(req.method==="OPTIONS"){res.status(204).send("");return;}
  if(req.method!=="POST"){res.status(405).json({error:"POST only"});return;}
  try {
    const token=String(req.get("x-device-token")||"");
    if(token.length<32||token.length>256){res.status(401).json({error:"기기 인증키가 필요합니다."});return;}
    const tokenHash=crypto.createHash("sha256").update(token).digest("hex");
    const deviceSnap=await db.collection("chat_capture_devices").where("token_hash","==",tokenHash).limit(1).get();
    if(deviceSnap.empty||deviceSnap.docs[0].data().enabled===false){res.status(401).json({error:"등록되지 않았거나 비활성화된 기기입니다."});return;}
    const deviceRef=deviceSnap.docs[0].ref, device=deviceSnap.docs[0].data();
    const message=String(req.body?.message||"").trim().slice(0,300);
    const gameNickname=String(req.body?.game_nickname||"").trim().slice(0,60);
    const sourceId=String(req.body?.source_message_id||"").trim().slice(0,180);
    if(!message||!gameNickname||!sourceId){res.status(400).json({error:"필수 채팅 정보가 없습니다."});return;}
    const logId=crypto.createHash("sha256").update(deviceSnap.docs[0].id+"|"+sourceId).digest("hex");
    const logRef=db.collection("game_chat_command_logs").doc(logId);
    const prior=await logRef.get();
    if(prior.exists){res.json({ok:true,status:"duplicate"});return;}
    const messageAt=typeof req.body?.message_at==="string"?new Date(req.body.message_at):new Date();
    if(!Number.isFinite(messageAt.getTime())||messageAt.getTime()>Date.now()+300000||messageAt.getTime()<Date.now()-7*86400000){
      res.status(400).json({error:"채팅 메시지 시각이 올바르지 않습니다."});return;
    }
    const [bossSnap,mappingSnap,ownerProfileSnap,ownerAccessSnap]=await Promise.all([
      db.collection("bosses").where("is_active","==",true).get(),
      db.collection("game_chat_member_mappings").where("server_id","==",Number(device.server_id)).where("normalized_game_nickname","==",normalizeChatKey(gameNickname)).limit(1).get(),
      db.collection("profiles").doc(String(device.owner_user_id||"")).get(),
      db.collection("member_access").doc(String(device.owner_user_id||"")).get()
    ]);
    if (!ownerProfileSnap.exists || ownerProfileSnap.data().account_status !== "active" ||
        !ownerAccessSnap.exists || ownerAccessSnap.data().status !== "approved") {
      res.status(403).json({error:"기기 소유자의 회원 승인이 취소되었거나 비활성화되었습니다."});return;
    }
    const bosses=bossSnap.docs.map(d=>({id:d.id,...d.data()}));
    const parsed=parseChatCommand(message,bosses);
    const mapping=mappingSnap.empty?null:mappingSnap.docs[0].data();
    let mappedUserId=null;
    if(mapping?.user_id){
      const [profileSnap,accessSnap]=await Promise.all([
        db.collection("profiles").doc(mapping.user_id).get(),
        db.collection("member_access").doc(mapping.user_id).get()
      ]);
      if(profileSnap.exists&&profileSnap.data().account_status==="active"&&accessSnap.exists&&accessSnap.data().status==="approved") mappedUserId=mapping.user_id;
    }
    const baseLog={device_id:deviceSnap.docs[0].id,owner_user_id:device.owner_user_id,server_id:Number(device.server_id),
      game_nickname:gameNickname,raw_message:message,source_message_id:sourceId,created_at:new Date().toISOString()};
    if (parsed.ok && !mappedUserId) {
      await db.runTransaction(async tx=>{const existing=await tx.get(logRef);if(!existing.exists)tx.set(logRef,{...baseLog,action:"ignored",status:"unmapped_nickname",result_detail:{message:"등록된 회원 닉네임 연결이 없어 자동 처리하지 않았습니다."}});});
      res.json({ok:true,status:"unmapped_nickname"});return;
    }
    if(!parsed.ok){
      const detail=parsed.reason==="not_command"?"등록 명령어가 아닌 일반 채팅입니다.":parsed.reason==="invalid_time"?"시각 형식이 잘못되었습니다.":parsed.reason==="ambiguous_boss"?"별칭이 여러 보스와 겹쳐 자동 처리하지 않았습니다.":"등록된 보스 이름 또는 별칭이 아닙니다.";
      await db.runTransaction(async tx=>{const existing=await tx.get(logRef);if(!existing.exists)tx.set(logRef,{...baseLog,action:"ignored",status:parsed.reason,result_detail:{message:detail,candidates:parsed.candidates||[]}});});
      res.json({ok:true,status:parsed.reason});return;
    }
    const cutAt=resolveChatCutAt(parsed.hour,parsed.minute,messageAt);
    let resultStatus="processed";
    await db.runTransaction(async tx=>{
      const numericBossId=Number(parsed.bossId);
      const numericQuery=Number.isFinite(numericBossId)?db.collection("cut_records").where("boss_id","==",numericBossId).where("server_id","==",Number(device.server_id)):null;
      const [existing,profileSnap,stringRecords,numericRecords]=await Promise.all([
        tx.get(logRef),
        mappedUserId?tx.get(db.collection("profiles").doc(mappedUserId)):Promise.resolve(null),
        tx.get(db.collection("cut_records").where("boss_id","==",parsed.bossId).where("server_id","==",Number(device.server_id))),
        numericQuery?tx.get(numericQuery):Promise.resolve(null)
      ]);
      if(existing.exists){resultStatus="duplicate";return;}
      const recordsDocs=[...stringRecords.docs,...(numericRecords?numericRecords.docs:[])].filter((d,i,all)=>all.findIndex(x=>x.id===d.id)===i);
      const now=new Date().toISOString();
      if(parsed.action==="cut"){
        const recordRef=db.collection("cut_records").doc();
        const record={boss_id:parsed.bossId,server_id:Number(device.server_id),cut_at:cutAt.toISOString(),
          created_by:mappedUserId||device.owner_user_id,created_by_nickname:profileSnap?.exists?(profileSnap.data().nickname||gameNickname):gameNickname,
          updated_at:now,updated_by:device.owner_user_id,pending_delete_at:null,source:"game_chat"};
        tx.set(recordRef,record);
        historyDoc(tx,{server_id:Number(device.server_id),action:"INSERT",record_id:recordRef.id,new_data:{id:recordRef.id,...record},changed_by:device.owner_user_id});
        const active=recordsDocs.filter(d=>!d.data().pending_delete_at).sort((a,b)=>timestampMillis(b.data().updated_at||b.data().cut_at)-timestampMillis(a.data().updated_at||a.data().cut_at));
        const pendingAt=new Date(Date.now()+10*60*1000).toISOString();
        active.slice(2).forEach(d=>{tx.update(d.ref,{pending_delete_at:pendingAt,updated_at:now,updated_by:device.owner_user_id});historyDoc(tx,{server_id:Number(device.server_id),action:"UPDATE",record_id:d.id,old_data:d.data(),new_data:{...d.data(),pending_delete_at:pendingAt},changed_by:device.owner_user_id});});
      } else {
        const candidates=recordsDocs.filter(d=>!d.data().pending_delete_at);
        const target=candidates.find(d=>{
          const value=d.data().cut_at;
          const timestamp=value?.toDate ? value.toDate().getTime() : new Date(value).getTime();
          return Number.isFinite(timestamp) && Math.abs(timestamp-new Date(cutAt).getTime()) < 60000;
        });
        if(target){
          tx.delete(target.ref);
          historyDoc(tx,{server_id:Number(device.server_id),action:"DELETE",record_id:target.id,old_data:target.data(),changed_by:device.owner_user_id});
        } else resultStatus="no_matching_record_to_cancel";
      }
      tx.set(logRef,{...baseLog,action:parsed.action,status:resultStatus,boss_id:parsed.bossId,boss_name:parsed.bossName,cut_at:cutAt,mapped_user_id:mappedUserId});
      tx.update(deviceRef,{last_seen_at:now});
    });
    res.json({ok:true,status:resultStatus,action:parsed.action,boss_name:parsed.bossName,cut_time:parsed.time,mapped_member:Boolean(mappedUserId)});
  } catch(error) {
    console.error("gameChatIngest error",error);
    res.status(500).json({error:"채팅 명령 처리 중 서버 오류가 발생했습니다."});
  }
});


// Firebase Cloud Messaging: tokens are written only through authenticated callables.
function pushTokenId(uid, token) {
  return crypto.createHash("sha256").update(uid + ":" + token).digest("hex");
}
exports.registerPushToken = onCall({ region: "asia-northeast3" }, async request => {
  if (!request.auth) throw new HttpsError("unauthenticated", "로그인이 필요합니다.");
  const uid = request.auth.uid;
  await requireActiveUser(uid);
  const token = String(request.data?.token || "").trim();
  if (!token || token.length > 4096) throw new HttpsError("invalid-argument", "푸시 등록 토큰이 올바르지 않습니다.");
  await db.collection("push_tokens").doc(pushTokenId(uid, token)).set({
    user_id: uid, token, platform: "web", updated_at: new Date().toISOString()
  }, { merge: true });
  return { ok: true };
});
exports.removePushToken = onCall({ region: "asia-northeast3" }, async request => {
  if (!request.auth) throw new HttpsError("unauthenticated", "로그인이 필요합니다.");
  const uid = request.auth.uid;
  await requireActiveUser(uid);
  const token = String(request.data?.token || "").trim();
  if (!token || token.length > 4096) return { ok: true };
  await db.collection("push_tokens").doc(pushTokenId(uid, token)).delete();
  return { ok: true };
});
exports.sendPersonalPushTest = onCall({ region: "asia-northeast3" }, async request => {
  if (!request.auth) throw new HttpsError("unauthenticated", "로그인이 필요합니다.");
  const uid = request.auth.uid;
  await requireActiveUser(uid);
  const snap = await db.collection("push_tokens").where("user_id", "==", uid).get();
  const tokens = snap.docs.map(doc => ({ ref: doc.ref, token: String(doc.data().token || "") })).filter(x => x.token);
  if (!tokens.length) throw new HttpsError("failed-precondition", "이 기기가 푸시 수신 기기로 등록되어 있지 않습니다.");
  const response = await getMessaging().sendEachForMulticast({
    tokens: tokens.map(x => x.token),
    data: {
      title: "보탐봇 푸시 테스트",
      body: "이 휴대폰에서 Firebase 푸시 알림을 받을 수 있습니다.",
      tag: "botam-push-test-" + Date.now(),
      url: "https://botam-lineagew-staging.web.app/"
    },
    webpush: { headers: { Urgency: "high" } }
  });
  const invalid = [];
  response.responses.forEach((result, index) => {
    if (!result.success && ["messaging/registration-token-not-registered", "messaging/invalid-registration-token"].includes(result.error?.code)) {
      invalid.push(tokens[index].ref.delete());
    }
  });
  if (invalid.length) await Promise.all(invalid);
  if (response.successCount < 1) throw new HttpsError("unavailable", "푸시 발송에 실패했습니다. Firebase Cloud Messaging 설정을 확인해 주세요.");
  return { ok: true, successCount: response.successCount, failureCount: response.failureCount };
});
