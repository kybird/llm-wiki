---
title: npm test가 주변 셸의 LLM_WIKI_NO_AUTO_UPDATE=1에 지배된다 — 자동 갱신 패스 테스트 18건이 옵트아웃으로 조용히 꺼진다
status: todo
ordinal: 30000
created: 2026-12-13
milestone: 무소속
---

## Goal
<!-- kanban:goal:begin -->
셸에 옵트아웃 변수가 설정된 기기에서도 npm test가 같은 결과를 낸다 — 패스를 검증하는 테스트가 자기 전제(패스가 켜져 있다)를 스스로 지킨다. README가 옵트아웃으로 안내하는 변수라 사용자 기기에 설정돼 있을 수 있다.
<!-- kanban:goal:end -->

## Acceptance Criteria
<!-- kanban:ac:begin -->
- [ ] #1 LLM_WIKI_NO_AUTO_UPDATE=1 npm test가 0 fail이다 (2026-12-13 실측: 258중 18 fail — auto-update·auto-update-self-update·auto-update-qmd-nlc·init-agents-section·skill-divergence)
- [ ] #2 같은 식으로 다른 LLM_WIKI_* 환경 변수(LLM_WIKI_STATE_DIR·LLM_WIKI_ROOT 등)를 밖에서 주입해 돌려 보고 결과를 Notes에 남긴다 — 지배당하는 테스트는 같은 방식으로 막는다
<!-- kanban:ac:end -->

## Plan

## Notes
- 2026-12-13T14:19+09:00 — 2026-12-13 실측(hash:b5d2e66): 보드 카드에 메모를 쓰려고 export LLM_WIKI_NO_AUTO_UPDATE=1 한 셸에서 npm test를 돌리면 240/258 — 실패는 전부 maybeAutoUpdate가 도는 테스트(출력 []·스탬프·사본 무변경). maybeAutoUpdate는 그 변수를 보고 조기 반환하는데 테스트들은 지우지 않는다. env | grep LLM_WIKI가 0건인 셸에서는 258/258. 수리 후보: 패스 테스트 파일 머리에서 delete process.env.LLM_WIKI_NO_AUTO_UPDATE(파일별 프로세스라 안전) 또는 test 실행기가 LLM_WIKI_*를 비우고 spawn. raw 2026-12-13 Case 7.

## Handoff

## Result
