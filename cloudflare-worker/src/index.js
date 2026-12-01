const PROJECT_ID = "lineagew-boss-timer-seoul";
const ALERTS = [
  { key: "5m", offsetMs: 300000, setting: "push_alert_5m" },
  { key: "3m", offsetMs: 180000, setting: "push_alert_3m" },
  { key: "1m", offsetMs: 60000, setting: "push_alert_1m" },
  { key: "30s", offsetMs: 30000, setting: "push_alert_30s" },
  { key: "spawn", offsetMs: 0, setting: "push_alert_spawn" }
];
const SEOUL_OFFSET_MS = 9 * 60 * 60 * 1000;
let cachedAccessToken = "";
let cachedAccessTokenUntil = 0;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders() });
    if (request.method === "GET" && url.pathname === "/health") {
      return json({ ok: true, mode: "FCM_HTTP_V1", actual_push_enabled: true });
    }
    if (request.method === "GET" && url.pathname === "/firebase-check") {
      try {
        const uid = await verifyFirebaseUser(request, env);
        const profile = await getDocument(env, "profiles", uid);
        return json({
          ok: true,
          firebase_auth: true,
          firestore_read: true,
          profile_found: Boolean(profile),
          account_active: profile?.account_status === "active",
          actual_push_sent: false
        });
      } catch (error) {
        console.error("BOTAM_FIREBASE_CHECK_FAILED", error?.message || String(error));
        return json({ ok: false, firebase_auth: false, firestore_read: false, error: String(error?.message || error) }, 401);
      }
    }
    if (request.method !== "POST" || url.pathname !== "/schedule-cut") {
      return json({ error: "Not found" }, 404);
    }
    let failureStage = "firebase_token_verification";
    try {
      const uid = await verifyFirebaseUser(request, env);
      failureStage = "request_body";
      const body = await request.json();
      const serverId = Number(body.serverId);
      const bossId = String(body.bossId || "");
      failureStage = "firestore_read";
      const [profile, boss, cuts] = await Promise.all([
        getDocument(env, "profiles", uid),
        getDocument(env, "bosses", bossId),
        listCollection(env, "cut_records")
      ]);
      if (!profile || profile.account_status !== "active" || Number(profile.last_server_id) !== serverId) {
        return json({ error: "Active member and selected server required" }, 403);
      }
      if (!boss || boss.is_active === false) return json({ error: "Boss not found or inactive" }, 404);
      const latest = cuts
        .filter(c => String(c.boss_id) === bossId && Number(c.server_id) === serverId && !c.pending_delete_at)
        .sort((a, b) => new Date(b.updated_at || b.cut_at) - new Date(a.updated_at || a.cut_at))[0];
      if (!latest) return json({ ok: true, scheduled: 0, reason: "No active cut to schedule" });
      const cutRecordId = latest.id;
      const cutAt = new Date(latest.cut_at).getTime();
      if (!Number.isFinite(cutAt)) return json({ error: "Latest cut time is invalid" }, 400);
      const nextAt = calculateNextAt(boss, cutAt);
      if (!nextAt) return json({ ok: true, scheduled: 0, reason: "No valid respawn interval" });
      const now = Date.now();
      let scheduled = 0;
      failureStage = "cloudflare_queue_send";
      for (const alert of ALERTS) {
        const deliverAt = nextAt - alert.offsetMs;
        if (deliverAt <= now) continue;
        await enqueueAt(env, {
          type: "field_boss_alert",
          serverId,
          bossId,
          cutRecordId,
          cutAt: new Date(cutAt).toISOString(),
          eventAt: new Date(nextAt).toISOString(),
          alert: alert.key
        }, deliverAt);
        scheduled++;
      }
      return json({
        ok: true,
        mode: "FCM_HTTP_V1",
        actual_push_enabled: true,
        scheduled,
        server_id: serverId,
        boss_id: bossId,
        next_spawn_at: new Date(nextAt).toISOString()
      });
    } catch (error) {
      console.error("BOTAM_QUEUE_SCHEDULE_FAILED", JSON.stringify({
        stage: failureStage,
        message: String(error?.message || error),
        stack: error?.stack || null
      }));
      return json({
        error: String(error?.message || error),
        stage: failureStage
      }, 500);
    }
  },

  async queue(batch, env) {
    for (const message of batch.messages) {
      try {
        await processScheduledAlert(env, message.body);
        message.ack();
      } catch (error) {
        console.error("BOTAM_QUEUE_MESSAGE_FAILED", error?.stack || String(error));
        message.retry();
      }
    }
  }
};

function corsHeaders() {
  return {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "authorization, content-type",
    "access-control-max-age": "86400"
  };
}

function json(value, status = 200) {
  return new Response(JSON.stringify(value, null, 2), {
    status,
    headers: { ...corsHeaders(), "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
}

function decodeValue(value) {
  if (!value || typeof value !== "object") return value;
  if ("stringValue" in value) return value.stringValue;
  if ("integerValue" in value) return Number(value.integerValue);
  if ("doubleValue" in value) return Number(value.doubleValue);
  if ("booleanValue" in value) return value.booleanValue;
  if ("timestampValue" in value) return value.timestampValue;
  if ("nullValue" in value) return null;
  if ("arrayValue" in value) return (value.arrayValue.values || []).map(decodeValue);
  if ("mapValue" in value) return decodeFields(value.mapValue.fields || {});
  return value;
}
function decodeFields(fields) {
  return Object.fromEntries(Object.entries(fields || {}).map(([key, value]) => [key, decodeValue(value)]));
}
function decodeDocument(document) {
  return { id: document.name.split("/").pop(), ...decodeFields(document.fields || {}) };
}

async function verifyFirebaseUser(request, env) {
  const authorization = request.headers.get("authorization") || "";
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  if (!match) throw new Error("Firebase sign-in token required.");
  if (!env.FIREBASE_WEB_API_KEY) throw new Error("FIREBASE_WEB_API_KEY is not configured.");
  const response = await fetch(
    "https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=" + encodeURIComponent(env.FIREBASE_WEB_API_KEY),
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ idToken: match[1] })
    }
  );
  const data = await response.json();
  if (!response.ok || !data.users?.[0]?.localId) throw new Error("Firebase authentication failed.");
  return data.users[0].localId;
}

async function googleAccessToken(env) {
  if (cachedAccessToken && Date.now() < cachedAccessTokenUntil - 60000) return cachedAccessToken;
  if (!env.FIREBASE_SERVICE_ACCOUNT) throw new Error("Cloudflare secret FIREBASE_SERVICE_ACCOUNT is missing.");
  const account = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT);
  if (!account.client_email || !account.private_key) throw new Error("Service account JSON is incomplete.");
  const encode = value => btoa(String.fromCharCode(...new TextEncoder().encode(value)))
    .replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  const now = Math.floor(Date.now() / 1000);
  const header = encode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = encode(JSON.stringify({
    iss: account.client_email,
    scope: "https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/firebase.messaging",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600
  }));
  const pem = account.private_key.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, "");
  const keyBytes = Uint8Array.from(atob(pem), char => char.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", keyBytes, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const signingInput = header + "." + claim;
  const signature = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(signingInput)));
  const jwt = signingInput + "." + btoa(String.fromCharCode(...signature))
    .replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwt })
  });
  const result = await response.json();
  if (!response.ok || !result.access_token) throw new Error("Google OAuth failed: " + JSON.stringify(result));
  cachedAccessToken = result.access_token;
  cachedAccessTokenUntil = Date.now() + Number(result.expires_in || 3600) * 1000;
  return cachedAccessToken;
}

async function firestoreRequest(env, path) {
  const token = await googleAccessToken(env);
  const response = await fetch("https://firestore.googleapis.com/v1/projects/" + PROJECT_ID + "/databases/(default)/documents/" + path, {
    headers: { authorization: "Bearer " + token }
  });
  const data = await response.json();
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("Firestore request failed: " + JSON.stringify(data));
  return data;
}
async function getDocument(env, collection, id) {
  const data = await firestoreRequest(env, collection + "/" + encodeURIComponent(id));
  return data ? decodeDocument(data) : null;
}
async function listCollection(env, collection) {
  const all = [];
  let pageToken = "";
  do {
    const suffix = collection + "?pageSize=1000" + (pageToken ? "&pageToken=" + encodeURIComponent(pageToken) : "");
    const data = await firestoreRequest(env, suffix);
    if (!data) return all;
    all.push(...(data.documents || []).map(decodeDocument));
    pageToken = data.nextPageToken || "";
  } while (pageToken);
  return all;
}

function calculateNextAt(boss, cutAt) {
  const interval = Number(boss.respawn_hours) * 3600000;
  if (!Number.isFinite(interval) || interval <= 0 || !Number.isFinite(cutAt)) return null;
  let next = cutAt + interval;
  const now = Date.now();
  while (next < now - 300000) next += interval;
  return next;
}
async function enqueueAt(env, payload, deliverAt) {
  const remaining = Math.max(1, Math.ceil((deliverAt - Date.now()) / 1000));
  const delaySeconds = Math.min(86400, remaining);
  await env.BOTAM_ALERT_QUEUE.send({ ...payload, deliverAt }, { delaySeconds });
}
function localParts(epoch) {
  const date = new Date(epoch + SEOUL_OFFSET_MS);
  return {
    hour: date.getUTCHours(),
    minute: date.getUTCMinutes()
  };
}
function quietNow(settings, now) {
  if (settings.push_quiet_hours_enabled !== true) return false;
  const parse = value => {
    const match = String(value || "").match(/^(\d{2}):(\d{2})$/);
    return match ? Number(match[1]) * 60 + Number(match[2]) : null;
  };
  const start = parse(settings.push_quiet_hours_start || "22:00");
  const end = parse(settings.push_quiet_hours_end || "08:00");
  if (start === null || end === null || start === end) return false;
  const parts = localParts(now), current = parts.hour * 60 + parts.minute;
  return start < end ? current >= start && current < end : current >= start || current < end;
}
async function sendFcmMessage(env, deviceToken, message) {
  const accessToken = await googleAccessToken(env);
  const response = await fetch(
    "https://fcm.googleapis.com/v1/projects/" + PROJECT_ID + "/messages:send",
    {
      method: "POST",
      headers: {
        authorization: "Bearer " + accessToken,
        "content-type": "application/json"
      },
      body: JSON.stringify({ message: { token: deviceToken, ...message } })
    }
  );
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error("FCM HTTP " + response.status + ": " + JSON.stringify(result));
  }
  return result;
}

async function processScheduledAlert(env, payload) {
  if (!payload || payload.type !== "field_boss_alert") throw new Error("Unknown queue message.");
  const deliverAt = Number(payload.deliverAt);
  if (!Number.isFinite(deliverAt)) throw new Error("Invalid scheduled delivery time.");
  const now = Date.now();
  if (deliverAt > now + 1500) {
    await enqueueAt(env, payload, deliverAt);
    return;
  }

  const [boss, cuts, profiles, tokens, settings] = await Promise.all([
    getDocument(env, "bosses", payload.bossId),
    listCollection(env, "cut_records"),
    listCollection(env, "profiles"),
    listCollection(env, "fcm_tokens"),
    listCollection(env, "user_alert_settings")
  ]);
  if (!boss || boss.is_active === false) return;
  const latest = cuts
    .filter(c => String(c.boss_id) === String(payload.bossId)
      && Number(c.server_id) === Number(payload.serverId) && !c.pending_delete_at)
    .sort((a, b) => new Date(b.updated_at || b.cut_at) - new Date(a.updated_at || a.cut_at))[0];
  if (!latest || latest.id !== payload.cutRecordId
      || new Date(latest.cut_at).getTime() !== new Date(payload.cutAt).getTime()) {
    console.log("BOTAM_STALE_ALERT_SKIPPED", JSON.stringify(payload));
    return;
  }
  const expectedEventAt = calculateNextAt(boss, new Date(latest.cut_at).getTime());
  if (!expectedEventAt || Math.abs(expectedEventAt - new Date(payload.eventAt).getTime()) > 1000) {
    console.log("BOTAM_CHANGED_SPAWN_SKIPPED", JSON.stringify(payload));
    return;
  }

  const alert = ALERTS.find(item => item.key === payload.alert);
  if (!alert) return;
  const settingsByUser = new Map(settings.map(row => [row.id, row]));
  const tokensByUser = new Map();
  for (const token of tokens) {
    if (token.enabled === true && token.user_id && token.token) {
      if (!tokensByUser.has(token.user_id)) tokensByUser.set(token.user_id, []);
      tokensByUser.get(token.user_id).push(token);
    }
  }
  const recipients = [];
  for (const profile of profiles) {
    if (profile.account_status !== "active" || Number(profile.last_server_id) !== Number(payload.serverId)) continue;
    const userSettings = settingsByUser.get(profile.id);
    if (!userSettings || userSettings.push_enabled !== true || userSettings[alert.setting] === false) continue;
    if (quietNow(userSettings, now)) continue;
    if (userSettings.push_boss_settings?.[String(payload.bossId)] === false) continue;
    const devices = tokensByUser.get(profile.id) || [];
    if (devices.length) recipients.push({ user_id: profile.id, devices });
  }
  const bossName = String(boss.name || boss.boss_name || payload.bossId);
  const title = "LINEAGE W · 보스 출현 알림";
  const minutes = alert.key === "5m" ? "5분 후" : alert.key === "3m" ? "3분 후" : alert.key === "1m" ? "1분 후" : alert.key === "30s" ? "30초 후" : "지금";
  const body = bossName + " 출현 예정 (" + minutes + ")";
  let sent = 0, failed = 0;
  for (const recipient of recipients) {
    for (const device of recipient.devices) {
      try {
        await sendFcmMessage(env, device.token, {
          notification: { title, body },
          data: {
            type: "field_boss_alert",
            bossId: String(payload.bossId),
            bossName,
            serverId: String(payload.serverId),
            alert: String(payload.alert),
            eventAt: String(payload.eventAt),
            url: "/"
          },
          webpush: { notification: { icon: "/icon-192.png", badge: "/icon-192.png", tag: "botam-" + payload.serverId + "-" + payload.bossId + "-" + payload.alert } }
        });
        sent++;
      } catch (error) {
        failed++;
        console.error("BOTAM_FCM_SEND_FAILED", JSON.stringify({
          user_id: recipient.user_id,
          token_id: device.id,
          message: String(error?.message || error)
        }));
      }
    }
  }
  console.log("BOTAM_FCM_SEND_RESULT", JSON.stringify({
    mode: "FCM_HTTP_V1",
    actual_push_sent: true,
    checked_at: new Date(now).toISOString(),
    event: { boss: bossName, server_id: payload.serverId, alert: payload.alert, spawn_at: payload.eventAt },
    recipient_count: recipients.length,
    device_count: recipients.reduce((sum, row) => sum + row.devices.length, 0),
    sent,
    failed
  }));
}
