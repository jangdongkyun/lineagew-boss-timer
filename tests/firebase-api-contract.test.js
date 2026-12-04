import fs from "node:fs";

const html = fs.readFileSync("index.html", "utf8");
const bridge = fs.readFileSync("firebase-main-bridge.js", "utf8");

const importMatch = bridge.match(/import\s*\{([^}]*)\}\s*from\s*["']\.\/firebase-data\.js["']/);
const apiMatch = bridge.match(/const\s+api\s*=\s*\{([\s\S]*?)\n\};/);
if (!importMatch || !apiMatch) throw new Error("Firebase data import/API block not found");

const imported = new Set(importMatch[1].split(",").map(x => x.trim()).filter(Boolean));
const messagingImport = bridge.match(/import\s*\{([^}]*)\}\s*from\s*["']\.\/firebase-messaging\.js["']/);
if (messagingImport) {
  for (const name of messagingImport[1].split(",").map(x => x.trim()).filter(Boolean)) imported.add(name);
}
const exposed = new Set();
for (const item of apiMatch[1].split(",")) {
  const key = item.trim().match(/^([A-Za-z_$][\w$]*)/);
  if (key) exposed.add(key[1]);
}

const used = new Set([...html.matchAll(/(?:api|window\.botamFirebaseAPI)\.([A-Za-z_$][\w$]*)/g)].map(m => m[1]));
// This listener is intentionally optional until the staging branch adds an admin request watch.
const optionalApi = new Set(["watchMemberAccessRequests"]);
const missing = [...used].filter(name => !exposed.has(name) && !optionalApi.has(name));
const unimported = [...exposed].filter(name => !["signIn","signUp","signOut","watchAuth","changePassword"].includes(name) && !imported.has(name));
if (missing.length || unimported.length) {
  throw new Error("Firebase API mismatch. Missing from bridge: " + missing.join(", ") + "; exposed but not imported: " + unimported.join(", "));
}
console.log("Firebase main-screen API contract passed: " + used.size + " screen API calls are exposed.");

const runtimeFiles = ["firebase-config.js", "firebase-auth.js", "firebase-data.js", "firebase-main-bridge.js"];
for (const file of runtimeFiles) {
  const source = fs.readFileSync(file, "utf8");
  if (/firebase-functions|httpsCallable|getFunctions|supabase/i.test(source)) {
    throw new Error("Unsupported backend dependency remains in " + file);
  }
}
console.log("Firebase Spark-only runtime contract passed.");

// Boss cuts are global: server-specific routing and fields must not return.
for (const [file, source] of [["index.html", html], ["firebase-data.js", fs.readFileSync("firebase-data.js", "utf8")], ["firestore.rules", fs.readFileSync("firestore.rules", "utf8")]]) {
  if (/SINGLE_SERVER_ID|serverId|server_id|serverSelector/.test(source)) {
    throw new Error("Server separation remains in " + file);
  }
}
if (/getCuts\(\s*1\s*,/.test(html)) throw new Error("Legacy server argument remains in getCuts call");
console.log("Global boss-cut data contract passed.");

if (fs.existsSync("cloudflare-worker")) {
  throw new Error("Retired Cloudflare Worker assets must remain removed.");
}
console.log("Cloudflare Worker retirement contract passed.");
