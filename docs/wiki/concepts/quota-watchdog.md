---
status: active
version_context: "llm-wiki v16 계약(2026-11-28, lib/kanban-watchdog.js · work-loop skill-version 16) — 0.16.0에 실린다(2026-12-13 발행 준비)"
tags: [operations, concept]
aliases: [쿼터 워치독, quota watchdog, usage limit reached, 5 hour rolling window, 쿼터 소진, 밤샘 작업 자동 인계, 발사 프로브, 워치독, 밤샘 워치독, 밤은 보드가 정한다, 워치독 무장 폐지, llm-wiki watchdog, watchdog --pick, watchdog register, watchdog hold, TASK.md hold, 죽은 밤, 할 일 없음 워치독]
created: 2026-09-24
confidence: 5
---
# quota-watchdog

5시간 rolling 쿼터 소진·세션 사망으로 밤샘 무인 루프가 끊겼을 때 그 밤의 나머지를 자동으로
이어가는 장치. **밤은 보드가 정한다(2026-11-28 v16)** — 무장 스위치는 없다. 살아 있는 세션이 없고
집을 카드가 있으면 워치독이 루프를 돈다. 판정·집기·제어 파일은 CLI(`llm-wiki watchdog`)가 하고,
발사 프롬프트는 그 첫 줄만 따른다. 전파 단위는 소비 레포 워크스페이스 각각이고 work-loop
스킬의 부트스트랩이 `llm-wiki watchdog register`의 출력으로 등록·갱신한다.

## First Principles

1. **쿼터는 일일이 아니라 5시간 rolling window다.** 실제 로그 메시지(전문):
   ```
   Usage limit reached for 5 hour. Your limit will reset at 2026-09-23 17:56:45
   ```
   리셋 시각이 에러 메시지에 명시된다 → 죽은 뒤 최대 5시간 안에는 반드시 복구된다.
2. **transient 429는 이미 자동 재시도된다**(retryReason "rate_limited", retryAfterMs 관측
   7~13분). 재시도로 못 살리는 것은 윈도우 소진뿐 — 해당 턴은 영구 종료다.
3. **트리거만 호스트다.** 발사(주기 무인 모델 호출)는 ZCode 예약 자동화가 담당하지만 판정은
   코드다. 2026-11-28까지는 판정이 발사 프롬프트의 산문에 있었고 그것이 사고의 원인이었다.
4. **발사 성공 자체가 쿼터 생존 신호다(프로브 원리).** 쿼터 확인 API를 따로 호출하지 않는다 —
   소진 중엔 발사가 모델 호출에서 실패(비용 0)하고 15분마다 재발사, 복구 후 첫 성공 발사가
   판정을 다시 내린다.
5. **"없음"과 "죽음"은 다른 출력이어야 한다.** TASK.md `inactive` 하나가 "할 일 없음"과
   "무장 전에 죽음"을 구분 못 했다. 이제 조건은 하나 — 살아 있는 세션의 부재 — 이고 할 일은
   보드가 말한다.
6. **등록본은 등록 시점 프롬프트의 동결 사본이다.** 스킬·CLI를 갱신해도 등록본은 안 바뀐다 —
   계약 버전이 오르면 각 워크스페이스의 재등록까지가 한 단위다.

## Details

- **판정** — `llm-wiki watchdog`(lib/kanban-watchdog.js `decide`)은 보드 락 안에서 돌고 첫 줄
  하나가 계약이다.
  - `exit hold|alive|idle|error — <사유>`: 손댈 것이 없다. 소비자(발사 프롬프트·사람)는 그 줄만
    출력하고 끝낸다. 종료 코드는 언제나 0 — 0이 아닌 종료는 모델을 진단으로 몰고 `init` 같은
    부작용 명령으로 이끈다(보드 없는 폴더에서도 `init`을 권하지 않는다).
  - `work — "<제목>" …`: `--pick`이면 이미 `watchdog` 이름으로 집었다(첫 줄 아래는 pick과 같은
    `PICKED:`와 카드 본문). 판정과 집기가 같은 락 안이라 판정 뒤에 카드가 가져가지는 틈이
    없고, 겹친 발사는 앞의 것의 클레임을 보고 물러난다.
  - 순서 — 앞의 신호가 뒤를 덮고 전부 "손대지 마라" 쪽으로 어긋난다(무인 커밋이 조용한
    하룻밤보다 비싸다): hold → 살아 있는 클레임 → 최근 20분 보드 활동 → 최근 20분 llm-wiki
    명령(등록부 lastSeen) → 최근 20분 수정된 추적 파일(git status) → 고아(만료·미클레임 doing)
    재집기 → 다음 카드 → idle.
- **살아 있는 세션의 신호 넷** — 살아 있는 클레임(`claim_timeout_minutes`, 기본 60분) · 최근
  20분 안의 보드 활동(`activity.jsonl` — 보드 명령마다 시각이 남으므로 별도 heartbeat 파일이
  불필요하다) · llm-wiki 명령(능동 명령과 monitor 시작이 기계 등록부를 갱신 — 카드 없이 일하는
  사람·세션도 잡는다) · 추적 파일 수정(커밋 안 한 변경의 mtime — 편집만 하는 사람). 워치독
  자신은 auto-update 트리거 목록에 없어 등록부를 갱신하지 않는다(자기를 살아 있다고 표시하는
  일 방지). `card edit`은 활동 로그를 남기지 않지만 클레임 갱신(`--renew-claim`)이 그 사이를 덮는다.
- **제어 파일** — `<WS>/.zcode/overnight/TASK.md` 하나이고 CLI가 소유한다(lib/overnight.js).
  뜻 있는 줄은 `status: idle|hold`. `llm-wiki watchdog hold "사유"` / `release`. 마커
  (`<!-- llm-wiki-watchdog: 16 -->`) 없는 옛 파일은 첫 호출에서 뜻만 옮기고 본문을 교체한다
  (원본은 `TASK.prev.md`) — 옛 산문이 사고의 대본이었고 v16 밤에도 읽는 이를 반대로 이끈다.
  모르는 status 값·읽을 수 없는 파일은 hold(잘못 도는 밤이 잘못 쉬는 밤보다 비싸다).
  heartbeat.txt·resume 지침·CLAIM 10분 대기·`running` 전환은 폐지.
- **등록** — `llm-wiki watchdog register`가 워크스페이스 경로까지 치환한 제목
  (`쿼터 워치독 v16 (21시~09시, 15분 주기)`)·cron(`*/15 21-23,0-8 * * *`)·프롬프트를 완성형으로
  출력한다 — 모델이 스킬 산문에서 베끼지 않는다(요약·누락·옛 버전 방지). 부트스트랩은 제목에
  `워치독`이 든 등록본을 **전부** 찾아 제목이 다르면 갱신한다(프롬프트 본문은 읽지 않는다 —
  옛 제목에는 `쿼터 워치독`이라는 부분 문자열이 없어 글자 그대로 찾으면 이중 등록이 난다).
  `Unknown command: watchdog`이면 등록·갱신을 멈춘다(CLI 구버전 — 섞는 것보다 낫다).
- **관측** — 매 판정은 `.zcode/overnight/watchdog.log`에 한 줄. `llm-wiki board`에 `hold`와
  마지막 판정이 뜬다(잊힌 hold는 조용한 밤이 되므로 사람이 매 세션 보는 면에 띄운다).
- **재집기의 흔적** — 만료 클레임 카드를 다시 집으면 Notes에 `RECLAIMED:` 줄, 활동 로그 claimed
  이벤트에 사유가 남는다. `PICKED` 둘째 줄은 클레임 만료 시각과 `--renew-claim` 안내를 찍는다
  (긴 카드에서 갱신을 잊으면 재집기된다 — 필요한 순간에만 말하는 안내).
- **보드 밖의 사람 보호** — 작업 트리에 커밋 안 한 추적 파일이 있으면 `work` 줄에 "집은 카드의
  변경만 커밋한다(staging은 파일 단위로)"를 덧붙인다. 시작은 막지 않는다(밤을 잃는다) —
  한 카드=한 커밋의 폭만 지킨다.
- **역사 — 판정이 산문에 있던 계약(2026-09-24~11-28, work-loop v12~v15)**: 세션은 시작 시
  TASK.md를 `running`으로 바꾸고 단계마다 heartbeat.txt에 시각을 적었으며, 워치독 프롬프트는
  status·heartbeat 20분·CLAIM 10분을 직접 판정했다. 옛 1단계의 종료 조건은 이랬다:
  > 어떤 작업도 하지 말고 "워치독: 할 일 없음" 한 줄만 출력하고 즉시 종료한다.
  시작 세션이 `pick` 뒤 `running` 전환 전에 죽자 워치독은 밤새 그 한 줄로 종료했고 보드의 만료
  클레임 doing 카드는 방치됐다(2026-11-28, 소비 레포 — 사용자 접수 "매일밤 쿼터를 낭비하고있다").
  위키가 특징으로 적어둔 "트리거만 ZCode 전용·판정은 프롬프트·코드 0줄" 3겹 구조는 이 실패류를
  전제하지 않았다. 판정·제어 파일이 CLI로 옮겨져 이식성은 오히려 넓어졌다 — 남은 것은 트리거
  교체 경로뿐이다(보드 카드 「쿼터 워치독 트리거 호스트 추상화」). 단 OS crontab은 발사가 무조건
  성공하므로 프로브 원리가 성립하지 않는다.
- **전파 경로의 제약**: 자동화는 워크스페이스 귀속, 등록은 호스트 도구라 CLI가 대신 못 한다 →
  스킬의 부트스트랩이 유일한 채널. 세션이 즉시 알아야 하는 사실(첫 줄 계약·`hold`)은 AGENTS.md
  관리 섹션의 표 행에도 심는다 — [[instruct-propagation]]·[[auto-update-copy-source]].
- **대안 보완**: "언제 끝나도 되는" 작업은 OffPeak 태스크(플랜 쿼터 미소비, 시작 시각은 서버
  결정)가 근본 해결 — 워치독은 "오늘 밤 안에" 끝내야 할 작업용이다.

## Trade-offs (v16)

- **암묵적 무장** — 밤샘을 요청한 적 없는 밤에도 todo가 있으면 루프가 시작된다(사용자 결정:
  남는 밤 쿼터는 낭비). 생존 신호 넷과 `hold`가 대가를 줄인다. 달리고 있는 루프는 `hold`로
  멈추지 않는다 — 그건 세션을 중단한다.
- **인계 지연** — 죽은 세션이 클레임을 방금 갱신한 뒤 죽으면 만료(기본 60분)까지 기다린다
  (옛 계약의 20분+10분보다 느림). 살아 있는 세션과 겹치지 않는 쪽을 택했다.
- **할 일 없는 밤의 발사** — 15분마다 짧은 판정이 계속된다(2026-09-24의 "no-op 발사는 소음"
  판단과 반대 방향). 완전히 멈추려면 자동화를 지운다.
- **등록본 재등록** — 계약 버전이 오르면 각 워크스페이스에서 부트스트랩을 다시 돌려야 한다.

## Related

- [[agent-cli-contract]] — 첫 줄 계약·멈추는 판정도 종료 코드 0
- [[instruct-propagation]] — 등록본은 어느 동기화 채널에도 타지 않는 면; 지시로 지킬 수 없는 단계는 없앤다
- [[auto-update-copy-source]] — 사본 회귀와 무관한 규칙의 배치 원칙이자 동기화 채널 밖의 면
- [[publish-channel-separation]] — v12 전파는 git 채널로
- [[probing-side-effect-commands]] — 무해 탐색 호출 전제와 대비되는 "실패하는 발사" 프로브
- [[card-file-anatomy]] — 클레임(만료 있는 협동 락)과 재집기의 흔적

## Grounding (References)

- [[2026-09-24]] Case 1 — 5h rolling window 실측·훅 불가·헤드리스 불가 (confidence 5)
- [[2026-09-24]] Case 2 — 프로브 원리·상태 규약·CLAIM 2차 방어 설계 (confidence 4) — 프로브 원리는 유지, CLAIM·heartbeat 규약은 v16에서 폐지
- [[2026-09-24]] Case 4 — 전파 단위 교정: 소비 레포 자가등록 부트스트랩 (confidence 5)
- [[2026-09-24]] Case 5 — publish 유보 결정
- [[2026-10-02]] Case 5 — 3겹 구조 분석(트리거만 ZCode 전용·판정은 프롬프트·코드 0줄) — "판정은 프롬프트"만 역사가 됨
- [[2026-11-28]] Case 1 — 무장·해제 카드 폐기(전제 소멸)
- [[2026-11-28]] Case 2 — 사고: TASK.md running 전환 전 사망 → 밤새 "할 일 없음" (`hash:e29f506` → `hash:ac118d8`·`hash:88291ee`, confidence 5)
- [[2026-11-28]] Case 3 — 등록본은 등록 시점 템플릿의 동결 사본, 옛 제목에는 `쿼터 워치독`이 없다
- [[2026-11-28]] Case 4 — 재집기가 WIP 상한에 막히는 맴돌이(`hash:ee4ad40`)
- [[2026-11-28]] Case 5 — v16 설계 결정과 대안 A~D, Trade-offs (confidence 5)
- [[2026-11-28]] Case 6 — 설계 리뷰가 구현 전에 잡은 다섯 구멍
- [[2026-12-13]] Case 1 — 판정 명령을 실은 4커밋이 push되지 않아 15일간 설치본에 없었던 이유와 원격(v0.15.0)과의 병합 · 포장 산출물 설치 스모크 30단계(판정·집기·재집기·hold/release/register) (`hash:951e348`)
- 구현: lib/kanban-watchdog.js · lib/overnight.js · skills/work-loop/SKILL.md v16 · test/kanban-watchdog.test.js(20종)
