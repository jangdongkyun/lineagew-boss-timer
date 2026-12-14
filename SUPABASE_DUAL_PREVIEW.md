# Firebase + Supabase 이중 연동 미리보기

## 동작 원칙
- Firebase Firestore가 계속 원본 데이터 저장소입니다.
- 보스/컷/고정보스/주간 룻권 변경은 Firebase 저장 성공 후 Supabase에 보조 복제합니다.
- Supabase 복제가 실패해도 Firebase 저장을 되돌리거나 컷 등록을 막지 않습니다.
- 일반 컷 입력은 컷당 Edge Function 1회 호출로 복제합니다. 반복 조회/폴링/Cron은 사용하지 않습니다.
- 관리자 로그인 시 최초 1회 Firebase 데이터를 Supabase 기존 테이블에 맞춰 동기화합니다.
- 기존 `boss-push` 함수 및 알림 설정은 수정하지 않습니다.
- 기존 staging Hosting 사이트와 Firestore 규칙은 배포 대상에 포함하지 않습니다.

## Supabase 구성
- Project: `jswekbrsjkylrwhgvvre`
- Edge Function: `botam-firebase-shadow-sync`
- 사용 테이블: `bosses`, `botam_firebase_boss_map`, `botam_live_cuts`, `fixed_boss_schedule`, `weekly_loot_schedule`
- service role key는 Edge Function 런타임 환경에서만 사용합니다. 브라우저에는 publishable key만 포함됩니다.

## 새 Firebase Hosting 사이트 만들기
Windows PowerShell에서 기존 저장소 폴더로 이동한 뒤 아래 순서로 실행합니다.

```powershell
git fetch origin
git checkout -b feature/firebase-supabase-dual-preview origin/feature/firebase-supabase-dual-preview

firebase.cmd hosting:sites:create botam-lineagew-supabase-preview-2026 --project lineagew-boss-timer-seoul

firebase.cmd deploy --config firebase.supabase-preview.json --project lineagew-boss-timer-seoul --only hosting
```

사이트 ID가 이미 사용 중이라는 오류가 나면 사용 가능한 다른 ID로 바꾸고 `firebase.supabase-preview.json`의 `hosting.site` 값도 동일하게 수정합니다.

## 예상 주소
`https://botam-lineagew-supabase-preview-2026.web.app`

사이트 생성 및 Hosting 배포가 성공한 뒤에만 이 주소가 열립니다. 이 설정은 기존 `botam-lineagew-staging` 사이트를 변경하지 않습니다.

## 확인 항목
1. 새 주소에서 관리자 로그인 후 Supabase 최초 복제 성공 여부 확인.
2. Firebase 컷 입력이 정상 저장되는지 확인.
3. Supabase `botam_live_cuts`에 같은 보스의 최신 컷 시각이 복제되는지 확인.
4. 관리자 보스 주기/배율 변경과 시간표 변경이 Supabase에도 반영되는지 확인.
5. Supabase 복제 실패 시에도 Firebase 원본 기능이 정상 유지되는지 확인.

## 현재 제한
- 이 버전은 Firebase → Supabase 보조 복제 단계입니다. Supabase 단독 읽기/운영 전환(failover)은 아직 켜지지 않았습니다. 기존 Firebase가 중단되어도 자동으로 Supabase로 전환한다고 가정하면 안 됩니다.
- 앱 종료 상태의 관리자 전용 출현 푸시는 아직 이 미리보기 버전에 연결하지 않았습니다. 기존 `boss-push`는 여러 이용자/여러 알림 시점을 처리하는 기존 함수이므로 덮어쓰지 않았습니다. 관리자 한 명에게 출현 시각만 보내는 방식과 일회성 예약 실행을 별도로 검증한 뒤 연결해야 합니다.
- 확인 당시 Supabase Cron에는 하루 1회 정리 작업만 있었고, 분 단위 폴링 작업은 추가하지 않았습니다.
