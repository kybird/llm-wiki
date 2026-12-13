---
tags: [index]

# Wiki Index

llm-wiki 프로젝트의 구조화된 지식 베이스입니다. `docs/raw/` 로그에서 추출한 핵심 개념과 패턴을 정리했습니다.

---

## Concepts

| 개념 | 설명 | 별칭 |
|------|------|------|
| [[스킬-콘텐츠-역류]] | 로컬에서 진화한 소비 레포 스킬이 정본 갱신에 **구(템플릿)버전으로 되돌려지는** 사고와, 그것을 막는 감지 계약. | skill backflow, 구템플릿 되돌림, diverged, 마커 생존 오판, 이중 카운터, 같은 버전 내용 분기 |
| [[agent-cli-contract]] | 이 CLI의 1차 사용자는 종료 코드와 출력으로만 판단하는 에이전트다 — 성공 보고는 실제 변경에 묶인다. | CLI 계약, silent no-op, 무조건 성공 보고, 모르는 플래그 거부, unknown flag rejection, validateFlags, 조용한 스로틀, 아는 죽음만 알아보는 복구 경로 |
| [[auto-update-copy-source]] | auto-update의 사본 동기화 소스는 **실행 중인 바이너리의 패키지 루트**다. | 사본 핑퐁, skill copy ping-pong, modified since read, 사본 재동기화, skill-version 회귀, auto-update 사본 동기화, 커밋 훅 사본 회귀 |
| [[card-file-anatomy]] | 칸반 카드 파일의 내부 계약 — Goal·AC는 센티넬 특별 취급(card.goal·card.ac), sections Map은 나머지만 담는다. kind·milestone 필드는 소속/종류를, outcome·outcome_at은 종결 카드의 사후 판정을 결정한다. | 카드 구조, 카드 파일 형식, sections Map, parseBody, Goal 센티넬, AC 파싱, kind milestone, milestone 필드, 소속 가드, outcome 필드, verdict 명령, 사후 판정 |
| [[instruct-propagation]] | 패키지가 소비 레포의 에이전트에게 **지시(계약 지식)**를 전달하는 채널 설계. | 지시 전파, 전파 채널, managed section, 관리 섹션, agentsMdSection, seed-time freeze, 시드 동결, 기계 로컬 수리는 채널이 아니고 기록이다, 기계 로컬 패치, 설치 상태 전파, 수리가 다른 기기로 전달 안 됨, machine-local patch |
| [[layout-migration]] | 문서 루트를 `doc/`에서 `docs/`로 전환(0.6.0)하고, 기존 레포는 **첫 llm-wiki 명령에서 자동으로 | docs 전환, doc→docs, layout transition, 레이아웃 전환, 자동 마이그레이션, migrateDocDir, migrate-doc-dir |
| [[publish-channel-separation]] | 스킬 프롬프트 변경은 git 채널(push + 소비 레포 skills sync)로, CLI 코드 변경은 npm publish로 — | publish 분리, 스킬 채널 분리, 언제 퍼블리시, 배포 타이밍, publish timing, skills sync vs publish, 6.2 원칙 |
| [[qmd-optional-dependency]] | @tobilu/qmd는 선택 의존성 — 없으면 grep으로 강하하고, 있으면 시맨틱이 더해진다. | semantic search optional, findQmd, QMD 설치 위치 |
| [[qmd-reranker-fake-oom]] | win32 CUDA에서 qmd `query`의 리랭크가 여유 VRAM과 무관하게 `CUDA error: out of memory`로 프로세스째 죽는 node-llama-cpp 3.22.3 결함 — 수리 빌드 3.22.4를 llm-wiki 자동 갱신이 기계마다 적용한다. | 리랭커 가짜 OOM, CUDA error out of memory, ggml-cuda.cu:106, ggml-cuda.cu:111, rankAll 크래시, fake OOM, 공존 크래시, win32 CUDA 리랭커, CUDA pool reserved 16 GiB, 리랭크 캐시 가짜 무크래시, qmd node-llama-cpp 버전 고정, 리랭커 수리 빌드 패치, node-llama-cpp 3.22.4 자동 패치, qmd-nlc-patch, 기계 로컬 패치 되돌려짐, 수리가 다른 기기로 전달 안 됨, 패치 설치 중 qmd 죽음, 첫 검색 시맨틱 결과 없음, Cannot find module @node-llama-cpp, 패치 대기 중 Vulkan, flushQmdRerankerPatch, deferQmdPatch |
| [[quota-watchdog]] | 5시간 rolling 쿼터 소진·세션 사망으로 밤샘 무인 루프가 끊겼을 때 그 밤의 나머지를 자동으로 | 쿼터 워치독, quota watchdog, usage limit reached, 5 hour rolling window, 쿼터 소진, 밤샘 작업 자동 인계, 발사 프로브, 워치독, 밤샘 워치독, 밤은 보드가 정한다, 워치독 무장 폐지, llm-wiki watchdog, watchdog --pick, watchdog register, watchdog hold, TASK.md hold, 죽은 밤, 할 일 없음 워치독 |

---

## Patterns

| 패턴 | 설명 | 별칭 |
|------|------|------|
| [[always-merge-exact-matching]] | 하이브리드 검색에서 시맨틱과 정확 매칭은 대체재가 아니라 보완재 — 항상 둘 다 돌린다. | QMD grep merge, semantic fallback bug, 하이브리드 검색 병합 |
| [[detached-work-waits-for-owner]] | 명령이 띄우는 떨어진 작업(설치·정리)은 그 명령이 같은 자원을 다 쓴 뒤에 시작한다 — '지금' 띄우면 같은 명령의 자식이 교체 한복판을 치고, 그 죽음은 원래 시그니처와 달라 안전망도 못 본다. | 떨어진 작업 시작 시점, 자기 설치와 경주, 백그라운드 설치 경주, 패치 설치 중 자식 죽음, detached spawn race, defer flush, 결정은 지금 실행은 뒤 |
| [[flush-before-exit]] | 종료가 출력을 앞지르지 않게 한다 — Windows 파이프 stdout은 비동기라 쓰기 완료 콜백에서 exit해야 그 한 줄이 유실되지 않는다. | stdout 유실, 파이프 출력 잘림, process.exit truncation, Windows pipe async stdout, 쓰기 완료 콜백 종료, flush before process.exit |
| [[header-date-over-mtime]] | 로그 신선함 판정은 파일 mtime이 아니라 로그 헤더의 날짜로 한다. | same-day false positive, mtime 오탐, checkout machine independence |
| [[kill-the-tree-not-the-wrapper]] | Windows에선 래퍼(셸·작업)만 죽여도 node 자식이 살아 포트를 계속 잡는다 — 정지 피드백을 믿지 말고 포트를 확인한다. | 고아 프로세스, 포트 점유, EADDRINUSE 대응, taskkill, 작업 정지 잔존 |
| [[npm-scoped-publishing]] | 스코프 패키지 배포의 네 함정 — 2FA 강제(비-TTY에선 인증 URL 마스킹), private 기본값, 404여도 존재하는 패키지, whoami≠발행권한. | 403 two-factor, cannot publish over, 스코프 패키지 배포, npm 404 private, EOTP, one-time password publish, 토큰 없는 publish 404 |
| [[question-timing-follows-answerability]] | 질문 타이밍은 "누가 대답할 수 있는가"가 결정한다 — 사람 있으면 시작 전, 무인이면 벽에서 park. | 질문 타이밍, handoff 질문, 시작 전 질문, pre-work question |
| [[tests-isolate-machine-state]] | llm-wiki 명령을 spawn하는 테스트는 반드시 `LLM_WIKI_STATE_DIR`을 임시 디렉터리로 밀폐한다 — | LLM_WIKI_STATE_DIR 밀폐, 등록부 오염, 테스트 state 격리, recordProject 오염, 전제 되돌려 검증, 산출물 리허설, preload 끝단 테스트 |
| [[ui-changes-need-browser-verification]] | 임베디드 페이지 JS의 런타임 오류는 노드 테스트가 못 잡는다 — UI를 손대는 커밋의 게이트는 브라우저 실측이다. | 페이지 JS 테스트 공백, 브라우저 실측, 클라이언트 JS 검증, client JS |
| [[write-validation-matches-read-semantics]] | 쓰기 경로의 검증은 읽는 쪽(pick)의 판정과 정확히 같아야 한다 — 더 엄격하면 합법 상태를 입력할 길이 없고, 더 느슨하면 읽는 쪽이 영원히 못 푼다. | 의존성 검증, depends_on 후기 등록, --add-depends, --remove-depends, 순환 거부, cycle rejection, validateDepTargets |

---

## Anti-Patterns

| 안티패턴 | 설명 | 별칭 |
|------|------|------|
| [[cuda-version-coexistence]] | 여러 CUDA 버전을 공존시키면 prebuilt 바이너리가 깨지고 소스빌드 지옥으로 빠진다. | STL1002, cublas64 DLL conflict, win-x64-cuda load failure |
| [[destructuring-live-getters]] | 게터를 포함한 반환 객체를 구조 분해하면 그 순간 평가된 스냅샷 원시값이 복사된다 — 살아있는 값이 죽은 값으로 위장한다. | 게터 구조 분해, getter destructuring, out 스냅샷, 빈 stdout 오인, destructuring getter snapshot |
| [[probing-side-effect-commands]] | 부작용 있는 명령을 확인용으로 실행하는 것 — `--help`는 무해하다는 관례를 전제로 에이전트가 실제 상태를 바꾼다. 기록으로는 막히지 않고 도구로만 막힌다. | 탐색용 호출, pick --help 사고, help가 카드를 집는다, probing for options, 안전한 탐색 경로 부재, 검증 없는 위임 플래그 |
| [[shared-default-collection-names]] | 두 프로젝트가 QMD 기본 컬렉션 이름을 공유하면 에러 없이 검색이 교차 오염된다. | QMD 컬렉션 충돌, 검색 교차 오염, collection name collision |
| [[silent-failure-impersonates-normal-limit]] | catch에서 에러를 버리고 계속 진행하면 죽은 층이 스스로를 "결과 없음"으로 위장한다 — **실패와 정상 한계가 같은 출력을 내는 순간**, 진단은 감각이 아니라 복제 실험이 된다. | 조용한 실패, swallowed error, catch 삼킴, No semantic results 위장, silent failure, 실패가 정상 한계로 위장 |
| [[test-manifest-swallows-new-tests]] | `npm test`가 `node --test test/a.test.js test/b.test.js …`처럼 **파일 목록을 명시**하면, | npm test 명시 목록, 테스트 파일 목록 함정, scripts.test 편입, 신규 테스트 미실행, realpathSync ENOENT, 폴백 경로 존재 검증 |

---

## Answers

| 답변 | 설명 | 별칭 |
|------|------|------|

---

## Statistics

- Total concepts: 10
- Total patterns: 10
- Total anti-patterns: 6
- Total answers: 0
- Last updated: 2026-12-13
