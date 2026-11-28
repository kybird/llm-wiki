# AGENTS.md

이 레포는 llm-wiki 자신을 도그푸딩한다. **파일이 정본** — 서버·DB 없음. CLI만이 카드를 쓴다.

## 작업 시작 전 (매 세션, 무조건)
- `llm-wiki search "<키워드>"` — 같은 벽을 다시 치지 않게. 실제 에러 메시지 문자열로 검색한다.
- `llm-wiki board` — 관련 카드가 이미 있는지. 카드 제목이 곧 식별자다(번호 없음).
- 설계 판단이 필요하면 docs/plan.md를 먼저 읽는다 — **[확정]은 뒤집지 않는다.**

## 계획과 실행의 분리
- 계획 = `kanban-plan` 스킬: 카드 1장 = 컨텍스트 1개 = 커밋 1개, 자식은 엄격히 더 작게, 깊이 ≤ 3.
- 2장 이상으로 갈라지는 계획은 **마일스톤 카드로 묶는다**(`--kind milestone`, 멤버는 `--milestone`) — 목적 축은 유도되고 손으로 끝내지 않는다(plan.md 3.8). 소속은 계획 시점에 봉인된다(2026-09-21): 진행 중 마일스톤에 추가는 `--scope-amend "<사유>"`가 있어야 통과하는 범위 변경이다(무소속은 결승선이 없어 봉인 제외). 인터럽트(follow-up·사용자 요청·버그)는 **무소속 마일스톤**(card new 기본 소속, `conclusion: never` — 종결 없음)으로 착지한다(2026-10-15) — 아침 의식이 사후 편입(같은 목적끼리 새 마일스톤으로, 종결 카드는 `--retro "<사유>"`)·범위 변경·무소속 방치(합법) 셋 중 하나로 정리한다. 종결 마일스톤은 불변 — 주제 수정은 새 마일스톤을 만들어 사후 수집.
- **전원 종결(마일스톤 자동 완료)은 작업 완결이지 노선/제품 판정이 아니다**(2026-10-11 TTSTextViewer 사고). 종결 뒤 도착한 판정은 `verdict <제목> --outcome adopted|rejected|superseded --why "…"` 로 종결 카드에 append한다(상태 불변) — `milestone-done`을 채택 성공으로 읽지 말 것.
- 무인 실행 = `work-loop` 스킬: pick → done/handoff/abandon. 정지 규칙에서 report + video 남긴다.
- 준비 안 된 카드는 게이트: 시간은 `--not-before`, 관측 조건은 `handoff` → 충족 근거가 오면 `resume`.

## 밤샘 작업 — 쿼터 워치독 (2026-09-24 이식 · 2026-11-28 "밤은 보드가 정한다")
- **무장 스위치는 없다.** 살아 있는 세션(살아 있는 클레임, 최근 20분 안의 보드 활동·llm-wiki 명령·추적 파일 수정)이 없고 집을 카드가 있으면 워치독이 루프를 돈다 — 죽은 세션의 카드(만료 클레임)를 재집해 이어가고 다음 카드로 간다. 판정은 `llm-wiki watchdog --pick` 첫 줄 하나(`exit …` 멈춤 / `work …` 루프)이고 세션·발사 프롬프트는 그 줄만 따른다. 세션이 직접 쓰는 생존 신호는 긴 카드의 `--renew-claim`뿐이다. 밤에 이 워크스페이스를 멈추려면 `llm-wiki watchdog hold "사유"`(board에 뜬다 · 풀기는 `release`). 밤에 왜 안 돌았는지는 `.zcode/overnight/watchdog.log`.
- **발사 성공 자체가 쿼터 생존 신호** — 쿼터 소진 중엔 발사가 모델 호출에서 실패(비용 0), 복구 후 첫 성공 발사가 판정을 다시 내린다. 할 일 없는 밤에도 15분 발사는 계속된다(비용은 짧은 판정 하나) — 완전히 멈추려면 자동화를 지운다.
- 자동화는 워크스페이스 귀속이라 **소비 레포는 각자 등록**한다 — work-loop 스킬의 부트스트랩이 `llm-wiki watchdog register`가 출력한 완성형(제목·cron·프롬프트)으로 등록·갱신하고 제어 파일(`.zcode/overnight/TASK.md`, CLI 소유)을 만든다. **등록본은 등록 시점 프롬프트의 복사본**이라 계약이 바뀌면 재등록까지가 한 단위다.
- 전제: ZCode 앱이 켜져 있고 밤샘 작업도 이 워크스페이스에서 돌아야 한다. "언제 끝나도 되는" 작업은 OffPeak 태스크(플랜 쿼터 미소모)가 근본 해결 — 워치독은 "오늘 밤 안에" 끝내야 하는 작업용.

## 워크트리 — 보드는 프로젝트 자원
- **보드는 프로젝트 자원이지 브랜치 자원이 아니다.** 워크트리가 몇 개든 카드와 클레임과 활동 로그(`docs/kanban/`)는 주 워크트리 한 곳에 있다 — `findDocRoot`가 링크 워크트리 안에서도 주 워크트리의 `docs/`로 향한다(2026-09-12 sugarScan 실측 결함 수습).
- 부작용(의도한 동작, 버그 아님): 부 워크트리에서 실행한 pick/done이 **주 워크트리의 파일**을 수정한다. 그 변경은 주 워크트리에 미커밋 상태로 남고 거기서 커밋된다.
- 종전 동작(워크트리 각자의 doc/(종전)/docs/)으로 돌리려면 `LLM_WIKI_WORKTREE_LOCAL=1` — 자세한 것은 TROUBLESHOOTING.md.

## 배포 (npm) — 항상 참조
- 패키지: **`@kybird/llm-wiki`** (스코프 — `llm-wiki`는 선점됨).
- 배포: `npm version minor && git push origin main --tags && npm publish --access public`
  → 브라우저 웹 인증. **프리플라이트 `npm whoami`** — 토큰은 머신 단위다(0.7.0을
  낸 머신과 이 머신은 다르다). whoami 401이면 토큰이 죽은 것 — 이 상태로 publish를
  치면 **E404 "could not be found or you do not have permission"으로 위장한다**
  (2026-11-08 실측 — 이름 문제로 오진하지 말 것). `npm login`으로 갱신 후 재발행.
  push를 publish 앞에 두는 이유: 발행 실패 시 git이 앞서가도 커밋·태그로 수습 가능,
  반대(npm-only)는 0.7.0 사고의 재현이다.
  스코프는 기본이 **비공개**라 플래그를 빼면 성공 출력이 나도 외부엔 404다.
  **분업(2026-10-11 실측):** 에이전트 셸(비대화형)은 발행 승인의 브라우저 대기를
  못 한다(ENEEDAUTH·EOTP로 즉시 사망) — 에이전트는 `npm version minor`까지,
  `npm publish --access public`은 사용자 터미널에서 친다(승인 클릭 한 번).
  레지스트리 반영은 수 분 지연 — `npm view`가 구버전을 내면 기다렸다 재확인.
- 사용자 레포 반영: npm update만 하면 된다 — 다음 명령이 버전 스탬프(~/.llm-wiki/auto-update,
  lib/auto-update.js)를 보고 사본을 자동 동기화한다. 옵트아웃 config `autoUpdate: false`.
- 스킬 프롬프트 반복 수정은 git 채널(skills add/sync) — publish와 분리가 원칙(6.2).

## 문서 지도
- 설계: `docs/plan.md` · 실행 계획: `docs/improvement-plan.md` · 비교 분석: `docs/refs-comparison.md`
- 지식 흐름: `docs/raw/`(일일 로그, wiki-log) → `docs/wiki/`(컴파일, wiki-compile) → search
- 보드: `docs/kanban/` 카드가 정본 · `llm-wiki monitor`(읽기 전용 실시간 뷰)·`board-timelapse.mp4`는 유도물
- qmd/CUDA 빌드 이슈: `TROUBLESHOOTING.md`
