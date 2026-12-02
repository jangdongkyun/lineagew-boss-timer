import fs from "node:fs";
import vm from "node:vm";

const read = path => fs.readFileSync(path, "utf8");
const html = read("index.html");
const bridge = read("firebase-main-bridge.js");
const data = read("firebase-data.js");
const auth = read("firebase-auth.js");
const inlineScripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
  .filter(match => !/\bsrc\s*=/.test(match[1]) && !/\btype\s*=\s*["'](?:application\/json|application\/ld\+json)["']/.test(match[1]));
inlineScripts.forEach((match, index) => {
  new vm.Script(match[2], { filename: "index.html:inline-script-" + (index + 1) });
});


function importedNames(source, file) {
  const escaped = file.replaceAll(".", "\\.");
  const match = source.match(new RegExp("import\\s*\\{([^}]*)\\}\\s*from\\s*['\"]\\./" + escaped + "(?:\\?[^'\"]*)?['\"]"));
  if (!match) throw new Error("Import block not found for " + file);
  return match[1].split(",").map(value => value.trim()).filter(Boolean);
}
function exportedNames(source) {
  return new Set([...source.matchAll(/export\s+(?:async\s+)?(?:function|const|let|class)\s+([A-Za-z_$][\w$]*)/g)].map(match => match[1]));
}
function assertAllExist(names, exports, label) {
  const missing = names.filter(name => !exports.has(name));
  if (missing.length) throw new Error(label + " imports missing exports: " + missing.join(", "));
}

const dataImports = importedNames(bridge, "firebase-data.js");
const authImports = importedNames(bridge, "firebase-auth.js");
assertAllExist(dataImports, exportedNames(data), "Firebase data");
assertAllExist(authImports, exportedNames(auth), "Firebase auth");

const apiMatch = bridge.match(/const\s+api\s*=\s*\{([\s\S]*?)\n\};/);
if (!apiMatch) throw new Error("Firebase API object not found");
const apiKeys = new Set(apiMatch[1].split(",").map(item => item.trim().match(/^([A-Za-z_$][\w$]*)\s*(?::|$)/)?.[1]).filter(Boolean));
const expectedAliases = new Map([
  ["signIn", "firebaseSignIn"],
  ["signUp", "firebaseSignUp"],
  ["signOut", "firebaseSignOut"],
  ["watchAuth", "watchFirebaseAuth"],
  ["changePassword", "firebaseChangePassword"]
]);
for (const [apiName, importedName] of expectedAliases) {
  if (!apiKeys.has(apiName) || !authImports.includes(importedName)) {
    throw new Error("Firebase auth API mapping missing: " + apiName + " -> " + importedName);
  }
}
for (const name of dataImports) {
  if (!apiKeys.has(name)) throw new Error("Imported data API is not exposed: " + name);
}

const used = new Set([...html.matchAll(/(?:api|window\.botamFirebaseAPI)\??\.([A-Za-z_$][\w$]*)/g)].map(match => match[1]));
const optionalApi = new Set(["watchMemberAccessRequests"]);
const missingFromBridge = [...used].filter(name => !apiKeys.has(name) && !optionalApi.has(name));
if (missingFromBridge.length) {
  throw new Error("Firebase API methods used by index.html are missing from bridge: " + missingFromBridge.join(", "));
}

const entry = html.match(/import\(\s*["'](\.\/firebase-main-bridge\.js(?:\?[^"']*)?)["']\s*\)/);
if (!entry || !fs.existsSync(entry[1].split("?")[0])) {
  throw new Error("Firebase bridge entry file is missing or not referenced by index.html");
}

for (const file of ["firebase-config.js", "firebase-auth.js", "firebase-data.js", "firebase-main-bridge.js"]) {
  const source = read(file);
  if (/firebase-functions|httpsCallable|getFunctions|supabase/i.test(source)) {
    throw new Error("Unsupported backend dependency remains in " + file);
  }
}
for (const [label, pattern] of [
  ["normal cut registration", /async function registerCut[\s\S]*?api\??\.addCut/],
  ["time edit", /async function editCut[\s\S]*?api\??\.updateCutTime/],
  ["rollback", /async function rollbackCut[\s\S]*?api\??\.rollbackCut/],
  ["admin reset", /async function resetAllBossTimes[\s\S]*?api\??\.adminResetAllBossTimes/],
  ["KOBOT cut registration", /async function kobotRegisterThroughManualForm[\s\S]*?registerCut\(boss,cutAt\)/]
]) {
  if (!pattern.test(html)) throw new Error("Required screen workflow is not connected: " + label);
}

const addCutBlock = data.match(/export async function addCut[\\s\\S]*?(?=export async function updateCutTime)/)?.[0] || "";
const updateCutBlock = data.match(/export async function updateCutTime[\\s\\S]*?(?=export async function cancelOwnCut)/)?.[0] || "";
const rollbackBlock = data.match(/export async function rollbackCut[\\s\\S]*?(?=export function watchCuts)/)?.[0] || "";
if (!addCutBlock || !updateCutBlock || !rollbackBlock) throw new Error("Cut data workflow blocks not found");
if (/if\\s*\\(\\s*row\\.data\\.pending_delete_at\\s*\\)/.test(addCutBlock + updateCutBlock)) {
  throw new Error("A new cut or time edit must not reactivate previously hidden historical records");
}
if (!/new Date\\(b\\.data\\.cut_at\\)\\s*-\\s*new Date\\(a\\.data\\.cut_at\\)/.test(addCutBlock + rollbackBlock)) {
  throw new Error("Cut history must be ordered by the actual cut timestamp");
}
console.log("Firebase runtime/API contract passed: auth, data exports, screen calls, and core cut workflows.");
