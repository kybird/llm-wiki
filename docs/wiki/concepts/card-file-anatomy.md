---
title: card-file-anatomy
description: 칸반 카드 파일의 내부 계약 — Goal·AC는 센티넬 특별 취급(card.goal·card.ac), sections Map은 나머지만 담는다. kind·milestone 필드는 소속/종류를, outcome·outcome_at은 종결 카드의 사후 판정을 결정한다.
status: active
version_context: "llm-wiki 0.4.x, lib/kanban.js parseBody"
tags: [kanban, concept]
aliases: [카드 구조, 카드 파일 형식, sections Map, parseBody, Goal 센티넬, AC 파싱, kind milestone, milestone 필드, 소속 가드, outcome 필드, verdict 명령, 사후 판정]
created: 2026-09-16
confidence: 5
---
# card-file-anatomy

> 카드 하나는 마크다운 파일 하나다: frontmatter(status·ordinal·생성일·claimed_by·
> claimed_at·not_before·depends_on) + 본문 섹션. 파서(parseBody)는 **Goal과
> Acceptance Criteria를 센티넬 블록으로 특별 취급**해 `card.goal`(문자열)·`card.ac`
> (구조화 배열)에 넣고, `card.sections` Map에는 센티넬을 제거한 나머지(Plan·Notes·
> Handoff·Result·기타)만 담는다.

## First Principles

왕복 보존(serializeCard가 센티넬을 재생성)과 구조화(AC 체크 상태·번호를 데이터로
다루기)가 필요한 두 섹션만 파서가 특별 취급한다. 파일에 `## Goal` 헤더가 **있어도**
sections Map에는 없다 — "헤더=섹션"이라는 자연스러운 모델이 틀리는 지점이고,
`sections.get('Goal')`이 undefined를 돌려주는 이유다.

## Details

- 센티넬: `<!-- kanban:goal:begin/end -->`, `<!-- kanban:ac:begin/end -->`
- `card.ac` 항목 형태: `{checked, idx, text}` — AC 본문의 줄바꿈 연속행은 앞 항목
  text에 붙는다(왕복 소실 방지, 2026-09-09 리뷰 5-2).
- 본문 전체를 내보내는 코드(모니터 /api/card)는 goal·ac를 **파일 순서(Goal → AC →
  나머지)로 재합성**해야 한다. AC 표시형: `- [x] #N 텍스트`(체크 상태 보존).
- 종결 여부는 폴더가 말한다(cards/·done/·superseded/·abandoned/) — frontmatter
  status와 일치하도록 moveCardTo가 함께 고친다. **읽는 시점에도 폴더가 진실이다**(2026-12-12):
  `listCardsInDir`가 종결 폴더의 `meta.status`를 폴더 값으로 정규화하고 원본은 `rawStatus`에
  보존한다(lint의 cardStatusMismatches가 지목). 구버전 CLI가 파일만 옮긴 불일치 카드(done/인데
  `status: todo`)가 소비자(board 집계·마일스톤 종결·verdict·requireActiveCard)마다 다르게
  읽혀 `abandon`이 done 아카이브를 파손하고 `done`은 거부 루프에 빠졌다 — 상태 소비자가
  frontmatter를 1차로 읽는 한 같은 결함이 명령마다 따로 난다. `reopen`의 제자리 unlink
  가드(카드 통째 삭제 방지)도 같은 수리.
- 제목이 곧 식별자다(plan.md 3.5) — findCard는 정확 제목 비교 후 슬러그 폴백.
  파일명이 아니라 파싱된 제목과 비교하므로 조회 키로 안전하다.
- **소속/종류 필드(0.4.x, plan.md 3.8)**: `kind: milestone`은 마일스톤 카드(pick 불가,
  멤버 전원 종결 시 자동 종결), 멤버의 `milestone: "<마일스톤 제목>"`은 소속. 소속을
  바꾸는 길(설정·재지정·해제)은 **활성 카드에만** 열려 있다 — 종결 카드의 소속과 종결
  마일스톤 자체는 회고 뷰가 읽는 이력이다. 가드는 쌍 경로(set/remove) 모두에 붙어야
  한다(2026-09-19: remove 경로 누락을 회귀 테스트가 포착).
- **판정 필드(2026-10-11)**: `outcome`(adopted|rejected|superseded)·`outcome_at`은
  `verdict` 명령이 **종결 카드에만** 심는다 — 상태·폴더는 불변이고, 재판정은 최신이
  frontmatter를 이기며 이력은 Result 라인(`VERDICT: …`)으로 누적된다. "전원 종결
  자동 반영"은 작업 완결(lifecycle)이지 노선/제품 판정(outcome)이 아니다 — 두 사건이
  같은 필드를 공유하지 않는 것이 이 스키마의 요점(TTSTextViewer 오독 사고의 수습).
  `board report`는 이 필드가 있는 마일스톤을 done 카운트에서 분리 집계한다.
- **클레임은 만료 있는 협동 락**(기본 60분, `claim_timeout_minutes`) — 만료·미클레임 `doing`
  카드는 `pick --claim <이름> --card "<제목>"`으로 재집기할 수 있고, 재집기는 doing 수를 늘리지
  않으므로 WIP 상한에 걸리지 않는다(2026-11-28: 상한 검사가 후보 선택 앞에 있어 고아가 상한을
  채운 밤엔 보드는 "[클레임 만료 — 재집기 가능]"이라 쓰는데 pick은 wip-limit로 막았다).
  재집기는 Notes에 `RECLAIMED:` 줄과 활동 로그 claimed 이벤트의 detail로 흔적을 남기고,
  `PICKED` 둘째 줄에 클레임 만료 시각을 찍는다 — 원 소유자의 세션이 살아 돌아왔을 때 자기
  카드가 넘어간 사실을 보드에서 읽게 하기 위해서다(reopen의 `REVERTED`·unpick의 `UNPICKED`와
  같은 자리맞춤). 워치독의 인계가 이 경로를 쓴다 — [[quota-watchdog]].

## Related

- [[write-validation-matches-read-semantics]] — 왕복 보존 계열
- [[agent-cli-contract]] — 카드를 쓰는 건 CLI뿐이라는 계약의 대상

## Grounding (References)

- Git Context: `hash:fac5062` (/api/card 구현 중 발견)
- Evidence: doc/raw/2026-09-16.md Case 6 — 디버그 실측 `sections keys: [ 'Plan', 'Notes', 'Handoff', 'Result' ]`, `sections.get('Goal')` → undefined
- 확장(2026-09-19): `hash:281d97d` — doc/raw/2026-09-18.md Case 2 — kind·milestone 필드 문서화 + 종결 소속 가드(쌍 경로)
- 확장(2026-10-11): `hash:d9423be` — docs/raw/2026-10-11.md Case 1 — 판정 필드 outcome·outcome_at 문서화(verdict 명령, 종결 카드 사후 판정 경로)
- 확장(2026-11-28): `hash:ee4ad40` — docs/raw/2026-11-28.md Case 4 — 재집기와 WIP 상한 결함, RECLAIMED 흔적, 만료 안내
- 확장(2026-12-12): `hash:afc6df6`(결함 시점) → 72969cf — [[2026-12-12]] Case 1 — 종결 이중 진실원천: 읽기 정규화(rawStatus)·repairDoneArchiveStatus·lint 스캔
- 구조 실장: lib/kanban.js parseBody·serializeCard
