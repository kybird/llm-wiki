---
title: work-loop 워치독 절차를 판정 명령에 얇게
status: done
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
- [x] #1 skills/work-loop/SKILL.md 의 발사 템플릿은 '판정 실행 → exit면 종료 / work면 pick → 루프'만 남고 TASK.md 직접 판독·CLAIM·sleep 600·running 전환·수동 heartbeat 문구가 없다(grep 실측)
- [x] #2 부트스트랩이 기존 등록본의 계약 버전을 점검해 낮으면 갱신하는 절차가 있고 '등록본은 등록 시점 템플릿의 복사본'임이 명시된다
- [x] #3 시드 AGENTS.md·bin 사용법·README·이 레포 AGENTS.md 밤샘 섹션·로컬 TASK.md 스캐폴드가 새 계약이고 옛 계약 문구가 없다(grep 실측)
- [x] #4 .agents/.claude 미러가 정본과 동일하다
<!-- kanban:ac:end -->

## Plan

## Notes

## Handoff

## Result
- 2026-11-28T09:43+09:00 — skills/work-loop/SKILL.md v16: 워치독 절차(4단계 산문·TASK.md running 전환·수동 heartbeat·CLAIM 10분·발사 프롬프트 템플릿)를 삭제하고 '밤은 보드가 정한다 — 판정은 llm-wiki watchdog --pick 첫 줄'로 교체. 부트스트랩은 llm-wiki watchdog register가 출력한 완성형으로 등록·갱신(제목에 워치독이 든 것을 전부 찾아 제목이 다르면 네 필드 덮어쓰기 — 옛 제목은 '쿼터 워치독'을 포함하지 않아 이중 등록이 나던 구멍), Unknown command면 중단. 규칙 6에 재집기 뒤의 행동(RECLAIMED 줄 읽고 카드 양보)을 더함. 배포 표면: templates/AGENTS.md 시드 표에 행 1개(관리 섹션 — 소비 레포에 전파), README.md·README.ko.md 명령 행+설명 단락, 이 레포 AGENTS.md 밤샘 섹션 재작성(옛 자동화 ID·스킬 prompt가 유일 채널이라는 틀린 주장 제거), 로컬 .zcode/overnight/TASK.md는 CLI가 이전 보존 교체. 옛 백로그: '쿼터 워치독 자동 무장·해제'는 abandon(전제 소멸, 사유 raw 기록), '쿼터 워치독 트리거 호스트 추상화'는 AC#2를 v16에 맞게 수정+Note. 검증: grep — 배포 표면에서 sleep 600/CLAIM/heartbeat.txt/resume 지침/stale heartbeat/automation-7848ae37 0건(RECLAIMED 오탐 1건 제외), watchdog 언급 skill 12·seed 1·README 5+4·AGENTS 2·bin 8; .agents/.claude 미러가 정본과 동일(skill-version 16, EOL 정규화 diff 0); npm test 191/191 3회 연속. 덤: 워치독 테스트의 분 경계 흔들림(60분↔59분, 120분↔121분)을 정규식으로 고침 — 테스트 결함이지 제품 결함이 아니다.
