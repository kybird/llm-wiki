---
title: work-loop 워치독 절차를 판정 명령에 얇게
status: todo
ordinal: 22000
created: 2026-11-28
depends_on: ["llm-wiki watchdog 판정 명령과 자동 heartbeat"]
milestone: 워치독 무장 폐지 — 밤은 보드가 정한다
---

## Goal
<!-- kanban:goal:begin -->
work-loop 스킬의 워치독 절차(4단계 산문·CLAIM·sleep 600·무장 전환)를 llm-wiki watchdog 한 줄을 따르는 계약으로 바꾸고, 등록본(동결 사본)을 계약 버전으로 갱신하게 하며, 배포 표면을 같은 카드에서 맞춘다.
<!-- kanban:goal:end -->

## Acceptance Criteria
<!-- kanban:ac:begin -->
- [ ] #1 skills/work-loop/SKILL.md 의 발사 템플릿은 '판정 실행 → exit면 종료 / work면 pick → 루프'만 남고 TASK.md 직접 판독·CLAIM·sleep 600·running 전환·수동 heartbeat 문구가 없다(grep 실측)
- [ ] #2 부트스트랩이 기존 등록본의 계약 버전을 점검해 낮으면 갱신하는 절차가 있고 '등록본은 등록 시점 템플릿의 복사본'임이 명시된다
- [ ] #3 시드 AGENTS.md·bin 사용법·README·이 레포 AGENTS.md 밤샘 섹션·로컬 TASK.md 스캐폴드가 새 계약이고 옛 계약 문구가 없다(grep 실측)
- [ ] #4 .agents/.claude 미러가 정본과 동일하다
<!-- kanban:ac:end -->

## Plan

## Notes

## Handoff

## Result
