---
title: pick 재집기가 WIP 상한에 막히는 결함 수정
status: done
ordinal: 20000
created: 2026-11-28
milestone: 워치독 무장 폐지 — 밤은 보드가 정한다
---

## Goal
<!-- kanban:goal:begin -->
만료·미클레임 doing 카드(고아)가 WIP 상한을 채워도 pick --card 로 재집기 가능하게 한다 — 보드의 '[클레임 만료 — 재집기 가능]' 표시와 pick·renew-claim의 말을 맞춘다.
<!-- kanban:goal:end -->

## Acceptance Criteria
<!-- kanban:ac:begin -->
- [x] #1 고아 2장·WIP 상한 2에서 pick --claim X --card <고아> 가 PICKED 이다(종전 'No pickable card (wip-limit)')
- [x] #2 재집기 가능한 카드가 없는 WIP 포화의 메시지·종료 코드는 종전과 같다('doing WIP 상한 도달 (n/n) — 하던 카드를 먼저 종결하라.', exit 0)
- [x] #3 WIP 포화에서 pick --card <todo 카드> 는 여전히 wip-limit 로 거부된다
- [x] #4 후보 선택이 순수함수(selectPickCandidate)로 분리됐고 npm test 전부 통과(kanban-pick-guards 포함)
<!-- kanban:ac:end -->

## Plan

## Notes

## Handoff

## Result
- 2026-11-28T09:12+09:00 — lib/kanban-cmd.js: pick의 후보 선택을 순수함수 selectPickCandidate로 분리하고, WIP 상한 검사를 재집기(이미 doing인 카드)에는 적용하지 않는다 — 상한이 찼을 때 새 카드(todo)는 여전히 wip-limit. 재집기는 Notes에 RECLAIMED 줄·활동 로그 claimed 이벤트의 detail로 흔적을 남기고, PICKED 출력 둘째 줄에 클레임 만료 시각과 renew 안내를 더한다(--json은 claimedAt·claimExpiresAt·reclaimed 필드). 검증: test/kanban-pick-guards.test.js 회귀 9종(고아 2장·WIP 2 재집기, WIP 1·고아 1, 포화 메시지·종료 코드 불변, todo 거부, 평범한 pick의 고아 한정, 재집기 흔적, reopen 미클레임 재집기, PICKED 출력, --json 필드) + npm test 171/171. 부수 변화: WIP 포화에서 게이트에 걸린 --card 대상은 wip-limit 대신 게이트 사유를 먼저 말한다(종전엔 상한 검사가 앞서 사유를 가렸다).
