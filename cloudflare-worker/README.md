# 보탐봇 보스 푸시 발송기 - 테스트 전용

## 현재 안전 상태
- 이 버전은 **DRY RUN 전용**입니다.
- FCM 전송 코드가 없으며, 회원 기기로 푸시를 보내지 않습니다.
- Firestore 데이터를 읽어 분 단위 알림 예정 건과 회원/기기 대상 수만 계산합니다.
- delivery log를 쓰지 않습니다.
- Firebase Blaze / Cloud Functions는 사용하지 않습니다.

## Cloudflare에 등록할 값
Worker Settings > Variables and Secrets 에서 아래 값을 등록합니다.

- Secret: `FIREBASE_SERVICE_ACCOUNT` — Firebase 프로젝트 서비스 계정 JSON 전체
- Secret: `BOTAM_TEST_KEY` — 충분히 긴 임의 테스트 키

서비스 계정에는 Firestore 읽기 권한만 부여하는 것을 권장합니다. 이 JSON을 GitHub나 채팅에 올리지 마세요.\n\nWrangler CLI를 사용하는 경우 프로젝트 폴더에서 아래 명령으로 Secret을 등록합니다. 명령 실행 후 입력을 요청하면 값을 붙여넣고 Enter를 누르세요.\n\n```sh\nnpx wrangler secret put FIREBASE_SERVICE_ACCOUNT\nnpx wrangler secret put BOTAM_TEST_KEY\n```\n\n`BOTAM_TEST_KEY`는 다른 사이트에서 사용하지 않는 긴 임의 문자열로 설정하세요.

## 배포
프로젝트 폴더에서:
```sh
npx wrangler login
npx wrangler deploy
```

Cron은 1분 간격입니다. Cloudflare Free의 Cron CPU 제한 때문에 인증/Firestore 조회가 실제로 통과하는지 배포 후 확인해야 합니다. 통과를 보장할 수는 없습니다.

## 확인
- `https://<worker-name>.<account>.workers.dev/health`
- GET `/dry-run` 요청에 `x-botam-test-key: <BOTAM_TEST_KEY>` 헤더를 넣으면 계산 결과 JSON이 반환됩니다.

테스트 키를 URL 쿼리에 넣지 마세요. 로그에 남을 수 있습니다.

## 중요
실제 푸시 발송은 이 테스트 결과와 데이터 매핑을 검증한 뒤 별도 변경으로 진행합니다. 이 버전에는 실제 발송 기능이 없습니다.
