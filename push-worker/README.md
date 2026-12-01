# LINEAGE W Botam Push Worker (staging)

별도 푸시 발송 Worker입니다. 기존 정적 사이트 Worker와 Firebase/Supabase 앱 배포를 변경하지 않습니다.

## 구성
- Cloudflare Worker + SQLite-backed Durable Object Alarm
- Firebase Firestore REST API 및 FCM HTTP v1
- 매분 폴링하지 않고 다음 발송 시각에 Durable Object Alarm을 예약합니다.
- 필드보스는 서버별 컷 기록 및 보스 재출현 시간으로 다음 출현 시각을 계산합니다.
- 고정보스/주간 룻권은 Firestore 시간표에서 예약하고, 발송 후 다음 주 이벤트를 다시 예약합니다.
- 회원별 활성 상태, 푸시 사용 여부, 5분/3분/1분/출현 설정, 보스 선택, 방해금지 시간을 검사합니다.

## Cloudflare 설정
- Secret `FIREBASE_SERVICE_ACCOUNT_JSON`: Firebase 서비스 계정 JSON 전체
- Variable `FIREBASE_WEB_API_KEY`: Firebase Web API key
- `wrangler deploy` 실행

## 최초 예약 구성
승인된 관리자 Firebase ID token으로 `POST /admin/rebuild`를 호출합니다.
이후 컷 등록/수정/취소가 끝나면 로그인 ID token을 Bearer로 넣어 `POST /schedule/cut`에 다음 JSON을 전달합니다.

```json
{ "bossId": "Firestore 보스 문서 ID", "serverId": 1 }
```

시간표를 변경한 뒤에는 관리자가 `POST /admin/rebuild`를 다시 호출합니다.

## 앱 연동 전 확인
이 브랜치는 staging 전용 초안입니다. Firebase 앱의 컷 저장/수정/취소 함수 및 시간표 저장 함수에서 Worker를 호출하도록 연결하고, Cloudflare에 배포한 뒤 실제 기기 발송을 검증해야 합니다. 기존 서비스에 자동 배포되지는 않습니다.
