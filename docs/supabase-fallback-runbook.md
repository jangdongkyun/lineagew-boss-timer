# Supabase fallback runbook

This is a dormant disaster-recovery build. Firebase remains the only production backend until an explicit, tested cutover.

## Files

- `supabase.html`: alternate UI entry. It loads the Supabase bridge and does not initialize Firebase.
- `supabase-config.js`: project URL and browser-safe publishable key.
- `supabase-auth.js`: Supabase Auth adapter.
- `supabase-data.js`: data adapter matching the UI's Firebase-shaped API.
- `supabase-main-bridge.js`: exposes `window.botamFirebaseAPI` so the existing UI can run without Firebase-specific calls.
- `supabase/migrations/202612060001_supabase_fallback.sql`: additive schema and RPC migration.
- `supabase-migrate.html`: administrator-gated initial sync tool for Firebase into Supabase.
- `supabase-mirror.js`: one-way, low-frequency mirror that keeps the fallback warm while Firebase remains primary.

## Safe preparation status

The source files are committed to branch `supabase-fallback-prep` only. No production branch merge or Pages deployment has occurred. The additive Supabase schema/RLS/RPC migration has already been applied, but the Firebase initial snapshot has not been copied; the Firebase boss mapping and live-cut tables are currently empty.

## First-time setup

1. The additive migration is already applied. Review the current schema, RLS policies, RPC grants, and Realtime publication before proceeding; do not reapply the migration unnecessarily. The new `botam_live_cuts` and mapping tables are separate from legacy `cut_records` and history tables.
2. Ensure a Supabase Auth user exists for the fallback administrator and that its `profiles` row has `role='admin'` and `account_status='active'`.
3. Open `supabase-migrate.html` on the staging branch / preview host and sign in with the Supabase administrator. The utility reads Firebase bosses, canonical latest cut records, fixed schedule, and weekly schedule, then calls narrowly scoped Supabase RPCs.
4. Verify the reported counts. Firebase remains unchanged.
5. Open `supabase.html` on the same preview host. Verify public cut registration, administrator sign-in, cut edit, reset, boss editing, multipliers, both schedules, profile/settings, and realtime updates from a second device.
6. Run the permission checks below before considering a production cutover.

## Data and identity mapping

Firebase boss document IDs are strings; the legacy Supabase `bosses.id` values are UUIDs. The `botam_firebase_boss_map` table preserves the exact Firebase IDs. The UI continues to see the Firebase IDs. Do not replace this mapping with matching by display name at runtime.

The bootstrap RPCs are administrator-only:
- `botam_sync_firebase_bosses`
- `botam_replace_live_cuts`
- `botam_sync_fixed_schedule`
- `botam_replace_weekly_loot_schedule`

The public cut-registration RPC accepts a Firebase boss ID and resolves it through the mapping:
- `botam_mirror_firebase_cut`

The public page does not need a Supabase Auth session to register a cut. Administrator-only edits use authenticated RPC/RLS checks.

## Low-usage design

- No database cron job is created by this fallback migration.
- The existing Supabase project has one daily cleanup cron for legacy `cut_records` and `cut_record_history`; its function does not touch the new `botam_live_cuts` fallback table. It is not a high-frequency polling job.
- Firebase remains the primary source. The branch includes best-effort one-way mirroring after successful cut, boss, and schedule writes; mirror errors never block Firebase writes.
- Cut mirroring uses a narrow public RPC keyed by the stable Firebase boss ID. Boss and schedule snapshots require an authenticated Supabase admin session.
- No 1-second database polling or heartbeat is used.
- The UI's one-second timer interval only recalculates visible countdown text locally.
- Initial reads are bounded and limited to the current screen data.
- Realtime subscriptions refresh data after database change events.
- Main-screen cuts are stored as one row per boss in `botam_live_cuts`; old history/participation/push/activity tables are not part of the fallback runtime.

## Required tests

- Anonymous user: can read active bosses and schedules; can register a cut; cannot sign in as an ordinary member or perform admin operations.
- Admin: can sign in, edit cut times, reset timers, manage bosses/multipliers, and edit schedules.
- Ordinary member: cannot perform admin writes.
- Two devices: a cut from device A appears on device B through Realtime without manual refresh.
- Refresh / reconnect: page recovers the latest data without a polling loop.
- Usage: inspect Supabase logs and database usage during a representative test. Confirm no recurring high-frequency queries.

## Cutover and rollback

Do not enable automatic dual-write. During a real Firebase outage:
1. Freeze writes or announce a short maintenance window.
2. Run the bootstrap utility to copy the latest Firebase snapshot if Firebase data remains readable; if it is not readable, use the most recent verified Supabase mirror/snapshot.
3. Verify the fallback app and permissions.
4. Deploy the verified `supabase.html` build to the chosen host and direct users to it.
5. Keep Firebase deployment and data untouched for rollback / later reconciliation.

This branch is not production-ready until the initial Firebase bootstrap completes, all permission and two-device tests pass, usage is checked, and an alternate deployment is smoke-tested.
