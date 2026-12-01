# LINEAGE W Botam Push Worker (staging)

기존 정적 사이트 Worker `lineagew-boss-timer`와 별도로 배포하는 푸시 발송 Worker입니다. 기존 사이트 Worker, Firebase 데이터, Supabase 운영 서비스는 이 Worker 배포로 변경되지 않습니다.

## 예약 방식
- Cloudflare Worker + SQLite-backed Durable Object Alarm
- Firestore REST API 및 FCM HTTP v1
- 분 단위 폴링이 아니라 다음 알림 시각마다 예약 알람을 실행합니다.
- 필드보스: 서버별 컷 기록과 `respawn_hours`로 다음 출현 시각 계산
- 고정보스: `fixed_boss_schedule/1`의 요일·시간표 사용
- 주간 룻권: `weekly_loot_schedule`의 요일·시간표 사용
- 회원별 활성 계정, 푸시 ON/OFF, 5분/3분/1분/출현, 보스 선택, 방해금지 시간 적용
- 기존 서비스 워커가 알림을 한 번만 표시하도록 FCM은 data-only 형식으로 전송

## Cloudflare 배포
1. Cloudflare Workers & Pages에서 새 Worker를 GitHub 저장소로 생성합니다.
2. 저장소 `jangdongkyun/lineagew-boss-timer`, 브랜치 `firebase-push-worker-staging`을 선택합니다.
3. Root directory를 `/push-worker`로 지정합니다.
4. Build command는 비우고 Deploy command는 `npx wrangler deploy`로 설정합니다.
5. Worker 이름은 `lineagew-boss-push`로 유지합니다. 기존 `lineagew-boss-timer`를 덮어쓰면 안 됩니다.
6. `FIREBASE_SERVICE_ACCOUNT_JSON`은 Worker Secret으로 등록합니다. `FIREBASE_WEB_API_KEY`와 `ALLOWED_ORIGINS`는 wrangler.toml에 설정되어 있습니다.

## 최초 예약 구성
배포 후 `https://lineagew-boss-push.applepodo.workers.dev/health`가 `ok: true`를 반환하는지 확인합니다.
관리자 계정의 Firebase ID token으로 `POST /admin/rebuild`를 한 번 호출하면 현재 보스와 시간표를 예약합니다.

이후 Firebase 앱은 다음 시점에 자동으로 예약을 갱신합니다.
- 필드보스 컷 등록·수정·취소·복구
- 보스 재출현 시간 또는 배율 변경
- 고정보스·주간 룻권 시간표 저장

## 테스트 전 유의사항
- 현재 브랜치는 staging 전용이며 운영 서비스에는 자동 반영되지 않습니다.
- Durable Object Alarm은 예정 시각에 실행되도록 예약되지만 Cloudflare의 유지보수·장애 시 최대 약 1분 지연될 수 있습니다.
- 최초 배포 후 관리자 예약 재구성, 실제 앱 등록 토큰 발송, 중복 방지 및 시간표 검증을 완료한 뒤 운영 브랜치에 반영합니다.
