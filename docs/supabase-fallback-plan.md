# Supabase fallback preparation

Status: preparation branch only. This branch is intentionally not deployed and does not change the Firebase production site or the existing Supabase project.

## Goal

Keep a Supabase implementation ready to replace the Firebase implementation if Firebase becomes unavailable or blocked. The fallback must behave like the Firebase build, not like an older Supabase-era version of the app.

The intended operating model is **manual deployment switch**, not automatic client-side failover:
- Firebase remains the active backend and deployment.
- Supabase is prepared and tested independently.
- If Firebase is unavailable, deploy the Supabase build / switch the hosting target to the verified Supabase build.
- Do not dual-write to both databases during normal operation. Dual-write risks divergent boss timers and duplicate cut records.

## Current source of truth

The Firebase implementation on `main` is the behavior reference:
- `firebase-auth.js`
- `firebase-data.js`
- `firebase-main-bridge.js`
- `firestore.rules`
- `firestore.indexes.json`

The Supabase fallback must expose the same browser API contract as `firebase-main-bridge.js`, so the UI can remain unchanged apart from selecting the backend bridge.

## Required browser API parity

The Supabase bridge must publish `window.botamFirebaseAPI` with the same method names and payload/result shapes as the Firebase bridge:

- Auth: `signIn`, `signOut`, `watchAuth`, `changePassword`
- Reads: `getProfile`, `getMainScreenData`, `getBosses`, `getCuts`, `getFixedBossSchedule`, `getWeeklyLootSchedule`, `getAlertSettings`
- Writes/admin: `addCut`, `updateCutTime`, `adminSetBossRespawnMultiplier`, `adminSetSelectedBossMultipliers`, `adminSaveBossBaseTimes`, `adminResetAllBossTimes`, `adminSaveBoss`, `adminSetBossActive`, `adminSaveWeeklyLootSchedule`, `adminSaveFixedBossSchedule`, `saveMyProfile`, `saveMyAlertSettings`
- Realtime: `watchCuts`, `watchProfile`, `watchBosses`, `watchFixedBossSchedule`, `watchWeeklyLootSchedule`, `watchAlertSettings`

Keep the existing UI event name and ready-event behavior compatible, or update the UI once in a backend-neutral way. Do not make UI code call Firebase or Supabase SDK methods directly.

## Data mapping to verify before implementation

Existing Supabase project: `jswekbrsjkylrwhgvvre` (Seoul region). The current project already contains these relevant tables:
- `profiles`
- `bosses`
- `cut_records`
- `fixed_boss_schedule`
- `weekly_loot_schedule` (verify exact schema; do not assume)
- `user_alert_settings`

Important differences that must be handled explicitly:
- Firebase profile IDs are document IDs; Supabase profiles use UUID `id` referencing `auth.users`.
- Firebase boss IDs may be document/string IDs; Supabase `bosses.id` is UUID. Use a stable mapping table or stable external key; never match only by boss display name.
- Firebase cut records are stored by boss document ID and the current Firebase data layer keeps one canonical record per boss. Supabase `cut_records` currently has UUID row IDs, `boss_id`, and `server_id`. The fallback must reproduce the Firebase build's exact active-record, reset, and server semantics; do not simply expose all legacy rows.
- Firebase fixed/weekly schedules are document collections; Supabase schedule tables may store JSON or rows. Convert at the adapter boundary so the UI receives the Firebase-shaped objects.
- The existing Supabase schema contains legacy history, participation, push, and activity tables. Do not reactivate or write those features merely because the tables exist.

## Low-usage and reliability requirements

The fallback must not recreate the old high-frequency workload:
- No one-second database polling, cron polling, or repeated full-table reads.
- Initial page load: fetch only the data required for the visible screen, once.
- Live updates: subscribe to the smallest required Postgres Changes / Realtime channels and update local state from events.
- Reconnect: perform one bounded resync after a dropped connection, then resume subscriptions.
- Do not subscribe to large history or activity tables for the main timer screen.
- Do not write presence heartbeats every second.
- Avoid read-before-write when the write can be validated safely by database constraints/RLS or a single RPC.
- Keep the current Firebase behavior's cut-record retention and reset semantics; enforce them transactionally in Postgres if needed.
- Add query limits and indexes for every filtered/sorted read.

## Security requirements

- Enable RLS on every exposed table used by the browser.
- Match Firebase rules: public/anonymous actions must be no broader than the Firebase rules; admin-only writes must be checked server-side by RLS or a narrowly scoped RPC.
- Never put a Supabase service-role/secret key in browser code.
- Do not trust editable user metadata for role checks. Use a protected profile/authorization source.
- Test both allowed and denied operations with anon, ordinary member, and admin sessions.

## Switch procedure (after implementation and tests)

1. Freeze writes briefly or announce a short maintenance window.
2. Take a fresh Firebase export and Supabase backup.
3. Apply the tested Supabase schema/data migration and verify record counts and timer values.
4. Set the Supabase public URL and publishable key in the Supabase build.
5. Deploy the Supabase build to the alternate hosting target first.
6. Run smoke tests: page load, admin login, boss list, cut registration, reset, schedule display/edit, profile/settings, realtime update from a second device, and permission-denial tests.
7. Only after all checks pass, switch the public link / hosting target.
8. Keep Firebase data and deployment intact for rollback. Do not delete or overwrite either backend during the switch.

## Completion gate

This preparation is **not yet a working fallback** until:
- the Supabase adapter implements every API method listed above;
- schema/RLS/RPCs match Firebase semantics;
- Firebase-to-Supabase migration is repeatable and verified;
- automated contract tests pass against both adapters;
- the alternate deployment passes the smoke tests.

No production deployment or database mutation is part of this preparation branch.
