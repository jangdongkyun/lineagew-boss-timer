# LINEAGE W Botam Push Worker (staging)

별도 푸시 발송 Worker입니다. 기존 정적 사이트 Worker와 Firebase/Supabase 앱 배포를 변경하지 않습니다.

## 구성
- Cloudflare Worker + SQLite-backed Durable Object Alarm
- Firebase Firestore REST API 및 FCM HTTP v1
- 매분 폴링하지 않고 다음 발송 시각에 Durable Object Alarm을 예약합니다.
- 필드보스는 서버별 컷 기록에서 다음 출현 시각을 계산합니다.
- 고정보스/주간 룻권은 Firestore 시간표에서 다음 7일 예약을 생성합니다.
- 개인별 활성 상태, 푸시 사용 여부, 4개 알림 시점, 보스 선택, 방해금지 시간을 검사합니다.

## Cloudflare secrets / vars
- Secret `FIREBASE_SERVICE_ACCOUNT_JSON`: Firebase 서비스 계정 JSON 전체
- Var `FIREBASE_WEB_API_KEY`: Firebase Web API key

## 배포 후 최초 설정
관리자 계정으로 Firebase ID token을 넣어 `POST /admin/rebuild` 호출이 필요합니다.
컷 등록/수정 후에는 앱에서 `POST /schedule/cut`에 `{ "recordId": "...", "serverId": 1 }`을 전달해야 합니다.

## 주의
현재 파일은 staging 전용 초안입니다. 앱의 컷/시간표 저장 함수와의 자동 연결, 취소/변경 시 이전 예약 정리, 실제 기기 발송 테스트를 마친 뒤에만 운영 배포합니다.
