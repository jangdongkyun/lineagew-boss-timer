const PROJECT_ID = "lineagew-boss-timer-seoul";
const TZ_OFFSET_MS = 9 * 60 * 60 * 1000;
const ALERTS = [{key:"5m",ms:300000,field:"push_alert_5m"},{key:"1m",ms:60000,field:"push_alert_1m"},{key:"spawn",ms:0,field:"push_alert_spawn"}];

let cachedAccessToken = "";
let cachedAccessTokenUntil = 0;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/health") {
      return json({ok:true, mode:"dry-run", project:PROJECT_ID, cron:"* * * * *"});
    }
    if (url.pathname !== "/dry-run") return json({error:"Not found"},404);
    if (!env.BOTAM_TEST_KEY || request.headers.get("x-botam-test-key") !== env.BOTAM_TEST_KEY) {
      return json({error:"Unauthorized"},401);
    }
    try {
      const report = await buildDryRunReport(env, Date.now());
      return json(report);
    } catch (error) {
      console.error("BOTAM_DRY_RUN_FAILED", error?.stack || String(error));
      return json({ok:false,error:String(error?.message || error)},500);
    }
  },
  async scheduled(_event, env, ctx) {
    ctx.waitUntil((async()=>{
      try {
        const report = await buildDryRunReport(env, Date.now());
        console.log("BOTAM_DRY_RUN", JSON.stringify(report));
      } catch(error) {
        console.error("BOTAM_DRY_RUN_FAILED", error?.stack || String(error));
      }
    })());
  }
};

function json(data,status=200) {
  return new Response(JSON.stringify(data,null,2),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}});
}
function decodeValue(v) {
  if (!v || typeof v !== "object") return v;
  if ("stringValue" in v) return v.stringValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return Number(v.doubleValue);
  if ("booleanValue" in v) return v.booleanValue;
  if ("timestampValue" in v) return v.timestampValue;
  if ("nullValue" in v) return null;
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(decodeValue);
  if ("mapValue" in v) return decodeFields(v.mapValue.fields || {});
  return v;
}
function decodeFields(fields) {
  return Object.fromEntries(Object.entries(fields || {}).map(([k,v])=>[k,decodeValue(v)]));
}
function decodeDocument(doc) {
  return {id:doc.name.split("/").pop(),...decodeFields(doc.fields || {})};
}
async function googleAccessToken(env) {
  if (cachedAccessToken && Date.now() < cachedAccessTokenUntil - 60000) return cachedAccessToken;
  if (!env.FIREBASE_SERVICE_ACCOUNT) throw new Error("Cloudflare Secret FIREBASE_SERVICE_ACCOUNT is missing.");
  const sa = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT);
  if (!sa.client_email || !sa.private_key) throw new Error("Service account JSON needs client_email and private_key.");
  const now = Math.floor(Date.now()/1000);
  const enc = value => btoa(String.fromCharCode(...new TextEncoder().encode(value))).replace(/=/g,"").replace(/\\+/g,"-").replace(/\\//g,"_");
  const header = enc(JSON.stringify({alg:"RS256",typ:"JWT"}));
  const claim = enc(JSON.stringify({iss:sa.client_email,scope:"https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/firebase.messaging",aud:"https://oauth2.googleapis.com/token",iat:now,exp:now+3600}));
  const pem = sa.private_key.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\\s/g,"");
  const binary = Uint8Array.from(atob(pem),c=>c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8",binary,{name:"RSASSA-PKCS1-v1_5",hash:"SHA-256"},false,["sign"]);
  const data = new TextEncoder().encode(header+"."+claim);
  const signature = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5",key,data));
  const jwt = header+"."+claim+"."+btoa(String.fromCharCode(...signature)).replace(/=/g,"").replace(/\\+/g,"-").replace(/\\//g,"_");
  const response = await fetch("https://oauth2.googleapis.com/token",{method:"POST",headers:{"content-type":"application/x-www-form-urlencoded"},body:new URLSearchParams({grant_type:"urn:ietf:params:oauth:grant-type:jwt-bearer",assertion:jwt})});
  const body = await response.json();
  if (!response.ok || !body.access_token) throw new Error("Google OAuth failed: "+JSON.stringify(body));
  cachedAccessToken=body.access_token;
  cachedAccessTokenUntil=Date.now()+Number(body.expires_in||3600)*1000;
  return cachedAccessToken;
}
async function listCollection(env, collectionId) {
  const token = await googleAccessToken(env);
  const all=[];
  let pageToken="";
  do {
    const u=new URL("https://firestore.googleapis.com/v1/projects/"+PROJECT_ID+"/databases/(default)/documents/"+collectionId);
    u.searchParams.set("pageSize","1000");
    if(pageToken)u.searchParams.set("pageToken",pageToken);
    const response=await fetch(u,{headers:{authorization:"Bearer "+token}});
    const body=await response.json();
    if(!response.ok)throw new Error("Firestore read "+collectionId+" failed: "+JSON.stringify(body));
    all.push(...(body.documents||[]).map(decodeDocument));
    pageToken=body.nextPageToken||"";
  } while(pageToken);
  return all;
}
function localParts(epoch) {
  const d=new Date(epoch+TZ_OFFSET_MS);
  return {year:d.getUTCFullYear(),month:d.getUTCMonth()+1,day:d.getUTCDate(),hour:d.getUTCHours(),minute:d.getUTCMinutes(),second:d.getUTCSeconds(),weekday:(d.getUTCDay()+6)%7};
}
function localDateKey(epoch) {
  const p=localParts(epoch);
  return [p.year,String(p.month).padStart(2,"0"),String(p.day).padStart(2,"0")].join("-");
}
function localTimeToEpoch(dateKey,time) {
  const m=String(time||"").match(/^(\\d{1,2}):(\\d{2})$/);
  if(!m)return null;
  let hh=Number(m[1]),mm=Number(m[2]);
  if(hh===24 && mm===0){hh=0;const [y,mo,d]=dateKey.split("-").map(Number);const next=new Date(Date.UTC(y,mo-1,d)+86400000);return Date.UTC(next.getUTCFullYear(),next.getUTCMonth(),next.getUTCDate(),0,0)-TZ_OFFSET_MS;}
  if(hh>23||mm>59)return null;
  const [y,mo,d]=dateKey.split("-").map(Number);
  return Date.UTC(y,mo-1,d,hh,mm)-TZ_OFFSET_MS;
}
function sameBossId(a,b){return String(a)===String(b);}
function latestCut(cuts,boss,serverId) {
  const resetAt=boss.timer_reset_at?new Date(boss.timer_reset_at).getTime():0;
  return cuts.filter(c=>sameBossId(c.boss_id,boss.id)&&Number(c.server_id)===Number(serverId)&&Number.isFinite(new Date(c.cut_at).getTime())&&new Date(c.cut_at).getTime()>resetAt&&!c.pending_delete_at)
    .sort((a,b)=>new Date(b.cut_at)-new Date(a.cut_at))[0]||null;
}
function nextBossAt(boss,cuts,serverId,now) {
  const last=latestCut(cuts,boss,serverId);
  const base=last?new Date(last.cut_at).getTime():(boss.initial_spawn_at?new Date(boss.initial_spawn_at).getTime():NaN);
  const interval=Number(boss.respawn_hours)*3600000;
  if(!Number.isFinite(base)||!Number.isFinite(interval)||interval<=0)return null;
  let next=base+interval;
  while(next<now-300000)next+=interval;
  return next;
}
function dueTiming(eventAt,minuteStart) {
  return ALERTS.filter(a=>eventAt-a.ms>=minuteStart && eventAt-a.ms<minuteStart+60000);
}
function settingAllows(settings,timing) {
  return settings?.push_enabled===true && settings?.[timing.field]!==false;
}
function isQuiet(settings,epoch) {
  if(settings?.push_quiet_hours_enabled!==true)return false;
  const start=String(settings.push_quiet_hours_start||"22:00").slice(0,5);
  const end=String(settings.push_quiet_hours_end||"08:00").slice(0,5);
  const p=localParts(epoch), current=p.hour*60+p.minute;
  const parse=s=>{const m=s.match(/^(\\d{2}):(\\d{2})$/);return m?Number(m[1])*60+Number(m[2]):null;};
  const a=parse(start),b=parse(end);
  if(a===null||b===null||a===b)return false;
  return a<b?(current>=a&&current<b):(current>=a||current<b);
}
function makeCandidate(list,kind,name,eventAt,timing,serverId,sourceId) {
  list.push({kind,name,event_at:new Date(eventAt).toISOString(),alert:timing.key,scheduled_for:new Date(eventAt-timing.ms).toISOString(),server_id:serverId??null,source_id:sourceId??null});
}
async function buildDryRunReport(env,now) {
  const [bosses,cuts,profiles,tokens,settingsDocs,fixedDocs,weeklyRows]=await Promise.all([
    listCollection(env,"bosses"),listCollection(env,"cut_records"),listCollection(env,"profiles"),
    listCollection(env,"fcm_tokens"),listCollection(env,"user_alert_settings"),
    listCollection(env,"fixed_boss_schedule"),listCollection(env,"weekly_loot_schedule")
  ]);
  const minuteStart=Math.floor(now/60000)*60000;
  const today=localDateKey(now), weekday=localParts(now).weekday;
  const activeBosses=bosses.filter(b=>b.is_active===undefined||b.is_active===null||b.is_active===true);
  const profilesById=new Map(profiles.map(p=>[p.id,p]));
  const settingsById=new Map(settingsDocs.map(s=>[s.id,s]));
  const tokensByUser=new Map();
  for(const t of tokens)if(t.enabled===true&&t.user_id&&t.token){if(!tokensByUser.has(t.user_id))tokensByUser.set(t.user_id,[]);tokensByUser.get(t.user_id).push(t);}
  const events=[];
  for(const serverId of [1,2,3])for(const boss of activeBosses){
    const eventAt=nextBossAt(boss,cuts,serverId,now);
    if(eventAt===null)continue;
    for(const timing of dueTiming(eventAt,minuteStart))makeCandidate(events,"field",boss.name||boss.boss_name||boss.id,eventAt,timing,serverId,boss.id);
  }
  const fixedDoc=fixedDocs.find(d=>d.id==="1")||fixedDocs[0];
  const fixedRows=Array.isArray(fixedDoc?.schedule)?fixedDoc.schedule:[];
  for(let rowIndex=0;rowIndex<fixedRows.length;rowIndex++){
    const row=fixedRows[rowIndex], time=String(row.time||"").trim();
    const eventAt=localTimeToEpoch(today,time);
    if(eventAt===null)continue;
    const names=String(row.days?.[weekday]||"").split(/\\r?\\n/).map(x=>x.trim()).filter(Boolean);
    for(const name of names)for(const timing of dueTiming(eventAt,minuteStart))makeCandidate(events,"fixed",name,eventAt,timing,null,"fixed:"+rowIndex+":"+weekday);
  }
  for(const row of weeklyRows){
    if(Number(row.day_of_week)!==weekday)continue;
    const eventAt=localTimeToEpoch(today,row.spawn_time);
    if(eventAt===null)continue;
    for(const timing of dueTiming(eventAt,minuteStart))makeCandidate(events,"weekly",row.boss_name||row.name||row.id,eventAt,timing,null,row.id);
  }
  const recipientSummary=[];
  for(const event of events){
    let memberCount=0,deviceCount=0;
    for(const [uid,profile] of profilesById){
      if(profile.account_status!=="active")continue;
      if(event.kind==="field"&&Number(profile.last_server_id)!==Number(event.server_id))continue;
      const s=settingsById.get(uid);
      if(!settingAllows(s,event.alert==="5m"?{field:"push_alert_5m",key:"5m"}:event.alert==="1m"?{field:"push_alert_1m",key:"1m"}:{field:"push_alert_spawn",key:"spawn"}))continue;
      if(isQuiet(s,now))continue;
      const ps=s.push_boss_settings||{};
      if(event.kind==="field"&&ps[String(event.source_id)]===false)continue;
      if(event.kind==="fixed"){
        if(ps.__fixed_enabled!==true)continue;
        const parts=String(event.source_id).split(":");
        const rowIndex=parts[1],day=parts[2];
        const selected=String(event.name);
        const key="fixed:"+rowIndex+":"+day+":"+encodeURIComponent(selected);
        const legacy="fixed:"+rowIndex+":"+day;
        if((ps[key]!==undefined?ps[key]:ps[legacy])===false)continue;
      }
      if(event.kind==="weekly"){
        if(ps.__weekly_enabled!==true)continue;
        const key="weekly_day:"+weekday+":"+event.source_id;
        if((ps[key]!==undefined?ps[key]:ps["weekly:"+event.source_id])===false)continue;
      }
      const deviceTokens=tokensByUser.get(uid)||[];
      if(!deviceTokens.length)continue;
      memberCount++;deviceCount+=deviceTokens.length;
    }
    recipientSummary.push({...event,eligible_members:memberCount,eligible_devices:deviceCount});
  }
  return {
    ok:true,mode:"DRY_RUN_ONLY",actual_push_sent:false,
    checked_at:new Date(now).toISOString(),timezone:"Asia/Seoul",
    collections:{bosses:bosses.length,cut_records:cuts.length,active_profiles:profiles.filter(p=>p.account_status==="active").length,enabled_fcm_tokens:tokens.filter(t=>t.enabled===true&&!!t.token&&!!t.user_id).length,alert_settings:settingsDocs.length,fixed_schedule_docs:fixedDocs.length,weekly_schedule_rows:weeklyRows.length},
    due_event_count:events.length,
    events:recipientSummary.slice(0,250),
    note:"This worker only calculates recipients. It does not send FCM messages or write delivery logs."
  };
}
