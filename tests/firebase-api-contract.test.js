import fs from "node:fs";

const html = fs.readFileSync("index.html", "utf8");
const bridge = fs.readFileSync("supabase-main-bridge.js", "utf8");
const data = fs.readFileSync("supabase-data.js", "utf8");
const auth = fs.readFileSync("firebase-auth.js", "utf8");
const config = fs.readFileSync("firebase-config.js", "utf8");
const sw = fs.readFileSync("sw.js", "utf8");

if (!html.includes('import("./supabase-main-bridge.js")')) {
  throw new Error("The app must load the Supabase-only data bridge.");
}
const dataImport = bridge.match(/import\s*\{([^}]*)\}\s*from\s*["']\.\/supabase-data\.js["']/);
const authImport = bridge.match(/import\s*\{([^}]*)\}\s*from\s*["']\.\/firebase-auth\.js["']/);
const apiMatch = bridge.match(/const\s+api\s*=\s*\{([\s\S]*?)\n\};/);
if (!dataImport || !authImport || !apiMatch) throw new Error("Supabase bridge imports/API block not found.");

const imported = new Set();
for (const match of [dataImport, authImport]) {
  for (const name of match[1].split(",").map(x => x.trim()).filter(Boolean)) imported.add(name);
}
const aliases = new Map([
  ["signIn","firebaseSignIn"],["signOut","firebaseSignOut"],
  ["watchAuth","watchFirebaseAuth"],["changePassword","firebaseChangePassword"]
]);
const exposed = new Set();
for (const item of apiMatch[1].split(",")) {
  const entry = item.trim();
  if (!entry) continue;
  const [key, value] = entry.split(":").map(x => x.trim());
  const apiKey = value ? key : key;
  const sourceName = value || aliases.get(key) || key;
  exposed.add(apiKey);
  if (!imported.has(sourceName)) throw new Error("Bridge exposes an unimported function: " + apiKey + " -> " + sourceName);
}
const used = new Set([...html.matchAll(/(?:api|window\.botamFirebaseAPI)(?:\?\.|\.)([A-Za-z_$][\w$]*)/g)].map(m => m[1]));
const optionalApi = new Set(["watchMemberAccessRequests"]);
const missing = [...used].filter(name => !exposed.has(name) && !optionalApi.has(name));
if (missing.length) throw new Error("Supabase API bridge is missing methods: " + missing.join(", "));
console.log("Supabase API bridge contract passed: " + used.size + " UI API calls are exposed.");

if (/firebase-firestore|firebase-functions|mirrorCutToSupabase|cut_records|window\.botamFirebase\?\.db/.test(data)) {
  throw new Error("Supabase data layer still contains Firebase cut/data access.");
}
if (/firebase-firestore|firebase-functions|getFirestore/.test(config)) {
  throw new Error("Firebase config must be authentication-only.");
}
if (/firebase-firestore|firebase-functions|firebase-data\.js/.test(auth)) {
  throw new Error("Firebase auth adapter must not read Firestore data.");
}
if (html.includes('src="./firebase-config.js"') || bridge.includes('firebase-config.js')) {
  throw new Error("Firebase must not initialize during normal Supabase app startup.");
}
if (!auth.includes("supabaseSignIn") || !auth.includes("FIREBASE_FALLBACK_FLAG")) {
  throw new Error("Supabase Auth must be primary with a lazy legacy Firebase fallback.");
}
if (fs.existsSync("supabase-shadow.js")) {
  throw new Error("Firebase shadow mirroring client must remain removed.");
}
if (!/rpc\(["']botam_register_boss_cut["']/.test(data) ||
    !/from\(["']botam_live_cuts["']\)/.test(data)) {
  throw new Error("Cut registration and realtime reads must use Supabase botam_live_cuts.");
}
if (!/addEventListener\(["']push["']/.test(sw)) {
  throw new Error("Service worker is missing the Web Push event handler.");
}
const timerFunction = html.match(/function updateTimers\(\)\s*\{([\s\S]*?)\n\}/);
if (!timerFunction || /checkVoice\(/.test(timerFunction[1])) {
  throw new Error("Field-boss alerts must not be polled from the one-second UI timer.");
}
if (!/function scheduleForegroundBossAlerts\(/.test(html) ||
    !/setTimeout\(/.test(html)) {
  throw new Error("Foreground alerts must be scheduled as one-shot timers.");
}
if (/SINGLE_SERVER_ID|serverSelector/.test(html)) {
  throw new Error("Legacy server selection must not return.");
}
if (fs.existsSync("cloudflare-worker")) {
  throw new Error("Retired Cloudflare Worker assets must remain removed.");
}
console.log("Supabase-only cut, push, and one-shot timer contract passed.");
