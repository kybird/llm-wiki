# llm-wiki

[English](README.md) | **한국어**

AI 코딩 에이전트를 위한 **LLM 친화 지식 그래프 + 칸반 보드**. 에러·결정·발견을 일일 원시 로그로 남기고, 이를 컴파일해 에이전트가 코드를 쓰기 전에 참고하는 검색 가능한 위키(컨셉·패턴·안티패턴)로 만든다. 파일 기반 칸반(`docs/kanban/`)은 같은 레포를 무인 작업 큐로 바꾼다.

[Karpathy의 Agentic Memory](https://github.com/karpathy/llm.c) 아이디어에서 영감 — *다음* 에이전트 세션이 *직전* 에이전트의 실수를 반복하지 않게 하는 설계.

## 왜 필요한가

AI 코딩 에이전트(Claude Code, Cursor, ZCode, Gemini CLI, …)는 세션 사이의 모든 것을 잊는다. 에이전트가 실제로 읽는 프로젝트 위키 — git 해시, 실제 에러 문자열, 실제 실패 사례에 그라운딩된 — 는 일회성 디버깅 고통을 오래 쓰는 재사용 지식으로 바꾼다. 칸반은 수렴 루프를 더한다: 카드는 뽑히고(pick), 해결되거나(done), 사람 판정을 위해 주차되거나(handoff), 이유와 함께 폐기되고(abandon) — 그 이유는 안티패턴 재료로 위키에 되돌아간다.

스킬들(`wiki-search`, `wiki-log`, `wiki-compile`, `wiki-lint`, `kanban-plan`, `work-loop`)은 **LLM 프롬프트**다: 지능은 서버가 아니라 에이전트의 컨텍스트에 산다. CLI는 배관일 뿐이다. 계획 세션은 계획을 카드로 만들고(`kanban-plan`), 무인 루프 세션이 그것을 해결한다(`work-loop`).

## 설치

```bash
npm install -g @kybird/llm-wiki   # `llm-wiki` 명령 설치
# 또는 설치 없이 실행:
npx @kybird/llm-wiki init
```

**글로벌로, 기계당 하나** 설치한다. CLI는 기계 단위 배관이고 지식은 각 레포의 `docs/`에 살므로, 레포별 설치는 첫 설치와 따로 드리프트할 CLI 하나를 더할 뿐이다. 최신 유지는 스스로 한다: npm에 새 버전이 있으면 다음 `llm-wiki` 명령이 글로벌 설치본을 갱신하고 레포 안의 사본이 따라온다([업데이트](#업데이트) 참조). 이는 실제 글로벌 설치에만 해당한다 — 소스 체크아웃·`npm link`·레포별 설치는 절대 바꾸지 않으므로 그곳에서는 낡은 CLI가 여전히 문제를 낼 수 있다: 실패하지 않고 자기 이전 계약을 조용히 건너뛴다.

## 퀵스타트(아무 레포에서나)

```bash
cd my-project
llm-wiki init          # docs/ 스캐폴딩(wiki + kanban), 스킬 + 훅 + 스크립트 복사

# git 훅 활성화(클론마다 1회):
git config core.hooksPath githooks

# (선택) QMD는 grep 위에 시맨틱 검색을 얹는다 — 없어도 grep만으로 동작:
npm install @tobilu/qmd
```

그다음 AI 에이전트에게 지시한다(지시 파일 — `CLAUDE.md` / `AGENTS.md` 등 — 을 통해):
- **모든 작업 전**: `llm-wiki search "<작업 키워드>"`을 실행해 매칭된 `status: active` 문서를 읽을 것.
- **버그 수정 직후 / 설계 결정 직후**: `wiki-log` 스킬로 `docs/raw/YYYY-MM-DD.md`에 Case를 기록.
- **주기적으로**: `wiki-compile`로 원시 Case를 `docs/wiki/` 문서로 승격.

끝이다. 나머지는 에이전트가 한다.

## 명령

| 명령 | 하는 일 |
|---|---|
| `llm-wiki init [--check]` | `docs/` 스캐폴딩(wiki + kanban), 스킬 + 훅 + 스크립트 복사. 마커 인식 — 재실행하면 사본을 갱신하고 당신의 수정은 보존. `--check`는 쓰지 않고 보고만 |
| `llm-wiki search "<query>"` | grep 정확 매칭 + QMD 시맨틱 검색, **항상 병합**; 매칭 키워드 수 랭킹 + 라인 스니펫. 시맨틱은 `qmd query`(2.8.3+ 하이브리드 + **질의 자동 확장** + 재순위 — 교차언어·설명투 질의 흡수)를 쓰고 구버전은 기능 탐지로 BM25 `search` 폴백 |
| `llm-wiki compile list` | 아직 컴파일 안 된 원시 로그 목록 — 헤더 날짜 **또는** 콘텐츠 해시(`compile-state.json`)라 같은 날 추가분도 잡는다 |
| `llm-wiki compile index` | `docs/wiki/index.md` 재생성(별칭·답변 포함), `compile-state.json` 재생성, QMD 인덱스 동기화. **"컴파일 완료" 선언**이다 — wiki-compile 스킬의 페이즈 뒤에 실행할 것, 페이즈를 대신하는 게 아니다 |
| `llm-wiki lint` | 깨진 링크, **증거 역매칭**(해시 참조와 `### Error` 인용이 `docs/raw/`에 문자 그대로 존재해야), 미컴파일 컨셉, 메타데이터, 낡음 |
| `llm-wiki board` / `board report` | 파생 칸반 뷰(텍스트만, 플래그 없음) / 대시보드(done:abandoned 비율, 추세, QA 리버트, 대기열, **review 노화** — 가장 오래된 대기 일수·7일 초과 건수 — 및 마일스톤 경과일(생성일 기준)) |
| `llm-wiki board video` | `activity.jsonl`을 보드 타임랩스 MP4로 재생(`video/` Remotion 프로젝트 필요; CPU 렌더, GPU 불필요) |
| `llm-wiki monitor [--port <n>]` | 라이브 읽기 전용 보드 뷰 — `http://127.0.0.1:<n>`(기본 4747). 누가 뭘 클레임했고 얼마나 됐는지(`zcode · 14분`), 클레임 만료, REVIEW 질문, 게이트/의존성 대기, 종결 적체(최신 done/superseded/abandoned + 타임스탬프), 활동 스트림. **마일스톤 패널**(목적 축, plan.md 3.8)은 진행 중 마일스톤을 멤버 카드까지 펼치고 완료된 것은 진행률과 함께 접는다 — 마일스톤을 클릭하면 Goal(계획의 대의)과 전체 멤버 목록을 읽는다. 칼럼·종결 적체·활동 행의 아무 카드나 클릭하면 카드 파일 전문을 볼 수 있다. 2초마다 폴링(바뀔 때만 재렌더); 페이지는 에이전트 작성 텍스트를 `textContent`로만 렌더한다. **같은 보드의** 모니터가 이미 듣는 중에 시작하면 **멱등** — exit 0, 같은 URL. **다른 프로젝트의** 모니터가 포트를 잡고 있으면: 기본 실행은 다음 빈 포트로 넘어간다(4747→4748→…, 보드마다 자기 URL; 헤더에 프로젝트 이름 표시). 명시적 `--port`는 소유자 이름과 함께 실패. **`--all`**은 **플릿 뷰** 시작 — 이 머신의 모든 llm-wiki 프로젝트를 타일로(WIP, 리뷰 대기열, 마일스톤 진행, 마지막 활동), 각 프로젝트의 전체 보드는 클릭 한 번; 프로젝트는 명령 실행 시 머신 로컬 등록부(`~/.llm-wiki/projects.json`)에 자기 자신을 등록한다. **CLI는 여전히 유일한 작성자** — GET이 아닌 메서드는 전부 405; 서버는 상태를 갖지 않는다 |
| `llm-wiki card new/show/edit` | 카드 생성·편집 — CLI가 유일한 작성자(센티넬 보호 섹션). `--kind milestone`은 마일스톤 카드 생성(계획의 대의는 그 Goal에 산다; 픽 불가, 멤버 전체 종결 시 자동 완료); `--milestone "<제목>"`은 카드를 마일스톤에 붙인다 — 소속은 프론트매터, 마일스톤 진행률은 저장하지 않고 파생한다(plan.md 3.8). **범위 봉인(2026-09-21):** 마일스톤 멤버는 계획 시점(kanban-plan 분해)의 카드가 전부다 — 멤버가 있는 마일스톤에 `card edit --milestone` 으로 카드를 붙이는 건 범위 변경이라 `--scope-amend "<사유>"` 없이는 거부되고 사유는 카드 Notes에 '범위 변경'으로 남는다; 인터럽트 카드(follow-up·사용자 요청·버그)는 대신 무소속 백로그로 |
| `llm-wiki pick --claim <name> [--card <title>]` | 다음 자격 카드를 원자적으로 클레임(락, WIP 제한, 의존성, 클레임 만료). `--card`는 제목으로 특정 카드 클레임 — 모든 게이트는 여전히 적용: 막힌 픽은 이유를 출력하고 파일은 하나도 안 건드리며, 모르는 제목은 실패(exit 1) |
| `llm-wiki unpick <제목> --why "…"` | doing 카드를 todo로 반납 — `pick`의 역수: 클레임을 해제하고 WIP 칸을 즉시 비우며, 사유(필수)는 Notes에 `UNPICKED`로 기록된다. 집기 취소·아직 못 할 카드에 쓴다 — `handoff` 오용 금지(사람 판정용 파킹이라 review 큐를 오염시킨다) |
| `llm-wiki handoff <title> --question "…"` | 카드를 사람 판정 대기로 주차하고 클레임 해제 |
| `llm-wiki done <title> --result "…"` | 카드 완료 — Result 필수. 마지막 멤버를 완료하면 소속 마일스톤 자동 완료 |
| `llm-wiki supersede <title> --by a,b` | 카드를 자식들로 대체; 부모는 `superseded/`로 녹는다 |
| `llm-wiki abandon <title> --reason "…"` | 폐기 — 사유 필수, 안티패턴 재료로 `docs/raw/`에 자동 기록 |
| `llm-wiki reopen <title> --why "…"` | QA: 가짜 done 카드를 doing으로 되돌린다 |
| `llm-wiki verdict <제목> --outcome adopted\|rejected\|superseded --why "…"` | 종결(done/superseded/abandoned) 카드에 노선/제품 판정을 **사후 부착** — 상태·폴더 불변, append-only(프론트매터 `outcome`/`outcome_at` + Result 라인 + 활동 로그 `verdict`/`milestone-verdict`). 재판정은 최신이 frontmatter를 이기고 이력은 Result 라인으로 누적. **마일스톤 전원 종결 자동완료는 "작업 완결"이지 채택 성공이 아니다** — 판정은 늦게 도착하고 이 명령이 그 자리다. 활성 카드는 거부(살아 있는 카드의 판정은 `done --result`에 담는다). `board report`는 판정 붙은 마일스톤을 done 카운트에서 분리해 adopted/rejected/superseded로 집계한다 |
| `llm-wiki wait [--for handoff\|done\|any\|stall] [--since <ISO>] [--timeout <s>] [--stall-min <m>] [--json]` | 보드 이벤트까지 블록 후 종료 — **exit 코드가 계약: 0 = 이벤트(stdout 한 줄), 2 = 타임아웃(출력 없음), 1 = 에러**; 호출자는 2에서 재무장(re-arm)하고 0에서 행동한다. `--for`는 이벤트를 고른다(기본 `handoff`; `stall`은 `--stall-min`분 침묵 후 발화, 기본 20). `--since`(기본: 지금)은 대기 시작 *전*에 검사해서 호출자가 바쁜 동안 쌓인 이벤트도 즉시 돌려준다. 읽기 전용; 타임스탬프 기반(`activity.jsonl` 전면 재작성 생존), 깨진 줄 스킵, 파일 생김 대기, `fs.watch` + 5초 폴 폴백(접합부 안전) |
| `llm-wiki watchdog [--pick] [--dir "<폴더>"]` | 밤샘 무인 루프의 쿼터 워치독 — **stdout 첫 줄이 계약**: `exit <hold\|alive\|idle\|error> — …`(손댈 것 없음 — 그 줄만 출력하고 멈춘다) 또는 `work — "<제목>" …`(`--pick`이면 카드를 **이미** `watchdog` 이름으로 집었다 — 그 카드로 `work-loop` 스킬을 돈다). **무장 스위치는 없다**: 살아 있는 세션(살아 있는 클레임, 최근 20분 안의 보드 활동·llm-wiki 명령·추적 파일 수정)이 없고 `hold`도 아니면 보드가 밤을 정한다 — 죽은 세션의 카드(만료 클레임)를 먼저 재집하고 다음 카드로 간다. 하위 명령: `hold ["사유"]` / `release`(CLI가 소유하는 `.zcode/overnight/TASK.md`), `register`(등록할 제목·cron·프롬프트를 완성형으로 출력 — 그대로 붙여넣는다. 등록본은 동결 사본이라 계약 버전이 오르면 재등록). 판정과 집기는 같은 보드 락, 판정은 언제나 exit 0 |

`search`, `lint`, `compile list|index`, `board report`, `pick`, `watchdog`은 `--json` 지원(스크립트·스킬용 `{schemaVersion: 1, kind: …}` 봉투). `wait --json`은 설계상 다르다: 호출자가 그 줄을 직접 파싱하기에, 매칭된 이벤트 자체를 한 JSON 줄로 출력한다(또는 `{action: "stall", …}` 줄).

모든 서브커맨드는 인자 어디에서든 `--help`/`-h`를 받는다: 그 명령의 사용법을 출력하고 보드를 건드리지 않은 채 exit 0 — 명령 탐색이 카드를 바꿔선 안 된다. 모든 보드·카드 명령은 알 수 없는 플래그도 거부한다(에러: `모르는 플래그`) — 플래그 오타가 조용히 no-op 하는 대신 요란하게 실패한다.

```bash
# 밤샘 재무장 루프: 자정 이후 주차된 다음 handoff에서 깨어난다; 1시간 뒤 조용히 exit 2
llm-wiki wait --for handoff --since 2026-09-12T00:00:00Z --timeout 3600 --json

# 밤샘 워치독: 첫 줄이 정한다 — `exit …`이면 손대지 않음, `work …`이면 카드를 이미 집었다
llm-wiki watchdog --pick
```

**밤샘 워치독.** 무인 루프는 밤에 죽는다(모델 쿼터, 카드 중간에 멈춘 세션). 21시~09시에 15분마다 `llm-wiki watchdog --pick`을 치는 호스트 자동화를 등록하면 된다 — `llm-wiki watchdog register`가 붙여넣을 제목·cron·프롬프트를 완성형으로 출력한다. 무장할 것은 없다: 살아 있는 세션(살아 있는 클레임, 최근 20분 안의 보드 활동·llm-wiki 명령·추적 파일 수정)이 없으면 보드가 밤을 정한다 — 만료 클레임 카드를 먼저 재집하고 다음 카드로, 루프의 정지 규칙까지 간다. `llm-wiki watchdog hold "사유"`로 워크스페이스를 조용히 만들고, 매 판정은 `.zcode/overnight/watchdog.log`에 쌓이며 `llm-wiki board`에 `hold`와 마지막 판정이 뜬다.

## `init`이 만드는 것

```
your-repo/
├── docs/
│   ├── raw/               # 일일 로그(YYYY-MM-DD.md) — wiki-log가 여기에 쓴다
│   ├── wiki/              # 컴파일된 지식
│   │   ├── index.md       # `compile index`가 자동 재생성
│   │   └── concepts/ patterns/ antipatterns/ answers/
│   └── kanban/            # 카드 1장 = 파일 1개 칸반
│       ├── board.yml      # 상태, WIP 제한, 클레임 타임아웃
│       ├── cards/         # 활성: todo / doing / review (프론트매터 status)
│       ├── done/ superseded/ abandoned/   # 종결 = 폴더
│       └── activity.jsonl # append-only 감사 로그(1만 줄 상한)
├── AGENTS.md             # 없을 때 한 번 시딩 — 매 세션의 "어떤 스킬을 언제"
├── .agents/skills/        # 정본 스킬(ZCode, Cursor, …)
├── .claude/skills/        # Claude Code용 미러
├── scripts/               # docs/스킬 동기화 스크립트(마커 보호 복사본)
└── githooks/pre-commit    # CLAUDE.md 드리프트 가드 + 스킬 미러 + 미컴파일 로그 넛지
```

## 업데이트

보통 손으로 갱신할 일이 없다 — CLI가 스스로 갱신한다(아래 **자기 갱신**). 버전이 바뀐 뒤 처음 실행하는 `llm-wiki` 명령이 레포에 복사된 스킬·훅·스크립트를 재동기화한다; 그것들은 **마커 보호 복사본**이다(요약 한 줄 출력; `llm-wiki init --check`는 전체 보고, `llm-wiki init`는 예전처럼 수동 적용):

```bash
npm update -g @kybird/llm-wiki    # 수동: 하루 1회 확인을 기다리지 않고 지금 새 버전을 적용 — 이후 사본은 자동 갱신
```

버전 스탬프는 레포 안이 아니라 레포별 `~/.llm-wiki/auto-update/`에 산다(`LLM_WIKI_STATE_DIR`으로 오버라이드). 옵트아웃은 `llm-wiki.config.json`에 `"autoUpdate": false`, 또는 한 번만 끄려면 `LLM_WIKI_NO_AUTO_UPDATE=1`.

**qmd 동반 갱신.** 머신에 `@tobilu/qmd`(선택 시맨틱 검색 백엔드)가 설치되어 있으면 같은 자동 반영 패스가 최신으로 끌어올린다(`npm i -g @tobilu/qmd@latest`). 기계 단위 스탬프로 명령을 처음 친 레포 하나만 npm 비용을 낸다. 미설치면 설치하지 않는다(선택 의존성 유지). 갱신 실패는 경고 한 줄 후 다음 기회에 재시도하며, `LLM_WIKI_STATE_DIR` 격리는 이 전역 부작용도 격리한다.

**리랭커 수리 빌드(Windows + NVIDIA).** qmd 2.9.0은 `node-llama-cpp`를 3.22.3에 정확 고정하는데, 그 프리빌트의 win32 CUDA 바이너리는 여유 VRAM과 무관하게 리랭커를 `CUDA error: out of memory`로 죽인다 — 수리는 3.22.4다. qmd가 싣기 전까지 llm-wiki가 직접 적용한다 — 기계마다 qmd에 손대는 경로가 이 패스 하나라 수리가 여기서 전달된다. llm-wiki가 실제로 실행하는 qmd 사본에 **qmd 디렉터리 안에서** `npm i node-llama-cpp@3.22.4 --no-save`를 돈다: llm-wiki 버전이 바뀐 뒤 패스에서 한 번, 그리고 `search`가 CUDA 크래시를 볼 때마다 다시(패치는 저장되지 않으므로 레포 `npm install`·qmd 재설치로 되돌려진다). 설치는 떨어진 프로세스로 바이너리를 많이 내려받으며, 시작 한 줄을 찍고 끝난 뒤 첫 명령이 결과를 보고한다. qmd를 직접 돌리는 명령(`search`·`compile index`)은 자기 qmd 작업이 끝난 뒤에야 패치를 시작한다 — 돌아가는 qmd 밑에서 npm이 패키지를 갈아끼우면 CUDA 크래시가 아니라 모듈 없음·빌드 실패로 죽는데(갱신 뒤 첫 명령이 `search`인 기기에서 실측), 그 죽음은 재시도가 알아보는 시그니처가 아니다. 그 첫 패치가 대기 중인 동안 `search`는 처음부터 Vulkan으로 돌아 크래시 추적 없이 결과를 내고, 그 뒤에는 CUDA 크래시를 만나면 맞은 수집을 Vulkan으로 재시도한다. 이전 시도에서 1시간 안에 크래시를 다시 보면(설치 진행 중이거나 방금 실패) 조용히 넘기지 않고 한 줄로 그 사실을 말한다. 알려진 결함 빌드만 바꾸고, 다른 버전과 llm-wiki가 실행하지 않는 qmd 사본은 건드리지 않는다. qmd가 node-llama-cpp ≥ 3.22.4를 실은 릴리스를 내면 동반 갱신이 그것을 끌어오고 패치는 저절로 사라진다. 옵트아웃은 위와 같다. 손으로 적용하려면: `cd "$(npm root -g)/@tobilu/qmd" && npm i node-llama-cpp@3.22.4 --no-save`.

**자기 갱신.** 기계당 하루 1회, `llm-wiki` 명령이 자기 버전을 npm 레지스트리와 비교한다. 레지스트리가 앞서면 떨어진 백그라운드 프로세스로 `npm i -g @kybird/llm-wiki@<버전>`을 시작하고 한 줄을 출력한 뒤(`· llm-wiki v0.13.0 → v0.14.0 자동 갱신 시작 …`) 바로 돌아온다. 다음 명령이 결과를 보고한다(`자동 갱신 완료`, 또는 수동 명령을 담은 `자동 갱신 실패 …`). 그 다음 명령부터 새 버전으로 돌고, 위 패스가 레포 사본을 재동기화한다. **실제 글로벌 설치**(`npm root -g` 아래의 디렉터리)만 바꾼다: `npm link`·소스 체크아웃(`node bin/llm-wiki.js`)·npx 캐시·레포별 설치는 건드리지 않고 말하지도 않는다. 확인이 실패하거나 오프라인이면 조용히 넘어가고 다음 날 다시 본다. 옵트아웃은 위와 같다(`"autoUpdate": false`, `LLM_WIKI_NO_AUTO_UPDATE=1`; 테스트의 `LLM_WIKI_STATE_DIR` 격리 중에는 꺼진다). npm이 패키지를 바꾸는 몇 초 사이에 시작된 명령은 한 번 실패할 수 있다 — 다시 실행하면 된다. 레지스트리 비교로 못 보는 것: 레지스트리보다 *앞선* 체크아웃(미출시 커밋이 있는 이 레포) — 전역 CLI와 레지스트리 버전이 같아 조용하다. 이 레포에서는 `npm link` 또는 `node bin/llm-wiki.js`([개발(이 레포)](#개발이-레포)).

계약: 복사본은 수정되지 않은 동안만 버전 마커를 유지한다(스킬의 `skill-version:`, 훅·스크립트의 `llm-wiki-template-version:`). **사본을 커스터마이즈하려면 마커 줄을 지워라** — 그러면 업데이트가 그것을 당신 것으로 취급해 다시는 덮어쓰지 않는다. 자기 정본 훅을 유지하는 레포는 복사를 통째로 건너뛸 수 있다: `llm-wiki.config.json`에 `"hooksPath": "templates/githooks"` 설정. 시딩된 `AGENTS.md`는 영원히 당신 것이다 — init 때 1회 작성, 이후 갱신 없음.

## 설정(선택)

레포 루트에 `llm-wiki.config.json`을 만든다:

```json
{
  "projectName": "my-project",
  "collections": {
    "wiki": "my-project-wiki",
    "raw": "my-project-wiki-raw"
  },
  "hooksPath": "templates/githooks"
}
```

- `projectName` — `index.md` 헤더에 표시(없으면 생략).
- `collections` — QMD 컬렉션 이름(기본값은 레포 폴더 이름에서 파생; 유일한 이름이 중요 — 충돌하면 프로젝트 간 검색이 조용히 상호 오염된다).
- `hooksPath` — 설정하면 `init`이 `githooks/` 복사본을 만들지 않는다; 레포가 그 경로를 직접 쓴다(자체 훅 소스를 벤더하는 레포용).

`LLM_WIKI_ROOT=/path/to/doc-parent`로 레포 밖의 `docs/`을 가리킬 수도 있다.

**git 워크트리:** 보드는 브랜치 자원이 아니라 프로젝트 자원이다 — 링크 워크트리가 몇 개든 카드·클레임·활동 로그(`docs/kanban/`)는 한 곳, 주 워크트리의 `docs/`에 산다. `findDocRoot`가 링크 워크트리를 주 워크트리의 `docs/`로 해석한다(`git rev-parse --git-common-dir` 경유). 의도된 부작용: 부 워크트리에서 실행한 `pick`/`done`이 **주 워크트리의 파일**을 수정한다 — 그 변경은 주 워크트리에 미커밋으로 남고 거기서 커밋된다. 종전 동작(cwd 기준, 워크트리별)으로 돌리려면 `LLM_WIKI_WORKTREE_LOCAL=1`.

## 지식의 흐름

```
에이전트가 버그를 고친다
      │
      ▼  wiki-log 스킬
docs/raw/2026-07-24.md   (Case: 그라운딩 + 에러 + 수정 + 분석)
      │
      ▼  wiki-compile 스킬 (LLM이 추출·종합)
docs/wiki/patterns/foo.md   docs/wiki/antipatterns/bar.md
      │
      ▼  llm-wiki compile index
docs/wiki/index.md   + QMD 임베딩
      │
      ▼  다음 에이전트 세션
llm-wiki search "foo"   →  패턴을 읽고 같은 실수의 반복을 피한다
```

원시 로그가 정본이고 컴파일된 위키 문서는 파생물이다. `status:` 필드(`active` / `deprecated` / `superseded`)로 지식이 역사를 잃지 않고 진화한다.

## 에이전트 문서 & 스킬 동기화(보너스)

`init`은 에이전트 지시 파일을 동기로 유지하는 `pre-commit` 훅도 설치한다:

- `CLAUDE.md`(정본) 수정 → 커밋 시 `agents.md`, `GEMINI.md`가 자동 미러.
- `.agents/skills/`(정본) 수정 → `.claude/skills/`가 자동 미러.
- 사본 직접 수정은 명확한 메시지와 함께 거부된다.

이로써 하나의 정본에서 여러 에이전트 CLI를 타깃할 수 있다. 원하지 않으면 `git config core.hooksPath githooks`를 그냥 건너뛰면 된다. 복사된 스킬/훅/스크립트의 패키지 수준 갱신은 마커 계약을 따른다 — [업데이트](#업데이트) 참조.

## QMD / 시맨틱 검색

[`@tobilu/qmd`](https://github.com/tobi/qmd)는 로컬 벡터 임베딩(네트워크 없음)으로 시맨틱 검색을 제공한다. **선택** 의존성이다:

- 설치됨 → `llm-wiki search`가 grep 결과 위에 QMD 시맨틱 결과를 병합.
- 없음 → grep 전용; 정확 매칭은 여전히 완전 동작(매칭 키워드 수 랭킹 + 라인 스니펫).

grep은 항상 실행된다 — 시맨틱 검색은 대체가 아니라 보조다. 첫 사용 시 ~300 MB 임베딩 모델을 `~/.cache/qmd/models/`에 내려받는다. CUDA/빌드 이슈는 [TROUBLESHOOTING.md](TROUBLESHOOTING.md) 참조.

**Windows + NVIDIA**: `search`/`compile`가 여유 VRAM이 남아도 간헐적으로 `CUDA error: out of memory`로 죽으면 node-llama-cpp 3.22.3 바이너리 결함이다 — qmd 2.9.0이 그 버전을 정확 고정 중이다. 수리는 node-llama-cpp 3.22.4에 있고, llm-wiki가 실행하는 qmd 사본에 직접 적용한다([업데이트](#업데이트)의 **리랭커 수리 빌드**). 적용되는 동안에도 `search`는 맞은 수집을 Vulkan으로 재시도해 결과를 낸다. 시작 줄이 끝내 완료 줄로 이어지지 않으면 그 qmd 사본 **디렉터리 안에서** 손으로 적용한다:

```bash
cd "$(npm root -g)/@tobilu/qmd" && npm i node-llama-cpp@3.22.4 --no-save   # 보통 llm-wiki가 실행하는 사본
```

세부 절차·되돌림 조건·버전 확인 명령은 [TROUBLESHOOTING.md](TROUBLESHOOTING.md)의 "node-llama-cpp 고정 함정과 수리 빌드 패치" 섹션.

## 개발(이 레포)

이 레포는 자기 자신을 도그푸딩한다:

```bash
npm link          # 전역 `llm-wiki`가 이 작업 트리를 실행
llm-wiki init     # 스킬 + 스크립트를 이 레포로 동기화(마커 인식)
git config core.hooksPath templates/githooks
```

여기의 `llm-wiki.config.json`은 `"hooksPath": "templates/githooks"`를 선언해서 `init`이 `githooks/` 복사본을 만들지 않는다 — 활성 훅이 곧 정본 템플릿이다. 로드맵 상태는 [docs/improvement-plan.md](docs/improvement-plan.md), 설계 기록은 [docs/plan.md](docs/plan.md).

회귀 테스트(왕복 직렬화, 중복 제목, 카드 아닌 것 픽, 동시 쓰기)는 버려지는 보드에서 돈다 — 이 레포의 `docs/`은 절대 건드리지 않는다: `npm test`.

## 라이선스

MIT
