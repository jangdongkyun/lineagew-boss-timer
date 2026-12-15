# Supabase 단독 미리보기

## 동작 원칙
- 보스/컷/고정보스/주간 룻권 데이터의 원본은 Supabase입니다.
- 컷 입력은 Supabase RPC `botam_register_boss_cut`으로만 저장합니다. Firebase로 컷을 복제하지 않습니다.
- 출현 시각은 컷 입력 또는 보스 주기 변경 시에만 계산하고, 보스별 1회성 `pg_cron` 예약을 생성합니다.
- 새 컷 입력 시 기존 예약을 취소하고 최신 컷 기준으로 다시 예약합니다.
- 1초 갱신은 화면 카운트다운 표시 전용이며, 출현 시각 DB 조회/푸시 폴링에 사용하지 않습니다.
- 일반 이용자는 앱이 열린 동안 브라우저 타이머로 Chrome 알림을 받습니다.
- 관리자는 Supabase Web Push 구독을 등록하면 앱이 종료되어도 출현 시각 푸시를 받도록 설계했습니다.
- 관리자 인증은 Supabase Auth가 우선이며, 기존 Firebase Auth는 계정 전환 기간의 보조 경로입니다.
- 기존 Firebase 운영 Hosting과 기존 데이터는 이 브랜치에서 변경하지 않습니다.

## Supabase 구성
- Project: `jswekbrsjkylrwhgvvre`
- Data: `bosses`, `botam_live_cuts`, `fixed_boss_schedule`, `weekly_loot_schedule`
- 전체 보스 27개의 기본 배율을 1배로 맞추고, `respawn_hours = base_respawn_hours`로 정정했습니다.
- 예약 테이블: `boss_spawn_push_jobs`
- Edge Functions: `botam-admin-api`, `boss-spawn-push`
- Service role key와 VAPID private key는 Edge Function 런타임에서만 사용합니다.

## 미리보기
- Hosting site: `botam-lineagew-supabase-preview-2026`
- URL: `https://botam-lineagew-supabase-preview-2026.web.app`
- GitHub Actions의 `Deploy Supabase-only Firebase Hosting preview` 워크플로가 `FIREBASE_TOKEN` 저장소 비밀값이 있을 때만 `supabase-only` 미리보기 채널로 배포합니다. 토큰이 없으면 아무 사이트도 변경하지 않고 건너뜁니다.

## 확인 항목
1. Supabase Auth 관리자 계정으로 로그인되는지 확인합니다. 기존 Firebase 계정만 동작하는 경우 Firebase fallback으로 로그인되며, Supabase Auth 비밀번호 전환이 필요합니다.
2. 비로그인 상태에서 컷 입력 후 `botam_live_cuts`에 최신 컷만 저장되는지 확인합니다.
3. 컷 입력 직후 `boss_spawn_push_jobs`에 해당 보스의 예약이 1개만 생성되는지 확인합니다.
4. 같은 보스에 새 컷을 넣으면 기존 cron 예약이 취소되고 새 예약으로 교체되는지 확인합니다.
5. 관리자로 로그인해 푸시 ON을 누르고 브라우저 권한/Push 구독이 저장되는지 확인합니다.
6. 실제 기기에서 앱을 닫은 뒤 보스 출현 푸시가 도착하는지 확인합니다.
7. 일반 이용자는 앱을 열어 둔 상태에서만 Chrome 알림이 도착하는지 확인합니다.

## 주의
- `pg_cron` 예약은 분 단위입니다. 현재 컷 입력과 보스 주기가 분 단위로 맞는 경우 해당 분에 발송되며, 초 단위 정밀 예약은 보장하지 않습니다.
- 실제 브라우저 푸시 수신은 Chrome/OS 알림 설정, 권한, 기기 구독 상태에 영향을 받으므로 실기기 검증이 필요합니다.
- 기존 Firebase 운영 페이지는 배포/전환 승인 전까지 유지합니다.
