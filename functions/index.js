const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");

initializeApp();
const db = getFirestore();

function requireServerId(value) {
  const n = Number(value);
  if (![1, 2, 3].includes(n)) throw new HttpsError("invalid-argument", "서버 번호가 올바르지 않습니다.");
  return n;
}
async function requireActiveUser(uid) {
  const ref = db.collection("profiles").doc(uid);
  const snap = await ref.get();
  if (!snap.exists || snap.data().account_status !== "active") {
    throw new HttpsError("permission-denied", "승인된 혈맹원만 사용할 수 있습니다.");
  }
  return { ref, data: snap.data() };
}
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
    const existing = await tx.get(recordsRef.where("boss_id", "==", bossId).where("server_id", "==", serverId));
    const rows = existing.docs.map(d => ({ ref: d.ref, data: d.data(), id: d.id }))
      .filter(x => !x.data.pending_delete_at)
      .sort((a,b) => new Date(b.data.updated_at?.toDate?.() || b.data.cut_at?.toDate?.() || 0) -
                      new Date(a.data.updated_at?.toDate?.() || a.data.cut_at?.toDate?.() || 0));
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
    historyDoc(tx, { server_id: serverId, action: "INSERT", record_id: newRef.id, new_data: record, changed_by: uid });
    for (const row of existing.docs) {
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
  return { ok: true, id: newRef.id };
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
    const snap = await tx.get(recordsRef.where("boss_id", "==", bossId).where("server_id", "==", serverId));
    const rows = snap.docs.map(d => ({ ref: d.ref, id: d.id, data: d.data() }))
      .filter(x => !x.data.pending_delete_at)
      .sort((a,b) => new Date(b.data.updated_at?.toDate?.() || b.data.cut_at?.toDate?.() || 0) -
                      new Date(a.data.updated_at?.toDate?.() || a.data.cut_at?.toDate?.() || 0));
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
