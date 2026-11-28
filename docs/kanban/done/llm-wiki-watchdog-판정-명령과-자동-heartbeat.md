---
title: llm-wiki watchdog 판정 명령과 자동 heartbeat
status: done
ordinal: 21000
created: 2026-11-28
depends_on: ["pick 재집기가 WIP 상한에 막히는 결함 수정"]
milestone: 워치독 무장 폐지 — 밤은 보드가 정한다
---

## Goal
<!-- kanban:goal:begin -->
워치독 판정(손대지 마라·살아 있음·고아 재집기·새 작업·할 일 없음)을 CLI 첫 줄 하나로 내리고, --pick이면 같은 락 안에서 집기까지 한다 — 발사 프롬프트는 첫 줄의 exit/work만 따른다. 별도 heartbeat 파일은 없다: 보드 활동 로그가 자동 heartbeat 역할을 하고, 생존 신호는 살아 있는 클레임·최근 보드 활동·최근 llm-wiki 명령·최근 수정된 추적 파일이다. 제어 파일 TASK.md는 CLI가 소유한다(hold/release·옛 본문 자동 교체·판정 로그). 계기와 근거: 2026-11-28 설계 리뷰 A·B(산문 판정의 해석 여지, 등록본 동결 사본, 사람이 카드 없이 작업 중인 경우).
<!-- kanban:goal:end -->

## Acceptance Criteria
<!-- kanban:ac:begin -->
- [x] #1 판정이 첫 줄 하나로 나오고(exit hold|alive|idle|error / work) 종료 코드는 언제나 0이다. 읽기 전용 판정은 stdout이 그 한 줄뿐이고 카드 파일·activity를 바꾸지 않는다
- [x] #2 watchdog --pick — 판정과 집기가 같은 락 안에서 일어난다: work면 첫 줄 아래로 PICKED와 카드 본문이 오고 클레임 이름은 watchdog이다. 연속 두 번 실행하면 두 번째는 exit alive다
- [x] #3 생존 신호 4종 각각이 exit alive를 내고 사유를 말한다: 살아 있는 클레임, 최근(20분) 보드 활동, 최근 llm-wiki 명령(등록부 lastSeen), 최근 수정된 추적 파일(git). 워치독 자체는 등록부를 갱신하지 않는다
- [x] #4 고아(만료·미클레임 doing)를 ordinal 순으로 재집기하고(work), 고아가 없으면 집을 수 있는 다음 카드를 집는다(work), 없으면 exit idle에 pick과 같은 사유를 싣는다. 재집기·집기 흔적은 pick과 같다(NOTES RECLAIMED·클레임 만료 안내)
- [x] #5 TASK.md는 CLI 소유: hold "사유"·release가 쓰고, 마커 없는 옛 파일은 본문을 새 계약으로 교체한다(이전 파일은 TASK.prev.md로 보존·status 매핑: inactive|done|running은 idle, hold는 hold, 그 밖은 hold). llm-wiki board에 hold와 마지막 판정이 보인다
- [x] #6 watchdog register가 등록할 제목·cron·프롬프트를 완성형으로 출력한다(워크스페이스 경로 치환, 프롬프트는 첫 줄만 보는 계약). watchdog은 auto-update 트리거 목록에 없다(stdout 계약 보존)
- [x] #7 엄격 계약: 모르는 플래그·모르는 위치인자는 실패하고 --help는 사용법만 출력한다(보드·TASK.md 불변). 보드가 없으면 init을 권하지 않고 exit error를 낸다
- [x] #8 npm test 전부 통과 — 판정 행렬·동시성·격리 테스트 포함. 테스트는 임시 보드·임시 등록부(LLM_WIKI_STATE_DIR)로 밀폐되어 실제 워크스페이스 파일을 건드리지 않는다
<!-- kanban:ac:end -->

## Plan

## Notes

## Handoff

## Result
- 2026-11-28T09:33+09:00 — 새 명령 llm-wiki watchdog (lib/kanban-watchdog.js + 제어 파일·발사 프롬프트 정본 lib/overnight.js). 판정은 첫 줄 하나(exit hold|alive|idle|error / work)이고 종료 코드는 언제나 0. --pick이면 판정과 집기가 같은 보드 락 안에서 일어나고 pick과 같은 쓰기(applyClaim)·출력(printPicked)를 공유한다. 생존 신호: 살아 있는 클레임 → 최근 20분 보드 활동(activity.jsonl — 별도 heartbeat 파일 없음) → 등록부 lastSeen(lib/auto-update.js projectLastSeen, 워치독은 갱신하지 않음) → 최근 20분 수정된 추적 파일(git status, 보드 폴더 제외). 판정 순서대로 앞의 신호가 뒤를 덮고, hold가 맨 앞. TASK.md는 CLI 소유: hold "사유"·release, 마커 없는 옛 파일은 뜻만 옮기고 본문을 교체(TASK.prev.md 보존; inactive|running|done→idle, 모르는 값→hold), 읽을 수 없는 파일도 hold. watchdog register가 워크스페이스 경로가 치환된 제목·cron·프롬프트를 완성형으로 출력. board에 hold와 마지막 판정(watchdog.log)을 보여준다. 보드가 없으면 init을 권하지 않는 exit error. 검증: test/kanban-watchdog.test.js 20종(판정 행렬·동시성·격리·옛 파일 이전·register·엄격 계약 포함) + npm test 191/191 + 이 레포 실측(옛 TASK.md 자동 교체, 내 클레임을 alive로 판정). 리뷰 A·B(2026-11-28) 반영: 산문 판독·등록본 동결 사본·사람이 카드 없이 작업 중인 경우·No pickable 부분 문자열 오판.
