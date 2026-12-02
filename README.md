# MATSCI: HIDDEN WORD

## 브라우저에서 수업 열기

학생 기본 사이트에서 **게임 열기**를 누릅니다. 학생은 화면의 QR을 스캔해 이름으로 입장합니다. 진행자는 공용 컴퓨터에서 **게임 열기**를 누르고 그 화면을 프로젝터에 띄웁니다. 같은 화면에서 **게임 시작하기**, 힌트, 답안 공개와 점수를 관리합니다. 한 명이 입장하면 가상 플레이어 다섯 명이 함께 참가합니다. 이 모드에서는 Firestore가 상태를 공유하고 진행자 브라우저가 사전 기반 유사도와 점수를 계산합니다.

기존 Firebase 프로젝트에는 `npx -y firebase-tools@latest deploy --only firestore:rules --project scikey-words`를 한 번 실행합니다. 수업 중에는 별도의 터미널 프로세스가 필요하지 않습니다.



재료과학 한국어·영어 전공 용어를 활용하는 실시간 수업 게임입니다. 학생 화면과 암호로 보호되는 운영용 프로젝터를 제공합니다.

## 무료 로컬 실행

Node.js 22.12 이상, npm, Java 21 이상이 필요합니다. 실제 수업 명단은 에뮬레이터에 등록할 수 없습니다.

```bash
npm ci
npm --prefix functions ci --ignore-scripts
bash scripts/fetch-model.sh
npm run emulators
```

다른 터미널에서 `npm run dev`를 실행합니다. 자동 통합 테스트가 가상 명단과 테스트 세션을 생성해 10개 조의 입장, 투표, 10개 조의 순차 출제 및 점수를 검사합니다.

기본 포트는 Vite 5173, Auth 9099, Firestore 8080, Functions 5001입니다. 모델을 처음 받으면 약 130MB를 다운로드합니다. 모델 캐시 경로는 `EMBEDDING_CACHE_DIR`로 지정할 수 있습니다.

```bash
npm test
npm run test:model
npm run build
node scripts/integration.mjs
```

통합 테스트는 실행 중인 로컬 에뮬레이터를 사용하며 테스트용 가상 명단과 세션을 생성합니다. 테스트를 서버 로직 위주로 빠르게 반복하려면 `MATSCI_SKIP_LOAD=1 node scripts/integration.mjs`를 사용합니다.

## 실제 수업 배포

1. [Firebase Console](https://console.firebase.google.com/) → **프로젝트 추가**에서 게임 전용 프로젝트를 만듭니다. Analytics는 선택 사항입니다. 프로젝트 ID를 기록합니다. 구독 전환은 소유자의 비용 승인 후에 진행합니다.
2. **프로젝트 개요 → 앱 추가 → 웹(`</>`)**에서 웹 앱을 등록하고 SDK 구성값 `projectId`, `apiKey`, `authDomain`, `appId`를 기록합니다.
3. **빌드 → Authentication → 시작하기 → 로그인 방법**에서 **익명** 및 **이메일/비밀번호**를 활성화합니다. **Authentication → 설정 → 승인된 도메인**에 GitHub Pages 호스트를 추가합니다. 예를 들어 `grainsize.github.io`를 추가합니다.
4. **Authentication → 사용자 → 사용자 추가**에서 교수자 계정을 생성하고 UID를 기록합니다. 터미널에서 `gcloud auth application-default login`으로 새 Firebase 프로젝트에 권한이 있는 계정에 로그인합니다. `node scripts/grant-admin.cjs PROJECT_ID USER_UID`를 실행하고 교수자는 브라우저에서 다시 로그인합니다.
5. **빌드 → Firestore Database → 데이터베이스 만들기**에서 Standard 기본 데이터베이스를 **프로덕션 모드**로 만듭니다. Functions 리전은 서울(`asia-northeast3`)이며 같은 리전을 선택하면 네트워크 거리를 줄일 수 있습니다.
6. Firebase Cloud Functions와 Cloud Scheduler는 **Blaze**가 필요합니다. 승인이 있으면 신규 프로젝트의 **사용량 및 결제**에서 Blaze를 설정하고 Google Cloud **결제 → 예산 및 알림**에서 예산 알림을 등록합니다. 예산 알림은 지출을 자동으로 제한하지 않습니다. 아래 명령에서 신규 프로젝트 ID를 반드시 명시합니다.

   ```bash
   npx firebase-tools login
   npx firebase-tools deploy --project PROJECT_ID --only firestore:rules,functions
   ```

7. [GitHub 새 저장소 만들기](https://github.com/new)에서 `matsci-hidden-word` 공개 저장소를 만든 뒤 소스를 `main`에 푸시합니다. 저장소에서 **Settings → Secrets and variables → Actions → Variables → New repository variable**에서 다른 Firebase 프로젝트를 사용할 때만 `.env.example`의 네 개 `VITE_FIREBASE_*` 변수를 추가합니다. 이 저장소의 Pages 워크플로는 기본적으로 `scikey-words` 웹 앱을 사용합니다. Firebase 웹 앱 구성값은 공개 클라이언트용입니다. 교수자 비밀번호와 관리자 자격증명은 저장소에 추가하지 않습니다.
8. **Settings → Pages → Build and deployment → Source → GitHub Actions**를 선택합니다. **Actions → Deploy MATSCI to GitHub Pages → Run workflow**를 실행합니다.
9. Pages 배포가 성공하면 학생용 기본 주소는 `https://ACCOUNT.github.io/matsci-hidden-word/`, 프로젝터는 수업용 맥에서 `http://127.0.0.1:8788/#/display`를 사용합니다. 교수자가 세션을 만든 뒤 **학생 접속** 카드의 세션별 URL과 QR 코드를 공유합니다.

### 교수자 운영 순서

수업용 맥에서 `bash scripts/start-mac-class.sh ngrok`으로 게임 서버와 교수자 화면을 함께 시작하고 `http://127.0.0.1:8788/#/display`에서 설정해 둔 5자리 비밀번호로 로그인합니다. 프로젝터에서 수업을 열면 대기실의 조별 명단과 진행 버튼이 함께 표시됩니다. 전광판은 출제 조의 힌트를 즉시 표시합니다. 이번 추리가 마감되면 **답안 보기**에서 조별 제출 단어를 확인할 수 있습니다. 출제 정답은 맞힌 조가 있을 때 공개됩니다.

1. 교수자 화면에서 **새 수업 · 대기실 열기**를 누르면 기존 명단으로 새 수업을 시작합니다. **저장된 수업 전광판 열기**는 해당 수업의 마지막 단계부터 이어갑니다. 아직 등록한 수업이 없다면 맥의 다운로드 폴더에 학번을 포함한 `materials_teams.json`을 저장합니다. 교수자 화면에서 **새 수업 · 대기실 열기**를 누르면 명단을 자동 등록합니다. 형식은 `{"groups":[[{"name":"학생 이름","studentNumber":"12345678"}], …]}`입니다. 10개 조를 모두 등록하세요. 이 파일은 교수자의 브라우저에서 인증된 Functions를 통해 Firestore로 입력됩니다.
2. 교수자는 학생이 로그인하기 전에 수업 세션을 대기실 상태로 준비해 둡니다. 실제 수업을 만들면 기본 주소가 자동 연결됩니다. 기존 세션이나 가상 세션은 교수자 화면에서 **학생 기본 주소에 이 세션 연결**을 누릅니다. 프로젝터 대기실에 조별 명단이 나옵니다. 학생은 기본 주소에서 본명과 8자리 학번으로 로그인하면 등록된 조를 바로 확인합니다. 각 조 첫 접속자는 조장이 되며, 교수자는 **접속 현황**에서 조장을 교체하거나 접속을 초기화할 수 있습니다.
3. 학생은 대기실에서 소속 조를 확인합니다. 전광판에서 **개인 연습 시작**을 누르면 학생이 단어 두 개를 비교할 수 있습니다. 출제 선택은 취소해 개인 연습으로 돌아갈 수 있습니다. 본게임을 취소하면 해당 게임 기록을 초기화하고 같은 후보로 출제 단어를 다시 선택합니다. 두 취소 모두 학생 접속과 조장 지정은 유지합니다.
4. **출제 단어 선택 시작**을 누릅니다. 조원은 후보 4개 중 하나에 투표하고 조장이 최종 확정합니다. 제한 시간 내 확정이 어려우면 **선택 시간 1분 연장**을 사용할 수 있습니다. 접속한 두 조 이상이 본게임 단어를 확정하면 **본게임 시작**을 누릅니다. 참가 조는 무작위 순서로 한 문제씩 출제합니다. 조원 전원의 접속은 필요하지 않으며, 시작 시 접속자가 없는 조는 관전할 수 있습니다.
5. 힌트 유사도 65% 이상, 힌트 수 한도, 제한 시간 종료 중 하나에 도달하면 첫 추리 시간이 시작됩니다. 힌트 한도까지 모두 65% 미만이면 자동 힌트도 공개됩니다. 정답 조가 없으면 전광판에서 다음 차를 시작합니다. 다음 차수에는 기존 공개 힌트로 추리합니다. 조원은 게임 안 재료용어사전에서 후보를 찾아 말로 공유하고, 조장 기기 한 대에서 조별 답 하나를 제출합니다. 정답 조가 나오거나 3차까지 끝나면 라운드가 종료됩니다. 라운드가 종료되면 **다음 조 출제**로 진행합니다. 본게임이 끝나면 **최종 결과 시작**을 누릅니다.
6. 학습 복습용 결과는 학생 화면에서 확인할 수 있습니다. 교수자는 JSON 또는 CSV를 저장할 수 있습니다. JSON 결과에는 접속 명단이 있으므로 공개 공유에 주의하세요. **게임 초기화**는 참가자를 유지한 채 라운드와 점수를 지우며 **세션 삭제**는 명단과 결과를 지웁니다.

## 용어와 점수

게임의 재료용어사전은 정의가 있는 500개 용어를 제공합니다. 기본 용어 326개와 첨부된 금속용어집에서 골라 정의를 추가한 용어 174개입니다. 사전에 정답 후보 여부나 유사도 점수는 표시하지 않습니다. 실전 중 숨겨진 탭에서 돌아오면 수업 규칙을 다시 안내하며, 이탈 기록이나 감점은 저장하지 않습니다.


- 출제 후보는 14개 분야에서 고른 120개 개념입니다. 개인 연습에 공개된 예시 개념은 출제 후보에서 제외됩니다. 전체 용어집의 나머지 정의와 별칭은 유사도와 기존 세션 호환에 사용됩니다. 대기실의 **학생 명단 · 용어집**에서 현재 JSON을 받은 뒤 수정해 다시 올립니다. CSV 열은 `id,ko,en,aliases,field,definition,related,difficulty,eligible`입니다. 배열 항목은 `|`로 구분합니다. 분야 필터를 쉼표로 입력할 때는 현재 용어집의 분야 표기를 사용합니다.
- 등록된 한국어·영어·약어가 동일한 개념 ID로 매핑되면 100.0%입니다. 나머지는 multilingual-e5-small의 고정된 ONNX 리비전으로 384차원 임베딩을 생성합니다. 등록 용어의 경우 정의와 관련 개념을 함께 모델에 입력합니다. 미등록 입력도 처리하며 팀·단계가 달라도 같은 엔진을 사용합니다.
- 코사인 유사도로 모델 점수를 만든 뒤, 용어집의 직접 관련어와 120개 출제 후보를 모두 포함하는 개념군으로 보정합니다. 해설에 등록된 직접 관련어는 86% 이상, 같은 개념군의 용어는 58% 이상입니다. 명시한 개별 용어쌍의 점수는 우선 적용합니다. 기본 출제 후보 120개 모두에 70%를 넘는 사전 힌트가 두 개 이상 있으며, 검토한 공정·조직·물성·측정 관계의 기본 점수는 78%입니다. 개념의 바로 위 범주는 79%, 두 단계 위는 68%, 세 단계 위는 60%입니다. 등록 개념에 율·률·속도·계수·지수를 붙여 만든 한글 측정 용어는 90%로 평가합니다. 직접 관계나 공통 개념군이 확인되지 않은 비교는 84.9% 이하이며 100%는 동일 개념에 사용합니다. Firestore에는 임베딩과 보정 전 모델 점수를 저장합니다.
- 실전 답안은 유사도 65% 이상이면 정답으로 인정합니다. 공개 힌트와 같은 개념은 답안으로 제출할 수 없습니다. 정답을 맞힌 조가 없으면 출제 정답을 공개하지 않습니다. 금지 힌트는 등록된 별칭 및 정규화된 일치 기준으로 판정합니다. 사전에 없는 동의 표현이 있으면 수업 전에 별칭으로 추가하세요. 별칭을 바꾸더라도 진행 중인 세션의 용어집은 잠겨 있습니다.
- 정답을 맞힌 조마다 1차 3점, 2차 2점, 3차 1점을 받고 오답은 0점입니다. 힌트 제시와 각 추리 차수의 기본 시간은 각각 2분입니다. 제출 마감까지 정답은 공개되지 않습니다. 유효한 힌트를 낸 출제 조는 아무도 맞히지 못하면 차수에 따라 1·2·3점을 누적합니다. 같은 총점은 공동 우승으로 표시하고 표 안의 순서는 정답 수, 오답 수, 조 번호 순으로 정렬합니다.

## 비용과 유지보수

GitHub Pages는 공개 저장소에서 GitHub Free로 운영할 수 있습니다. 모델은 서버에서 자체 실행하므로 임베딩 API 호출료가 없습니다. Blaze를 켜면 Functions CPU·메모리·호출, Firestore 읽기·쓰기·저장, 스케줄러·빌드·아티팩트 및 네트워크에 사용량 기반 요금이 생길 수 있습니다. 67명 한 수업 기준으로 전체 상태 갱신이 400회면 이를 듣는 참가자 67명의 공개 문서 읽기만 약 26,800회입니다. 별도 조별 구독, 활동 확인, 캐시 요청과 재연결은 추가되므로 실제 청구액은 배포 후 콘솔에서 측정해야 합니다. 쿼터와 요금은 [Firebase 가격표](https://firebase.google.com/pricing)에서 확인하세요.

Functions 로그에서 장애 비율과 모델 최초 로드 시간을 확인합니다. 다른 수업에는 새 세션을 만들고 해당 수업의 명단·출제 범위를 등록합니다. 공개 Pages 결과와 브라우저의 Firebase 도메인 설정을 먼저 검증한 뒤, 학생·프로젝터 화면을 별도 기기에서 열어 수업 전에 합동 테스트를 진행하세요.

### Spark 플랜에서 별도 서버 실행

Firebase Authentication과 Firestore는 Spark 프로젝트에 그대로 유지할 수 있습니다. 게임 명령과 임베딩 계산은 별도의 Node.js 22 서버에서 실행합니다. 이 서버는 교사 PC 또는 별도 호스트에 둘 수 있으며, 학생 접속 시간에는 켜져 있어야 합니다.

1. 서버에서 `npm --prefix functions ci --ignore-scripts`와 `bash scripts/fetch-model.sh`를 실행합니다.
2. 프로젝트별 접근 권한을 가진 Google Application Default Credentials를 서버에 설정합니다. 로컬 Google Cloud SDK에서는 `gcloud auth application-default login`을 사용할 수 있습니다. 서버의 환경 변수로 `GOOGLE_CLOUD_PROJECT=scikey-words`를 설정합니다. 인증 정보는 서버에만 보관합니다.
3. `npm --prefix functions run serve`로 서버를 실행합니다. 기본 포트는 8787입니다. `GAME_ORIGIN` 기본값은 `https://grainsize.github.io`입니다.
4. HTTPS 프록시 또는 호스팅으로 학생 브라우저에서 접근 가능한 API 주소를 마련하고, GitHub Actions 저장소 변수 `VITE_GAME_COMMAND_URL`에 `https://<서버 주소>/command`를 넣어 Pages를 빌드합니다. 자가 운영 시 HTTPS 주소를 제공하는 서비스의 정책과 비용을 확인하세요.

이 방식에서도 학생 명단 확인, 인증 토큰 검사, 조별 권한, 점수 판정, 임베딩 모델은 기존 코드가 처리합니다. Firestore Spark 사용량 한도가 적용됩니다.

#### Docker 호스트에 배포

루트의 `Dockerfile`은 게임 API와 고정 버전 임베딩 모델을 포함합니다. Docker를 지원하는 호스트에 이 저장소를 배포하고 포트 `7860`을 사용합니다. 공개 HTTPS 주소의 `/healthz`에서 프로세스 상태를 확인할 수 있습니다.

Hugging Face Spaces를 사용하는 경우 Docker SDK와 CPU Basic을 선택합니다. Space 저장소의 README YAML 헤더에 `sdk: docker`와 `app_port: 7860`을 설정합니다. 서버는 아래 호스트 설정을 사용합니다.

- 변수 `GOOGLE_CLOUD_PROJECT`는 `scikey-words`입니다.
- 변수 `GAME_ORIGIN`은 `https://grainsize.github.io`입니다.
- 호스트가 Google ADC를 지원하지 않으면, 해당 프로젝트에서 Firestore 쓰기 권한을 부여한 전용 서비스 계정의 JSON을 **호스트의 비밀 설정** `FIREBASE_SERVICE_ACCOUNT_JSON`에 저장합니다. 이 값은 GitHub 워크플로, 저장소, 브라우저에 넣지 않습니다.

무료 호스트는 유휴 상태에서 정지할 수 있습니다. 수업 전에 호스트를 깨우고 테스트 세션에서 학생 입장과 단어 유사도 응답을 확인합니다.

#### 수업 중 Mac에서 실행

Mac에 Node.js, Google Cloud CLI, cloudflared를 설치하고 `gcloud auth application-default login`으로 `scikey-words`에 권한이 있는 Google 계정을 연결합니다. 저장소를 내려받은 뒤 `bash scripts/start-mac-class.sh`를 실행합니다. 스크립트는 게임 서버, 교수자 서버, Mac 잠자기 방지 및 HTTPS 터널을 함께 실행하고 기본 브라우저에 교수자 화면을 엽니다. 수업이 끝나면 같은 터미널에서 Ctrl+C로 종료합니다.

임시 Cloudflare 주소는 터널을 새로 켤 때 달라집니다. 수업 전에 출력된 HTTPS 주소 끝에 `/command`를 붙여 GitHub Pages의 게임 서버 설정에 반영하고 배포하세요. 학생에게 공유하는 Pages 주소는 그대로 유지됩니다. Mac의 덮개는 열어 두고 인터넷 연결을 유지하세요.

Cloudflare 임시 주소 발급이 실패하면 ngrok을 설치하고 ngrok 대시보드의 인증 설정을 마친 뒤 `bash scripts/start-mac-class.sh ngrok`으로 시작할 수 있습니다. 출력된 공개 HTTPS 주소를 Pages의 서버 설정에 사용합니다.
