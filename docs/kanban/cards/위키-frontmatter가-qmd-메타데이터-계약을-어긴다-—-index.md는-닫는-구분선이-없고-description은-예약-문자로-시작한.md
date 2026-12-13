---
title: 위키 frontmatter가 qmd 메타데이터 계약을 어긴다 — index.md는 닫는 구분선이 없고 description은 예약 문자로 시작한다
status: todo
ordinal: 29000
created: 2026-12-13
milestone: 무소속
---

## Goal
<!-- kanban:goal:begin -->
qmd(YAML 파서)가 거부하는 위키 frontmatter 2건을 고쳐 "filtered search에서 제외됨" 경고를 없앤다 — llm-wiki search는 메타데이터 필터를 쓰지 않아 현재 영향은 경고 소음뿐이다.
<!-- kanban:goal:end -->

## Acceptance Criteria
<!-- kanban:ac:begin -->
- [ ] #1 node check(qmd dist/metadata.js의 extractDocumentMetadata)로 docs/wiki·docs/raw를 훑어 거부 0건 — compile index 출력에 "invalid qmd.metadata frontmatter" 경고가 없다
- [ ] #2 compile index를 돌린 뒤에도 다시 생기지 않는다(index.md는 생성물이다 — 수리는 lib/wiki-compile.js의 index 템플릿이고 회귀 테스트가 지킨다)
<!-- kanban:ac:end -->

## Plan

## Notes

## Handoff

## Result
