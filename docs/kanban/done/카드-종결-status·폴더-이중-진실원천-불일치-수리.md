---
title: 카드 종결 status·폴더 이중 진실원천 불일치 수리
status: done
ordinal: 26000
created: 2026-12-12
milestone: 무소속
---

## Goal
<!-- kanban:goal:begin -->
종결 판정을 폴더 기반으로 통일해 done/ 아카이브 파손(abandon)과 done 거부 루프를 막는다 — 폴더가 진실, status는 파생(kanban.js 헤더 규약 준수)
<!-- kanban:goal:end -->

## Acceptance Criteria
<!-- kanban:ac:begin -->
- [x] #1 done 폴더+status 불일치 카드를 lint가 전수 감지한다
- [x] #2 cards/에 활성 카드가 없는 제목을 abandon하면 거부되고 done/ 파일이 보존된다
- [x] #3 done 폴더+status todo 카드에 done --result를 치면 status가 정정되어 수리 성공으로 끝난다
- [x] #4 회귀 테스트 2종(Bug A 수리·Bug B 거부)이 test/에 있다
<!-- kanban:ac:end -->

## Plan

## Notes

## Handoff

## Result
- 2026-12-12T22:29+09:00 — 폴더=진실 읽기 정규화(listCardsInDir, rawStatus 보존) + doneCard 수리 분기 + reopen 제자리 unlink 가드 + lint cardStatusMismatches 전수 스캔. 회귀 4종 신규, 전체 199/199 통과, 실보드 85장 불일치 0건. Bug A 수리 성공·Bug B 거부로 재현 절차 종결.
