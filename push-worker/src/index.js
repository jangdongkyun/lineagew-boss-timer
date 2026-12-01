const API_BASE = "https://firestore.googleapis.com/v1/projects/lineagew-boss-timer-seoul/databases/(default)/documents";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const FCM_SCOPE = "https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/firebase.messaging";

let cachedAccessToken = "";
let cachedTokenExpiry = 0;

function b64url(input) {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : new Uint8Array(input);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function pemBytes(pem) {
  const body = pem.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, "");
  const raw = atob(body);
  return Uint8Array.from(raw, c => c.charCodeAt(0)).buffer;
}
async function accessToken(env) {
  if (cachedAccessToken && Date.now() < cachedTokenExpiry - 60000) return cachedAccessToken;
  const sa = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON);
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = b64url(JSON.stringify({
    iss: sa.client_email, sub: sa.client_email, aud: TOKEN_URL,
    iat: now, exp: now + 3600, scope: FCM_SCOPE
  }));
  const unsigned = header + "." + claim;
  const key = await crypto.subtle.importKey(
    "pkcs8", pemBytes(sa.private_key),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]
  );
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned));
  const assertion = unsigned + "." + b64url(signature);
  const response = await fetch(TOKEN_URL, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion })
  });
  if (!response.ok) throw new Error("Google OAuth token error: " + response.status);
  const data = await response.json();
  cachedAccessToken = data.access_token;
  cachedTokenExpiry = Date.now() + Number(data.expires_in || 3600) * 1000;
  return cachedAccessToken;
}
function decodeValue(v) {
  if (!v) return null;
  if ("stringValue" in v) return v.stringValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return Number(v.doubleValue);
  if ("booleanValue" in v) return v.booleanValue;
  if ("nullValue" in v) return null;
  if ("timestampValue" in v) return v.timestampValue;
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(decodeValue);
  if ("mapValue" in v) return Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k,x]) => [k,decodeValue(x)]));
  return null;
}
function decodeDoc(doc) {
  const fields = Object.fromEntries(Object.entries(doc.fields || {}).map(([k,v]) => [k,decodeValue(v)]));
  return { id: doc.name.split("/").pop(), ...fields };
}
function encodeValue(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === "string") return { stringValue: v };
  if (typeof v === "boolean") return { booleanValue: v };
  if (Number.isInteger(v)) return { integerValue: String(v) };
  if (typeof v === "number") return { doubleValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(encodeValue) } };
  return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k,x]) => [k,encodeValue(x)])) } };
}
function encodeFields(obj) {
  return Object.fromEntries(Object.entries(obj).map(([k,v]) => [k,encodeValue(v)]));
}
async function firestoreRequest(env, path, init = {}) {
  const token = await accessToken(env);
  const response = await fetch(API_BASE + path, {
    ...init, headers: { authorization: "Bearer " + token, ...(init.headers || {}) }
  });
  if (!response.ok) throw new Error("Firestore " + response.status + ": " + (await response.text()).slice(0,500));
  if (response.status === 204) return null;
  return response.json();
}
async function queryCollection(env, name, filters) {
  const where = filters.length === 1 ? filters[0] : { compositeFilter: { op: "AND", filters } };
  const body = { structuredQuery: { from: [{ collectionId: name }], where } };
  const rows = await firestoreRequest(env, ":runQuery", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body)
  });
  return (rows || []).filter(x => x.document).map(x => decodeDoc(x.document));
}
function fieldEquals(field, value) {
  return { fieldFilter: { field: { fieldPath: field }, op: "EQUAL", value: encodeValue(value) } };
}
async function listCollection(env, name) {
  let pageToken = "", rows = [];
  do {
    const qs = new URLSearchParams({ pageSize: "1000" });
    if (pageToken) qs.set("pageToken", pageToken);
    const data = await firestoreRequest(env, "/" + name + "?" + qs);
    rows.push(...(data.documents || []).map(decodeDoc));
    pageToken = data.nextPageToken || "";
  } while (pageToken);
  return rows;
}
async function getDocument(env, path) {
  try { return decodeDoc(await firestoreRequest(env, "/" + path)); }
  catch (e) { if (String(e.message).includes("Firestore 404")) return null; throw e; }
}
async function writeDocument(env, path, data) {
  const fields = encodeFields(data);
  await firestoreRequest(env, "/" + path, {
    method: "PATCH", headers: { "content-type": "application/json" },
    body: JSON.stringify({ fields })
  });
}
function mondayIndex(date) { return (date.getUTCDay() + 6) % 7; }
function parseClock(value) {
  const m = String(value || "").match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]), min = Number(m[2]);
  if (h > 24 || min > 59 || (h === 24 && min !== 0)) return null;
  return { hour: h, minute: min };
}
function nextWeeklyDate(dayIndex, clock, from = new Date()) {
  // Cloudflare runs on UTC. Schedule rows are Asia/Seoul local time (UTC+9).
  const local = new Date(from.getTime() + 9*60*60*1000);
  local.setUTCSeconds(0,0);
  const delta = (dayIndex - mondayIndex(local) + 7) % 7;
  local.setUTCDate(local.getUTCDate() + delta);
  local.setUTCHours(clock.hour === 24 ? 0 : clock.hour, clock.minute, 0, 0);
  if (clock.hour === 24) local.setUTCDate(local.getUTCDate() + 1);
  let target = local.getTime() - 9*60*60*1000;
  if (target <= from.getTime()) target += 7*24*60*60*1000;
  return new Date(target);
}
function eventJobs(event) {
  const offsets = [
    ["5m", 300000], ["3m", 180000], ["1m", 60000], ["spawn", 0]
  ];
  return offsets.map(([key, ms]) => ({
    id: event.id + ":" + key, at: event.at - ms,
    event: { ...event, alert: key }
  })).filter(job => job.at > Date.now() + 1000);
}
function quietNow(settings, now = new Date()) {
  if (!settings.push_quiet_hours_enabled) return false;
  const start = String(settings.push_quiet_hours_start || "22:00").slice(0,5);
  const end = String(settings.push_quiet_hours_end || "08:00").slice(0,5);
  const clock = now.toLocaleTimeString("en-GB", { timeZone: "Asia/Seoul", hour: "2-digit", minute: "2-digit", hour12: false });
  return start > end ? clock >= start || clock < end : clock >= start && clock < end;
}
function timingEnabled(settings, alert) {
  const field = { "5m":"push_alert_5m", "3m":"push_alert_3m", "1m":"push_alert_1m", spawn:"push_alert_spawn" }[alert];
  return settings[field] === true;
}
function selectedForUser(event, settings) {
  const map = settings.push_boss_settings || {};
  if (event.category === "field") {
    if (map[String(event.bossId)] === false) return false;
    return true;
  }
  if (event.category === "fixed") {
    if (map.__fixed_enabled !== true) return false;
    return event.names.some(name => {
      const key = "fixed:" + event.rowIndex + ":" + event.dayIndex + ":" + encodeURIComponent(name);
      const legacy = "fixed:" + event.rowIndex + ":" + event.dayIndex;
      return (map[key] !== undefined ? map[key] : map[legacy]) !== false;
    });
  }
  if (event.category === "weekly") {
    if (map.__weekly_enabled !== true) return false;
    return event.rows.some(row => {
      const key = "weekly_day:" + event.dayIndex + ":" + row.id;
      return (map[key] !== undefined ? map[key] : map["weekly:" + row.id]) !== false;
    });
  }
  return false;
}
function selectedNamesForUser(event, settings) {
  if (event.category === "fixed") {
    const map = settings.push_boss_settings || {};
    return event.names.filter(name => {
      const key = "fixed:" + event.rowIndex + ":" + event.dayIndex + ":" + encodeURIComponent(name);
      const legacy = "fixed:" + event.rowIndex + ":" + event.dayIndex;
      return (map[key] !== undefined ? map[key] : map[legacy]) !== false;
    });
  }
  if (event.category === "weekly") {
    const map = settings.push_boss_settings || {};
    return event.rows.filter(row => {
      const key = "weekly_day:" + event.dayIndex + ":" + row.id;
      return (map[key] !== undefined ? map[key] : map["weekly:" + row.id]) !== false;
    }).map(row => row.boss_name);
  }
  return [event.bossName];
}
async function sendFCM(env, token, title, body, data) {
  const access = await accessToken(env);
  const response = await fetch("https://fcm.googleapis.com/v1/projects/lineagew-boss-timer-seoul/messages:send", {
    method: "POST",
    headers: { authorization: "Bearer " + access, "content-type": "application/json" },
    body: JSON.stringify({ message: {
      token, notification: { title, body },
      data: Object.fromEntries(Object.entries(data).map(([k,v]) => [k,String(v ?? "")])),
      webpush: { headers: { Urgency: "high" }, notification: { icon: "/assets/icon-192.png", badge: "/assets/icon-192.png", tag: data.eventId } }
    } })
  });
  if (!response.ok) throw new Error("FCM " + response.status + ": " + (await response.text()).slice(0,300));
}
async function dispatchEvent(env, event) {
  const [settingsRows, tokens] = await Promise.all([
    queryCollection(env, "user_alert_settings", [fieldEquals("push_enabled", true)]),
    queryCollection(env, "fcm_tokens", [fieldEquals("enabled", true)])
  ]);
  const settings = new Map(settingsRows.map(s => [s.user_id || s.id,s]));
  const candidateIds = [...new Set(tokens.map(t => t.user_id).filter(uid => settings.has(uid)))];
  const profiles = await Promise.all(candidateIds.map(uid => getDocument(env,"profiles/"+uid)));
  const active = new Map(profiles.filter(p => p && p.account_status === "active").map(p => [p.id,p]));
  const activeTokens = tokens.filter(t => active.has(t.user_id));
  const sent = [];
  for (const token of activeTokens) {
    const profile = active.get(token.user_id);
    const pref = settings.get(token.user_id);
    if (!pref || pref.push_enabled !== true || !timingEnabled(pref,event.alert) || quietNow(pref)) continue;
    if (event.category === "field" && Number(profile.last_server_id || 1) !== Number(event.serverId)) continue;
    if (!selectedForUser(event,pref)) continue;
    const names = selectedNamesForUser(event,pref);
    if (!names.length) continue;
    const marker = "sent_" + event.id + "_" + token.id;
    if (await getDocument(env, "push_delivery_log/" + marker)) continue;
    const when = event.alert === "spawn" ? "출현" : ({ "5m":"5분 전", "3m":"3분 전", "1m":"1분 전" })[event.alert];
    const title = event.category === "field" ? "필드보스 알림" : event.category === "fixed" ? "고정보스 알림" : "주간 룻권 알림";
    const body = names.join(", ") + " " + when + "입니다.";
    try {
      await sendFCM(env,token.token,title,body,{ eventId:event.id, category:event.category, serverId:event.serverId || "", bossName:names.join(", "), alert:event.alert });
      await writeDocument(env,"push_delivery_log/"+marker,{ event_id:event.id,user_id:token.user_id,device_id:token.id,sent_at:new Date().toISOString(),status:"sent" });
      sent.push(token.id);
    } catch (e) {
      console.error("FCM send failed",token.id,e.message);
    }
  }
  return { sent: sent.length };
}
async function verifyUser(env, request) {
  const auth = request.headers.get("authorization") || "";
  const idToken = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!idToken) throw new Error("로그인이 필요합니다.");
  const response = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=" + env.FIREBASE_WEB_API_KEY, {
    method: "POST", headers: { "content-type":"application/json" }, body: JSON.stringify({ idToken })
  });
  if (!response.ok) throw new Error("Firebase 로그인 인증에 실패했습니다.");
  const data = await response.json(), uid = data.users?.[0]?.localId;
  if (!uid) throw new Error("로그인 사용자를 확인할 수 없습니다.");
  const profile = await getDocument(env,"profiles/"+uid);
  if (!profile || profile.account_status !== "active") throw new Error("승인된 회원만 사용할 수 있습니다.");
  return { uid, profile };
}
async function scheduleFieldBoss(env, scheduler, bossId, serverId) {
  const [boss, rows] = await Promise.all([
    getDocument(env,"bosses/"+bossId),
    queryCollection(env,"cut_records",[fieldEquals("boss_id",String(bossId)),fieldEquals("server_id",Number(serverId))])
  ]);
  const clearPrefix = "field:"+serverId+":"+bossId+":";
  if (!boss || boss.is_active === false) {
    await scheduler.schedule([], clearPrefix);
    return;
  }
  const resetAt = boss.timer_reset_at ? new Date(boss.timer_reset_at).getTime() : 0;
  const activeRows = rows.filter(c => !c.pending_delete_at && new Date(c.cut_at).getTime() > resetAt)
    .sort((a,b) => new Date(b.cut_at) - new Date(a.cut_at));
  const last = activeRows[0];
  const base = last ? new Date(last.cut_at).getTime() : boss.initial_spawn_at ? new Date(boss.initial_spawn_at).getTime() : NaN;
  const interval = Number(boss.respawn_hours) * 3600000;
  if (!Number.isFinite(base) || !Number.isFinite(interval) || interval <= 0) {
    await scheduler.schedule([], clearPrefix);
    return;
  }
  let next = base + interval;
  while (next < Date.now() - 300000) next += interval;
  const event = { id:"field:"+serverId+":"+bossId+":"+next, category:"field", bossId:String(bossId), bossName:String(boss.name || bossId), serverId:Number(serverId), at:next, intervalMs:interval };
  await scheduler.schedule(eventJobs(event), clearPrefix);
}
async function scheduleWeekly(env, scheduler) {
  const [fixedDoc, weeklyRows] = await Promise.all([
    getDocument(env,"fixed_boss_schedule/1"), listCollection(env,"weekly_loot_schedule")
  ]);
  const fixedRows = Array.isArray(fixedDoc?.schedule) ? fixedDoc.schedule : [];
  await scheduler.schedule([], "fixed:");
  await scheduler.schedule([], "weekly:");
  const now = new Date();
  for (let day=0;day<7;day++) {
    for (let i=0;i<fixedRows.length;i++) {
      const row=fixedRows[i], clock=parseClock(row.time);
      const names=String(row.days?.[day] || "").split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
      if (!clock || !names.length) continue;
      const at=nextWeeklyDate(day,clock,now).getTime();
      await scheduler.schedule(eventJobs({ id:"fixed:"+i+":"+day+":"+at,category:"fixed",rowIndex:i,dayIndex:day,names,at }));
    }
    const dayRows=weeklyRows.filter(r=>Number(r.day_of_week)===day);
    const groups=new Map();
    for (const row of dayRows) {
      const clock=parseClock(row.spawn_time); if(!clock) continue;
      const at=nextWeeklyDate((day+6)%7,clock,now).getTime(); // weekly_loot_schedule uses JS weekday: Sun=0
      const key=String(at);
      if(!groups.has(key))groups.set(key,{at,rows:[]});
      groups.get(key).rows.push(row);
    }
    for (const group of groups.values()) {
      await scheduler.schedule(eventJobs({ id:"weekly:"+day+":"+group.at,category:"weekly",dayIndex:day,rows:group.rows,at:group.at }));
    }
  }
}
export class PushScheduler {
  constructor(state, env) { this.state=state; this.env=env; }
  async fetch(request) {
    const body=await request.json().catch(()=>({}));
    if (body.action === "schedule") await this.schedule(body.jobs || [], body.clearPrefix || "");
    return Response.json({ ok:true, nextAlarm:await this.state.storage.getAlarm() });
  }
  async schedule(jobs, clearPrefix = "") {
    if (clearPrefix) {
      const existing = await this.state.storage.list({prefix:"job:"+clearPrefix});
      for (const key of existing.keys()) await this.state.storage.delete(key);
    }
    for (const job of jobs) {
      if (!job.id || !Number.isFinite(job.at) || job.at <= Date.now()) continue;
      await this.state.storage.put("job:"+job.id,job);
    }
    await this.arm();
  }
  async arm() {
    const jobs=await this.state.storage.list({prefix:"job:"});
    let earliest=Infinity;
    for (const job of jobs.values()) earliest=Math.min(earliest,job.at);
    if (Number.isFinite(earliest)) await this.state.storage.setAlarm(Math.max(Date.now()+1000,earliest));
    else await this.state.storage.deleteAlarm();
  }
  async alarm() {
    const now=Date.now(), jobs=await this.state.storage.list({prefix:"job:"});
    for (const [key,job] of jobs) {
      if (job.at > now+500) continue;
      try {
        await dispatchEvent(this.env,job.event);
        await this.state.storage.delete(key);
        if (job.event.alert === "spawn") {
          let nextEvent = null;
          if (job.event.category === "field" && Number.isFinite(job.event.intervalMs)) {
            const at = job.event.at + job.event.intervalMs;
            nextEvent = { ...job.event, id:"field:"+job.event.serverId+":"+job.event.bossId+":"+at, at };
          } else if (job.event.category === "fixed" || job.event.category === "weekly") {
            const at = job.event.at + 7*24*60*60*1000;
            nextEvent = { ...job.event, id:job.event.category+":"+job.event.dayIndex+":"+at, at };
          }
          if (nextEvent) await this.schedule(eventJobs(nextEvent));
        }
      } catch (e) {
        console.error("scheduled push failed",job.id,e.message);
        job.at=Date.now()+5*60000;
        await this.state.storage.put(key,job);
      }
    }
    await this.arm();
  }
}
function corsResponse(request, response, env) {
  const origin = request.headers.get("Origin") || "";
  const allowed = String(env.ALLOWED_ORIGINS || "https://botam-lineagew-staging.web.app,https://botam-lineagew-staging.firebaseapp.com")
    .split(",").map(x => x.trim()).filter(Boolean);
  const headers = new Headers(response.headers);
  if (allowed.includes(origin)) {
    headers.set("access-control-allow-origin", origin);
    headers.set("access-control-allow-methods", "GET, POST, OPTIONS");
    headers.set("access-control-allow-headers", "authorization, content-type");
    headers.set("access-control-max-age", "86400");
    headers.append("vary", "Origin");
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
export default {
  async fetch(request, env) {
    const url=new URL(request.url);
    if (request.method==="OPTIONS") return corsResponse(request,new Response(null,{status:204}),env);
    if (request.method==="GET" && url.pathname==="/health") return corsResponse(request,Response.json({ok:true,service:"botam-push-worker"}),env);
    if (request.method!=="POST") return corsResponse(request,new Response("Not found",{status:404}),env);
    try {
      const {uid,profile}=await verifyUser(env,request);
      const body=await request.json();
      const id=env.PUSH_SCHEDULER.idFromName("global");
      const stub=env.PUSH_SCHEDULER.get(id);
      if (url.pathname==="/schedule/cut") {
        const bossId=String(body.bossId||"");
        const serverId=Number(body.serverId);
        if (!bossId || ![1,2,3].includes(serverId)) return corsResponse(request,Response.json({error:"보스 또는 서버 번호가 올바르지 않습니다."},{status:400}),env);
        await scheduleFieldBoss(env,{schedule:(jobs,clearPrefix)=>stub.fetch("https://scheduler/schedule",{method:"POST",body:JSON.stringify({action:"schedule",jobs,clearPrefix})})},bossId,serverId);
        return corsResponse(request,Response.json({ok:true}),env);
      }
      if (url.pathname==="/admin/rebuild") {
        if (profile.role!=="admin") return corsResponse(request,Response.json({error:"관리자만 실행할 수 있습니다."},{status:403}),env);
        await scheduleWeekly(env,{schedule:(jobs,clearPrefix)=>stub.fetch("https://scheduler/schedule",{method:"POST",body:JSON.stringify({action:"schedule",jobs,clearPrefix})})});
        const bosses=await listCollection(env,"bosses");
        for (const boss of bosses.filter(b=>b.is_active!==false)) for (const serverId of [1,2,3]) await scheduleFieldBoss(env,{schedule:(jobs,clearPrefix)=>stub.fetch("https://scheduler/schedule",{method:"POST",body:JSON.stringify({action:"schedule",jobs,clearPrefix})})},boss.id,serverId);
        return corsResponse(request,Response.json({ok:true,message:"예약을 등록했습니다."}),env);
      }
      return corsResponse(request,new Response("Not found",{status:404}),env);
    } catch(e) {
      console.error(e);
      return corsResponse(request,Response.json({error:e.message||"요청 처리 실패"},{status:400}),env);
    }
  }
};
