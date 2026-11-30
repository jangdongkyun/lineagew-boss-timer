import * as webpush from "jsr:@negrel/webpush@0.5.0";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "https://jangdongkyun.github.io",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const cronSecret = Deno.env.get("PUSH_CRON_SECRET")!;
const vapidContact = Deno.env.get("VAPID_CONTACT")!;
const vapidKeysJson = Deno.env.get("VAPID_KEYS_JSON")!;

const db = createClient(supabaseUrl, serviceRoleKey, {
  auth: {
    persistSession: false,
    autoRefreshToken: false,
  },
});

let appServerPromise: Promise<webpush.ApplicationServer> | null = null;

async function getAppServer() {
  if (!appServerPromise) {
    const vapidKeys = await webpush.importVapidKeys(
      JSON.parse(vapidKeysJson),
      { extractable: false },
    );

    appServerPromise = webpush.ApplicationServer.new({
      contactInformation: vapidContact.startsWith("mailto:")
        ? vapidContact
        : `mailto:${vapidContact}`,
      vapidKeys,
    });
  }

  return await appServerPromise;
}

// =====================================
// 알림 종류 및 발송 시점
// =====================================

const ALERTS = [
  { key: "5m", ms: 300_000, label: "5분 전" },
  { key: "1m", ms: 60_000, label: "1분 전" },
  { key: "spawn", ms: 0, label: "출현" },
] as const;

const WINDOW_MS = 45_000;
const MISSED_GRACE_MS = 5 * 60_000;

type AlertKey = typeof ALERTS[number]["key"];

const WEEKLY_ALERTS = ALERTS;

type WeeklyAlertKey = AlertKey;

type WeeklyScheduleRow = {
  id: string;
  day_of_week: number;
  boss_name: string;
  spawn_time: string;
};

type FixedDueEvent = {
  rowIndex: number;
  dayIndex: number;
  bossName: string;
  scheduledAt: string;
  alertKey: AlertKey;
  alertLabel: string;
  eventId: string;
};

type WeeklyDueEvent = {
  scheduleId: string;
  dayOfWeek: number;
  bossName: string;
  scheduledAt: string;
  alertKey: WeeklyAlertKey;
  alertLabel: string;
  eventId: string;
};

type PersonalSettings = {
  user_id: string;
  push_enabled: boolean;
  push_alert_5m: boolean | null;
  push_alert_3m: boolean | null;
  push_alert_1m: boolean | null;
  push_alert_30s: boolean | null;
  push_alert_spawn: boolean | null;
  push_boss_settings: Record<string, boolean> | null;
  push_quiet_hours_enabled: boolean;
  push_quiet_hours_start: string;
  push_quiet_hours_end: string;
  timezone: string;
};

type DueEvent = {
  serverId: number;
  bossId: string;
  bossName: string;
  scheduledAt: string;
  alertKey: AlertKey;
  alertLabel: string;
  eventId: string;
};

// =====================================
// 개인별 알림 시점 설정 확인
// =====================================

function isAlertEnabled(
  settings: PersonalSettings,
  key: AlertKey,
): boolean {
  const values: Record<AlertKey, boolean | null> = {
    "5m": settings.push_alert_5m,
    "3m": settings.push_alert_3m,
    "1m": settings.push_alert_1m,
    "30s": settings.push_alert_30s,
    "spawn": settings.push_alert_spawn,
  };

  return values[key] ?? true;
}

// =====================================
// 개인별 보스 선택 확인
// =====================================


function isBossPushEnabled(
  settings: PersonalSettings,
  bossId: string,
): boolean {
  const bossSettings = settings.push_boss_settings ?? {};
  const selected = bossSettings[String(bossId)];

  return selected !== false;
}


// =====================================
// 시간 문자열을 분 단위로 변환
// =====================================

function parseTimeMinutes(value: string): number | null {
  if (!value) return null;

  const match = value.match(/^(\d{2}):(\d{2})/);

  if (!match) return null;

  const hour = Number(match[1]);
  const minute = Number(match[2]);

  if (
    !Number.isInteger(hour) ||
    !Number.isInteger(minute) ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59
  ) {
    return null;
  }

  return hour * 60 + minute;
}

// =====================================
// 지정한 시간대의 현재 시각 계산
// =====================================

function getMinutesInTimezone(
  timestamp: number,
  timezone: string,
): number {
  try {
    const formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone: timezone || "Asia/Seoul",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });

    const parts = formatter.formatToParts(new Date(timestamp));

    const hour = Number(
      parts.find((part) => part.type === "hour")?.value,
    );

    const minute = Number(
      parts.find((part) => part.type === "minute")?.value,
    );

    if (
      !Number.isFinite(hour) ||
      !Number.isFinite(minute)
    ) {
      throw new Error("시간대 계산 실패");
    }

    return hour * 60 + minute;

  } catch (error) {
    console.error("Timezone error:", timezone, error);

    const formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Seoul",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });

    const parts = formatter.formatToParts(new Date(timestamp));

    const hour = Number(
      parts.find((part) => part.type === "hour")?.value,
    );

    const minute = Number(
      parts.find((part) => part.type === "minute")?.value,
    );

    return hour * 60 + minute;
  }
}

// =====================================
// 주간 룻권 시간표의 한국 시간 계산
// =====================================

function getLocalDateParts(timestamp: number, timezone: string) {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const parts = formatter.formatToParts(new Date(timestamp));
  return {
    year: Number(parts.find((p) => p.type === "year")?.value),
    month: Number(parts.find((p) => p.type === "month")?.value),
    day: Number(parts.find((p) => p.type === "day")?.value),
  };
}

function getWeekdayInTimezone(timestamp: number, timezone: string): number {
  const weekday = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    weekday: "short",
  }).format(new Date(timestamp));
  return ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(weekday);
}

function zonedDateTimeToTimestamp(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timezone: string,
): number {
  const targetUtc = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let guess = targetUtc;

  // 반복 계산으로 지정 시간대의 UTC 오프셋을 반영합니다.
  for (let i = 0; i < 3; i++) {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date(guess));

    const value = (type: string) =>
      Number(parts.find((p) => p.type === type)?.value);

    const representedUtc = Date.UTC(
      value("year"),
      value("month") - 1,
      value("day"),
      value("hour"),
      value("minute"),
      value("second"),
    );

    const offset = representedUtc - guess;
    guess = targetUtc - offset;
  }

  return guess;
}

// =====================================
// 개인별 방해금지 시간 확인
// =====================================

function isInQuietHours(
  settings: PersonalSettings,
  timestamp: number,
): boolean {
  if (!settings.push_quiet_hours_enabled) {
    return false;
  }

  const start = parseTimeMinutes(
    settings.push_quiet_hours_start,
  );

  const end = parseTimeMinutes(
    settings.push_quiet_hours_end,
  );

  if (start === null || end === null || start === end) {
    return false;
  }

  const current = getMinutesInTimezone(
    timestamp,
    settings.timezone || "Asia/Seoul",
  );

  if (start < end) {
    return current >= start && current < end;
  }

  return current >= start || current < end;
}

// =====================================
// 회원 상태 확인
// =====================================

function isAllowedAccountStatus(status: string | null): boolean {
  if (!status) return true;

  const normalized = status.toLowerCase();

  return ![
    "banned",
    "withdrawn",
    "blocked",
    "suspended",
  ].includes(normalized);
}

// =====================================
// 푸시 서버
// =====================================

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return json({ error: "POST only" }, 405);
  }

  // 로그인한 회원 본인의 등록 기기로만 테스트 푸시를 발송합니다.
  let requestBody: Record<string, unknown> = {};
  try {
    requestBody = await req.clone().json();
  } catch (_) {
    requestBody = {};
  }

  if (requestBody.action === "test") {
    try {
      const authorization = req.headers.get("Authorization") ?? "";
      const tokenMatch = authorization.match(/^Bearer\s+(.+)$/i);
      if (!tokenMatch) return json({ error: "로그인이 필요합니다." }, 401);

      const { data: authData, error: authError } = await db.auth.getUser(tokenMatch[1]);
      if (authError || !authData.user) {
        return json({ error: "로그인 정보를 확인할 수 없습니다." }, 401);
      }

      const adminId = authData.user.id;
      const { data: profileRow, error: profileError } = await db
        .from("profiles")
        .select("account_status")
        .eq("id", adminId)
        .maybeSingle();

      if (profileError) throw profileError;
      if (!profileRow || !isAllowedAccountStatus(profileRow.account_status ?? null)) {
        return json({ error: "현재 계정 상태에서는 푸시를 사용할 수 없습니다." }, 403);
      }

      const requestedEndpoint = typeof requestBody.endpoint === "string"
        ? requestBody.endpoint
        : "";
      if (!requestedEndpoint) {
        return json({ error: "테스트할 현재 기기의 푸시 등록 정보가 없습니다. 이 기기를 먼저 등록해 주세요." }, 400);
      }

      const { data: ownSubscriptions, error: ownSubError } = await db
        .from("push_subscriptions")
        .select("id,endpoint,subscription")
        .eq("user_id", adminId)
        .eq("endpoint", requestedEndpoint)
        .eq("enabled", true);

      if (ownSubError) throw ownSubError;
      if (!ownSubscriptions?.length) {
        return json({ ok: true, sent: 0, failed: 0, message: "현재 휴대폰이 푸시 수신 기기로 등록되어 있지 않습니다. 이 기기 푸시 등록을 다시 진행해 주세요." });
      }

      const appServer = await getAppServer();
      let sent = 0;
      let failed = 0;
      const payload = JSON.stringify({
        title: "LINEAGE W 푸시 테스트",
        body: "테스트입니다.",
        url: "https://jangdongkyun.github.io/lineagew-boss-timer/",
        tag: `boss-push-test-${Date.now()}`,
      });

      for (const row of ownSubscriptions) {
        try {
          const subscriber = appServer.subscribe(row.subscription);
          await subscriber.pushTextMessage(payload, {
            ttl: 60,
            urgency: "high",
            topic: "boss-push-test",
          });
          sent++;
        } catch (pushError) {
          failed++;
          const message = String(pushError);
          if (message.includes("404") || message.includes("410") || message.toLowerCase().includes("gone")) {
            await db.from("push_subscriptions").delete().eq("id", row.id);
          }
          console.error("Admin test push failed", row.id, pushError);
        }
      }

      console.log("boss-push test result", {
        sent,
        failed,
        targetCount: ownSubscriptions.length,
      });

      return json({
        ok: failed === 0 && sent === 1,
        sent,
        failed,
        message: failed
          ? "현재 휴대폰으로 푸시를 전송하지 못했습니다. 기기 등록을 다시 확인해 주세요."
          : "현재 휴대폰으로 테스트 푸시를 발송했습니다.",
      });
    } catch (error) {
      console.error("boss-push test error", error);
      return json({ error: String(error) }, 500);
    }
  }

  // CRON 비밀값 확인
  const suppliedSecret = req.headers.get("x-cron-secret") ?? "";

  if (!cronSecret || suppliedSecret !== cronSecret) {
    return json({ error: "Unauthorized" }, 401);
  }

  try {
    const now = Date.now();

    // =====================================
    // 활성 보스 조회
    // =====================================

    const { data: bosses, error: bossError } = await db
      .from("bosses")
      .select("id,name,respawn_hours,initial_spawn_at,timer_reset_at,is_active")
      .eq("is_active", true);

    if (bossError) throw bossError;

    // =====================================
    // 컷 기록 조회
    // =====================================

    const { data: cuts, error: cutError } = await db
      .from("cut_records")
      .select("boss_id,cut_at,updated_at,pending_delete_at,server_id");

    if (cutError) throw cutError;

    // =====================================
    // 주간 룻권 시간표 조회
    // =====================================

    const { data: weeklyRows, error: weeklyError } = await db
      .from("weekly_loot_schedule")
      .select("id,day_of_week,boss_name,spawn_time,sort_order")
      .order("sort_order", { ascending: true });

    if (weeklyError) throw weeklyError;

    // =====================================
    // 고정보스 시간표 조회
    // =====================================

    const { data: fixedScheduleData, error: fixedScheduleError } = await db
      .from("fixed_boss_schedule")
      .select("schedule")
      .eq("id", 1)
      .maybeSingle();

    if (fixedScheduleError) throw fixedScheduleError;

    // =====================================
    // 개인별 알림 설정 조회
    // =====================================

    const { data: settingsRows, error: settingsError } = await db
      .from("user_alert_settings")
      .select(`
        user_id,
        push_enabled,
        push_alert_5m,
        push_alert_3m,
        push_alert_1m,
        push_alert_30s,
        push_alert_spawn,
        push_boss_settings,
        push_quiet_hours_enabled,
        push_quiet_hours_start,
        push_quiet_hours_end,
        timezone
      `);

    if (settingsError) throw settingsError;

    const settingsMap = new Map<string, PersonalSettings>();

    for (const row of (settingsRows ?? []) as PersonalSettings[]) {
      settingsMap.set(row.user_id, row);
    }

    // =====================================
    // 회원 권한 및 상태 조회
    // 계정 상태와 서버 선택 정보를 확인
    // =====================================

    const { data: profiles, error: profileError } = await db
      .from("profiles")
      .select("id,role,account_status,last_server_id");

    if (profileError) throw profileError;

    const accountStatusMap = new Map<string, string | null>();
    const roleMap = new Map<string, string | null>();
    const selectedServerMap = new Map<string, number>();

    for (const profile of profiles ?? []) {
      accountStatusMap.set(
        profile.id,
        profile.account_status ?? null,
      );

      roleMap.set(
        profile.id,
        profile.role ?? null,
      );

      const selectedServer = Number(profile.last_server_id) || 1;
      selectedServerMap.set(
        profile.id,
        [1, 2, 3].includes(selectedServer) ? selectedServer : 1,
      );
    }

    // =====================================
    // 활성 푸시 구독 조회
    // =====================================

    const { data: subscriptions, error: subError } = await db
      .from("push_subscriptions")
      .select("id,user_id,subscription")
      .eq("enabled", true);

    if (subError) throw subError;

    if (!subscriptions?.length) {
      return json({
        ok: true,
        sent: 0,
        reason: "no enabled subscriptions",
      });
    }

    // =====================================
    // 보스별 최신 컷 기록 계산
    // =====================================

    const latestCut = new Map<
      string,
      { cut_at: string; sort_at: number }
    >();

    // 보스 카드와 동일하게 서버별·타이머 초기화 이후·삭제 대기 제외 기준으로
    // 가장 최근 컷 시각(cut_at)을 선택합니다.
    for (const cut of cuts ?? []) {
      if (cut.pending_delete_at) continue;

      const serverId = Number(cut.server_id) || 1;
      const boss = bosses.find((item) => String(item.id) === String(cut.boss_id));
      if (!boss) continue;

      const resetAt = boss.timer_reset_at
        ? Date.parse(boss.timer_reset_at)
        : 0;
      const sortAt = Date.parse(cut.cut_at);

      // 카드의 latestCut과 동일하게 타이머 초기화 이전 컷은 제외합니다.
      if (!Number.isFinite(sortAt) || sortAt <= resetAt) continue;

      const key = `${serverId}:${String(cut.boss_id)}`;
      const old = latestCut.get(key);

      if (!old || sortAt > old.sort_at) {
        latestCut.set(key, {
          cut_at: cut.cut_at,
          sort_at: sortAt,
        });
      }
    }

    // =====================================
    // 발송 대상 이벤트 계산
    // =====================================

    const dueEvents: DueEvent[] = [];

    for (const boss of bosses) {
      const intervalMs =
        Number(boss.respawn_hours) * 60 * 60 * 1000;

      if (
        !Number.isFinite(intervalMs) ||
        intervalMs <= 0
      ) {
        continue;
      }

      // 회원이 현재 선택해 둔 서버별로 각각 독립 계산합니다.
      for (const serverId of [1, 2, 3]) {
        const cut = latestCut.get(`${serverId}:${String(boss.id)}`);
        const resetAt = boss.timer_reset_at
          ? Date.parse(boss.timer_reset_at)
          : 0;

        const baseTime = cut?.cut_at
          ? Date.parse(cut.cut_at)
          : (
            boss.initial_spawn_at
              ? Date.parse(boss.initial_spawn_at)
              : NaN
          );

        if (!Number.isFinite(baseTime)) continue;

        let nextAt = baseTime + intervalMs;

        while (nextAt + MISSED_GRACE_MS < now) {
          nextAt += intervalMs;
        }

        const remaining = nextAt - now;

        for (const alert of ALERTS) {
          const inWindow = alert.ms === 0
            ? remaining <= 0 && remaining > -WINDOW_MS
            : remaining <= alert.ms &&
              remaining > alert.ms - WINDOW_MS;

          if (!inWindow) continue;

          const scheduledAt = new Date(nextAt).toISOString();

          dueEvents.push({
            serverId,
            bossId: String(boss.id),
            bossName: boss.name,
            scheduledAt,
            alertKey: alert.key,
            alertLabel: alert.label,
            eventId: `${serverId}:${boss.id}:${scheduledAt}:${alert.key}`,
          });
        }
      }
    }

    // =====================================
    // 주간 룻권 예정 시각 알림 계산
    // day_of_week는 기존 JS 규칙(Sun=0 ... Sat=6)을 유지합니다.
    // 게임 시간표는 한국 시간(Asia/Seoul) 기준입니다.
    // =====================================

    const weeklyDueEvents: WeeklyDueEvent[] = [];
    const scheduleTimezone = "Asia/Seoul";
    const localDate = getLocalDateParts(now, scheduleTimezone);
    const localWeekday = getWeekdayInTimezone(now, scheduleTimezone);

    const previousWeekday = (localWeekday + 6) % 7;

    for (const row of (weeklyRows ?? []) as WeeklyScheduleRow[]) {
      const rowWeekday = Number(row.day_of_week);
      const timeText = String(row.spawn_time ?? "").slice(0, 5);
      const isToday = rowWeekday === localWeekday;
      const isPreviousDayAtMidnight =
        rowWeekday === previousWeekday && timeText === "24:00";

      // 24:00은 입력한 요일의 마지막 시각이며, 실제 시각은 다음 날 00:00입니다.
      if (!isToday && !isPreviousDayAtMidnight) continue;

      const match = timeText.match(/^(\d{1,2}):(\d{2})$/);
      if (!match) continue;

      const hour = Number(match[1]);
      const minute = Number(match[2]);
      if (
        !Number.isInteger(hour) || hour < 0 || hour > 24 ||
        !Number.isInteger(minute) || minute < 0 || minute > 59 ||
        (hour === 24 && minute !== 0)
      ) continue;

      const scheduleDay = isPreviousDayAtMidnight
        ? localDate.day - 1
        : localDate.day;

      const scheduledMs = zonedDateTimeToTimestamp(
        localDate.year,
        localDate.month,
        scheduleDay,
        hour,
        minute,
        scheduleTimezone,
      );
      const remaining = scheduledMs - now;

      for (const alert of WEEKLY_ALERTS) {
        const inWindow =
          remaining <= alert.ms &&
          remaining > alert.ms - WINDOW_MS;

        if (!inWindow) continue;

        const scheduledAt = new Date(scheduledMs).toISOString();
        weeklyDueEvents.push({
          scheduleId: String(row.id),
          dayOfWeek: rowWeekday,
          bossName: row.boss_name,
          scheduledAt,
          alertKey: alert.key,
          alertLabel: "주간 룻권 " + alert.label,
          eventId: `weekly:${row.id}:${scheduledAt}:${alert.key}`,
        });
      }
    }

    // =====================================
    // 고정보스 요일별 예정 시각 알림 계산
    // 시간표 day index는 월요일=0 ... 일요일=6입니다.
    // =====================================

    const fixedDueEvents: FixedDueEvent[] = [];
    const fixedRows = Array.isArray(fixedScheduleData?.schedule)
      ? fixedScheduleData.schedule
      : [];

    for (let rowIndex = 0; rowIndex < fixedRows.length; rowIndex++) {
      const row = fixedRows[rowIndex] ?? {};
      const timeText = String(row.time ?? "").trim();
      const match = timeText.match(/^(\\d{1,2}):(\\d{2})$/);
      if (!match) continue;

      const hour = Number(match[1]);
      const minute = Number(match[2]);
      if (
        !Number.isInteger(hour) || hour < 0 || hour > 24 ||
        !Number.isInteger(minute) || minute < 0 || minute > 59 ||
        (hour === 24 && minute !== 0)
      ) continue;

      for (let dayIndex = 0; dayIndex < 7; dayIndex++) {
        const names = String(row.days?.[dayIndex] ?? "")
          .split(/\\r?\\n/)
          .map((name: string) => name.trim())
          .filter(Boolean);
        if (!names.length) continue;

        const scheduleWeekday = (dayIndex + 1) % 7;
        const actualWeekday = hour === 24
          ? (scheduleWeekday + 1) % 7
          : scheduleWeekday;
        if (actualWeekday !== localWeekday) continue;

        const scheduledMs = zonedDateTimeToTimestamp(
          localDate.year,
          localDate.month,
          localDate.day,
          hour === 24 ? 0 : hour,
          minute,
          scheduleTimezone,
        );
        const remaining = scheduledMs - now;

        for (const alert of ALERTS) {
          const inWindow = alert.ms === 0
            ? remaining <= 0 && remaining > -WINDOW_MS
            : remaining <= alert.ms && remaining > alert.ms - WINDOW_MS;
          if (!inWindow) continue;

          const scheduledAt = new Date(scheduledMs).toISOString();
          for (const bossName of names) {
            fixedDueEvents.push({
              rowIndex,
              dayIndex,
              bossName,
              scheduledAt,
              alertKey: alert.key,
              alertLabel: alert.label,
              eventId: `fixed:${rowIndex}:${dayIndex}:${encodeURIComponent(bossName)}:${scheduledAt}:${alert.key}`,
            });
          }
        }
      }
    }

    if (dueEvents.length === 0 && weeklyDueEvents.length === 0 && fixedDueEvents.length === 0) {
      return json({
        ok: true,
        sent: 0,
        reason: "no alerts due",
      });
    }

    // =====================================
    // 관리자 계정 기기별 알림 발송
    // 일반 회원은 발송 대상에서 제외
    // =====================================

    const appServer = await getAppServer();

    let sent = 0;
    let skipped = 0;
    let quietSkipped = 0;
    let preferenceSkipped = 0;
    let failed = 0;

    for (const subRow of subscriptions) {
      const userId = subRow.user_id;


      // 정지 또는 탈퇴 회원 제외
      const accountStatus = accountStatusMap.get(userId);

      if (!isAllowedAccountStatus(accountStatus ?? null)) {
        skipped++;
        continue;
      }

      // 개인 설정이 없는 회원은 발송하지 않음
      const personalSettings = settingsMap.get(userId);

      if (!personalSettings) {
        preferenceSkipped++;
        continue;
      }

      const pushBossSettings = personalSettings.push_boss_settings ?? {};
      const weeklyEnabled = pushBossSettings.__weekly_enabled === true;
      const fixedEnabled = pushBossSettings.__fixed_enabled === true;

      // 필드보스와 주간 룻권 푸시의 전체 사용 스위치를 서로 분리합니다.
      // 개인설정의 최상위 푸시 스위치가 꺼져 있으면
      // 필드보스와 주간 룻권 푸시를 모두 중단합니다.
      if (!personalSettings.push_enabled) {
        preferenceSkipped++;
        continue;
      }

      // 방해금지 시간에는 두 종류 모두 발송하지 않음
      if (isInQuietHours(personalSettings, now)) {
        quietSkipped++;
        continue;
      }

      // 회원 개인 설정에 허용된 이벤트만 추림
      const userServerId = selectedServerMap.get(userId) ?? 1;

      const personalFieldEvents = personalSettings.push_enabled
        ? dueEvents.filter((event) => {
        // 각 회원의 profiles.last_server_id와 일치하는 서버 알림만 전달
        if (event.serverId !== userServerId) return false;

        if (!isAlertEnabled(personalSettings, event.alertKey)) {
          return false;
        }

        if (!isBossPushEnabled(personalSettings, event.bossId)) {
          return false;
        }

        return true;
      })
        : [];

      const personalWeeklyEvents = weeklyEnabled
        ? weeklyDueEvents.filter((event) => {
            if (!isAlertEnabled(personalSettings, event.alertKey)) return false;

            // 주간 룻권은 요일·보스별 선택값을 항상 우선 적용합니다.
            // 과거 저장 데이터에 요일별 키가 없으면 기존 보스별 설정으로 호환합니다.
            const dayBossKey = "weekly_day:" + event.dayOfWeek + ":" + event.scheduleId;
            const dayBossSelection = pushBossSettings[dayBossKey];
            if (typeof dayBossSelection === "boolean") {
              return dayBossSelection;
            }

            return pushBossSettings["weekly:" + event.scheduleId] !== false;
          })
        : [];

      const personalFixedEvents = fixedEnabled
        ? fixedDueEvents.filter((event) => {
            const legacyKey = `fixed:${event.rowIndex}:${event.dayIndex}`;
            const bossKey = `fixed:${event.rowIndex}:${event.dayIndex}:${encodeURIComponent(event.bossName)}`;
            const selected = pushBossSettings[bossKey];
            if (typeof selected === "boolean" ? !selected : pushBossSettings[legacyKey] === false) return false;
            return isAlertEnabled(personalSettings, event.alertKey);
          })
        : [];

      const personalEvents = [...personalFieldEvents, ...personalWeeklyEvents, ...personalFixedEvents];

      if (personalEvents.length === 0) {
        preferenceSkipped++;
        continue;
      }

      // =====================================
      // 알림 내용 구성
      // =====================================

      const groups = new Map<string, string[]>();

      for (const event of personalEvents) {
        const names = groups.get(event.alertLabel) ?? [];
        const scheduledTime = new Intl.DateTimeFormat("ko-KR", {
          timeZone: personalSettings.timezone || "Asia/Seoul",
          hour: "2-digit",
          minute: "2-digit",
          hourCycle: "h23",
        }).format(new Date(event.scheduledAt));
        const displayName = `${event.bossName} (예정 ${scheduledTime})`;

        if (!names.includes(displayName)) {
          names.push(displayName);
        }

        groups.set(event.alertLabel, names);
      }

      const body = [...groups.entries()]
        .map(([label, names]) => {
          return `${label}: ${names.join(", ")}`;
        })
        .join("\n");

      const hasSpawn = personalEvents.some((event) => event.alertKey === "spawn");
      const weeklyOnly = personalWeeklyEvents.length > 0 &&
        personalFieldEvents.length === 0 && personalFixedEvents.length === 0;
      const fixedOnly = personalFixedEvents.length > 0 &&
        personalFieldEvents.length === 0 && personalWeeklyEvents.length === 0;

      const title = hasSpawn
        ? "LINEAGE W 보스 출현!"
        : weeklyOnly
          ? "LINEAGE W 주간 룻권 알림"
          : fixedOnly
            ? "LINEAGE W 고정보스 알림"
            : "LINEAGE W 보스 알림";

      const eventIds = personalEvents
        .map((event) => event.eventId)
        .sort();

      // 기기별 + 이벤트별 중복 발송 방지
      const eventKey =
        `${subRow.id}|${eventIds.join("|")}`;

      // =====================================
      // 중복 발송 방지 기록
      // =====================================

      const { error: logError } = await db
        .from("push_delivery_log")
        .insert({
          event_key: eventKey,
        });

      if (logError) {
        if (logError.code === "23505") {
          skipped++;
          continue;
        }

        throw logError;
      }

      // =====================================
      // 푸시 메시지
      // =====================================

      const payload = JSON.stringify({
        title,
        body,
        url: "https://jangdongkyun.github.io/lineagew-boss-timer/",
        tag: `boss-${Math.floor(now / WINDOW_MS)}`,
      });

      // =====================================
      // 실제 푸시 발송
      // =====================================

      try {
        const subscriber = appServer.subscribe(
          subRow.subscription,
        );

        await subscriber.pushTextMessage(payload, {
          ttl: 30,
          urgency: "high",
          topic: `boss-${Math.floor(now / WINDOW_MS)}`,
        });

        sent++;

      } catch (pushError) {
        failed++;

        // 실패 시 재시도할 수 있도록 발송 기록 삭제
        await db
          .from("push_delivery_log")
          .delete()
          .eq("event_key", eventKey);

        const message = String(pushError);

        // 만료된 구독 삭제
        if (
          message.includes("404") ||
          message.includes("410") ||
          message.toLowerCase().includes("gone")
        ) {
          await db
            .from("push_subscriptions")
            .delete()
            .eq("id", subRow.id);
        }

        console.error(
          "Push send failed",
          subRow.id,
          pushError,
        );
      }
    }

    return json({
      ok: true,
      due: dueEvents.length + weeklyDueEvents.length + fixedDueEvents.length,
      fieldBossDue: dueEvents.length,
      weeklyLootDue: weeklyDueEvents.length,
      fixedBossDue: fixedDueEvents.length,
      subscriptions: subscriptions.length,
      sent,
      skipped,
      quietSkipped,
      preferenceSkipped,
      failed,
      message: "회원별 푸시 설정에 따라 필드보스, 고정보스 및 주간 룻권 알림을 처리했습니다.",
    });

  } catch (error) {
    console.error("boss-push error", error);

    return json({
      error: String(error),
    }, 500);
  }
});