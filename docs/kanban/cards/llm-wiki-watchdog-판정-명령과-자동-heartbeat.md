---
title: llm-wiki watchdog 판정 명령과 자동 heartbeat
status: todo
ordinal: 21000
created: 2026-11-28
depends_on: ["pick 재집기가 WIP 상한에 막히는 결함 수정"]
milestone: 워치독 무장 폐지 — 밤은 보드가 정한다
---

## Goal
<!-- kanban:goal:begin -->
워치독 판정(손대지 마라·살아 있음·고아 재집기·새 작업·할 일 없음)을 CLI 한 줄로 내리고, 보드 명령마다 heartbeat을 CLI가 자동으로 남긴다 — 세션과 발사 프롬프트는 그 줄을 따른다.
<!-- kanban:goal:end -->

## Acceptance Criteria
<!-- kanban:ac:begin -->
- [ ] #1 판정 6종(hold·alive-heartbeat·alive-claim·work resume·work start·exit idle)의 첫 토큰과 사유가 맞고, 판정은 카드 파일과 activity를 바꾸지 않는다
- [ ] #2 work 줄에 적힌 pick 명령을 그대로 실행하면 집긴다(고아 재집기 포함)
- [ ] #3 카드를 쓰는 명령마다 heartbeat.txt에 프로세스당 정확히 1줄이 남고, 제어 디렉터리가 없으면 아무 파일도 만들지 않는다
- [ ] #4 watchdog heartbeat 은 타임스탬프 줄을 남기고 직후 판정이 alive 가 된다. 제어 디렉터리를 못 찾으면 실패한다(exit 1)
- [ ] #5 엄격 계약: 모르는 플래그·잘못된 위치인자는 실패하고 --help 는 사용법만 출력한다. 테스트 격리(LLM_WIKI_ROOT) 중 실제 워크스페이스 제어 파일을 건드리지 않는다
<!-- kanban:ac:end -->

## Plan

## Notes

## Handoff

## Result
