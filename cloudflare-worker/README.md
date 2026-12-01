# 보탐봇 보스 푸시 발송기

## 동작 방식
- 컷 기록 저장/수정/취소 후 Cloudflare Worker가 보스 출현 예정 시각의 푸시를 Cloudflare Queue에 예약합니다.
- Queue 소비자가 예약 시각에 Firestore의 최신 컷 기록, 서버, 회원 설정, 기기 토큰을 다시 확인합니다.
- 조건을 만족한 승인 회원의 활성 FCM 기기로 Firebase Cloud Messaging HTTP v1을 통해 푸시를 발송합니다.
- 필드보스 푸시 알림 시점: 5분 전, 3분 전, 1분 전, 출현 시각.
- 회원별 푸시 켜기/끄기, 알림 시점, 조용한 시간, 보스별 수신 설정을 적용합니다.
- Firebase Blaze 및 Cloud Functions는 사용하지 않습니다. Cloudflare Workers/Queues와 Firebase Cloud Messaging을 사용합니다.

## Cloudflare에 등록할 값
Worker Settings > Variables and Secrets에서 다음 값이 필요합니다.

- Secret: `FIREBASE_SERVICE_ACCOUNT` — Firebase 프로젝트 서비스 계정 JSON 전체
- Variable: `FIREBASE_PROJECT_ID` — `lineagew-boss-timer-seoul`
- Variable: `FIREBASE_WEB_API_KEY` — Firebase 웹 API 키

서비스 계정에는 Firestore 데이터 읽기 권한과 Firebase Cloud Messaging API 발송 권한이 필요합니다. Google Cloud 프로젝트에서 Firebase Cloud Messaging API가 활성화되어 있어야 합니다. 권한이 없으면 Worker 로그에 FCM 403 오류가 기록됩니다.

서비스 계정 JSON이나 개인 키를 GitHub 또는 채팅에 올리지 마세요. 기존 Cloudflare Secret을 그대로 사용하며, Secret 값을 다시 입력할 필요는 없습니다.

## 배포
프로젝트 폴더의 `cloudflare-worker` 디렉터리에서 실행합니다.

```sh
npx wrangler login
npx wrangler deploy
```

## 확인
- `GET /health`는 Worker와 Queue 연동 버전을 확인합니다. 이 요청 자체는 푸시를 보내지 않습니다.
- 실제 푸시 성공/실패와 대상 기기 수는 Cloudflare Dashboard > Workers & Pages > botam-boss-push-dryrun > Logs에서 `BOTAM_FCM_DELIVERY` 또는 오류 로그를 확인합니다.

## 주의
- 실제 푸시는 회원이 앱에서 푸시를 켜고, 기기 토큰이 등록되어 있으며, 현재 선택 서버와 일치할 때만 발송됩니다.
- 사용자별 조용한 시간에는 발송하지 않습니다.
