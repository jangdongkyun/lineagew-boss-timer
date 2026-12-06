# Supabase failover build for 보탐봇

Status: isolated fallback implementation in branch `supabase-fallback-prep`. Nothing in this branch is deployed to the Firebase production site. The additive SQL migration has been applied to the Supabase project, but the initial Firebase snapshot has not been synchronized and the fallback has not passed end-to-end tests.

## Operating design

- Firebase remains the live primary backend.
- Supabase is a warm standby, kept current by low-volume, event-driven mirroring.
- The public app remains Firebase-backed until an intentional failover.
- The alternate entry point is `supabase.html`.
- The one-time initial sync utility is `supabase-migrate.html`.
- No automatic client-side backend switching and no dual-write to the legacy Supabase `cut_records` table.

## What is implemented in this branch

- `supabase-config.js`: Supabase client using the project's browser-safe publishable key.
- `supabase-auth.js`: Supabase Auth adapter matching the Firebase bridge's admin sign-in/sign-out/password API.
- `supabase-data.js`: Supabase data adapter with the same browser API contract as the Firebase build.
- `supabase-main-bridge.js`: exposes the shared `window.botamFirebaseAPI` interface so the existing UI can run unchanged.
- `supabase.html`: alternate copy of the current UI; it loads the Supabase bridge and does not initialize Firebase.
- `supabase-mirror.js`: one-way Firebase-to-Supabase warm mirror.
- `supabase-migrate.html`: admin-only initial snapshot sync for bosses, current cuts, and both schedules.
- `supabase/migrations/202612060001_supabase_fallback.sql`: idempotent schema/policy/RPC migration to prepare the standby tables.

## Data behavior

The fallback follows the current Firebase-style timer model:
- One live cut row per boss, stored in `botam_live_cuts`.
- One server only; the legacy Supabase multi-server `cut_records` table is not used.
- A cut upsert replaces the boss's previous live cut.
- The legacy history, activity, participation, presence, and push-delivery tables are not queried by the timer UI.
- Boss list and schedule reads are bounded.
- Live cut updates use Supabase Realtime; there is no database polling timer.

The mapping table `botam_firebase_boss_map` connects Firebase document IDs to the UUID IDs already used by Supabase `bosses`. The initial sync maps by exact boss name (the Supabase name column is unique), updates the timer configuration, deactivates unmatched legacy boss rows, and then copies current cuts and schedules. It does not delete legacy Supabase history tables.

## Warm mirroring

After the SQL migration and initial sync:
- Successful Firebase cut writes are mirrored through one narrow Supabase RPC. Mirror failure is logged but never blocks the successful Firebase write.
- When an administrator signs into Firebase, the branch also attempts a best-effort Supabase admin sign-in using the same email/password.
- If that Supabase sign-in succeeds, boss configuration, reset, fixed schedule, and weekly schedule changes are mirrored.
- After this branch is deployed, an administrator who already had an old Firebase session should sign out and sign back in once so the Supabase admin mirror session is established.
- If the Supabase account/password is missing or different, Firebase continues normally, but admin changes will not mirror until the Supabase admin credentials are reconciled.
- This does not create a one-second polling loop. Reads/writes occur only on initial sync or actual user/admin changes.

## Important identity limitation

Firebase Authentication password hashes cannot be exported and imported as Supabase passwords. The standby project already has Supabase Auth users/profiles, but the admin account must be verified in Supabase Auth. If its password differs from Firebase, set/reset the Supabase password before relying on warm mirroring. Member profile IDs and personal alert settings are not automatically remapped by this first fallback pass; the timer's public cut flow, boss configuration, and schedules are the priority parity scope.

## Required activation steps

1. The additive SQL migration is already applied. Before any initial data sync, re-check the migration's RLS policies, RPC permissions, and Realtime publication against the current project state; do not apply it again unnecessarily.
2. Open `supabase-migrate.html` from the staged branch and sign in with a Supabase administrator account. Confirm that the Supabase admin account accepts the same credentials used for Firebase admin login.
3. Run the initial sync. It reads public Firebase boss/cut/schedule documents and writes a consistent snapshot to Supabase.
4. Check that the reported boss/cut/schedule counts match the current Firebase app.
5. Open `supabase.html` and test public cut registration, reset/timer display, admin login, boss edits, schedules, and a second-device realtime update.
6. Confirm a new Firebase cut appears in Supabase `botam_live_cuts` and a boss/schedule admin edit appears in the Supabase tables.
7. Only after the tests pass, decide whether to publish the alternate page as the failover link. Keep the Firebase deployment untouched for rollback.

## Failover procedure

1. Announce a short maintenance window and stop new writes if possible.
2. Confirm the Supabase mirror's last successful cut and schedule state.
3. Switch the public link/hosting route from the Firebase page to `supabase.html`.
4. Confirm public cut registration and Realtime from two devices.
5. Keep Firebase and its data intact. Do not delete the Firebase project or old Supabase tables.

## Not yet production-ready

The code is staged and the additive SQL migration is already applied. The Firebase-to-Supabase initial snapshot is still pending: the current mapping table and `botam_live_cuts` table are empty. No end-to-end runtime test has been run. Do not switch production traffic until the activation steps above pass. The current mirror reports failures to the browser console; an operational mirror-health indicator and automated contract tests are still desirable before declaring full failover readiness.
