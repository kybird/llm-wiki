---
title: 리랭커 CUDA 수리 빌드를 자동 갱신으로 전파 — 기계 로컬 패치는 채널이 아니다
status: done
ordinal: 28000
created: 2026-12-13
milestone: 워치독 부활과 리랭커 CUDA 수리 발행
---

## Goal
<!-- kanban:goal:begin -->
node-llama-cpp 3.22.3(win32 CUDA 리랭크를 가짜 OOM으로 죽이는 결함 빌드)을 쓰는 qmd 사본을 llm-wiki 자동 갱신이 3.22.4로 패치하게 해, 12-06에 한 기계에만 손으로 적용된 수리가 어느 기기의 설치본에도 도달하게 한다.
<!-- kanban:goal:end -->

## Acceptance Criteria
<!-- kanban:ac:begin -->
- [x] #1 이 머신 대조: 하네스 S4가 n-l-c 3.22.3에서 크래시를 냈고(기준선 기록), 패치 뒤 해석 버전이 3.22.4이고 같은 시나리오 12회 중 CUDA 크래시 0회다
- [x] #2 llm-wiki search를 고유 질의로 10회 돌려 출력에 CUDA error가 0회다 (패치 전 같은 머신에서는 재현됨)
- [x] #3 순수 로직·배선 테스트가 있다: 결함 버전만 수리 버전으로 시도·정상 버전은 불가침·시도 스로틀·LLM_WIKI_STATE_DIR 격리 중 실설치 없음·떨어진 설치 결과는 한 번만 보고 — npm test 전부 통과
- [x] #4 README(EN·KO)·TROUBLESHOOTING·위키 qmd-reranker-fake-oom이 자동 적용을 정본으로 말하고 수동 레시피는 실패 시 폴백으로 남어 있다
<!-- kanban:ac:end -->

## Plan

## Notes
- 2026-12-13T13:00+09:00 — 지시 — 무엇을: lib/auto-update.js의 qmd 동반 갱신에 n-l-c 패치를 더한다(대상은 findQmd가 실제로 고른 사본 하나). 검색 경로는 CUDA 크래시를 본 뒤 같은 패치를 건다. / 무엇을 건드리지 말 것: qmd 사본의 package.json·package-lock(손상 없는 --no-save), 표에 없는 n-l-c 버전, 패키지 안의 동봉 사본(findQmd가 고르지 않는다). / 어디서 틀리기 쉬운가: ① 레포 루트에서 top-level으로 심으면 qmd 밑에 3.22.3이 새로 중첩돼 우회된다 — 반드시 qmd 디렉터리를 cwd로. ② 같은 질의 반복은 리랭크 캐시로 가짜 무크래시(Reranking (1ms)) — 검증은 질의마다 고유하게. ③ 동기 설치는 에이전트 타임아웃에 죽어 n-l-c를 반쪽으로 남긴다 — 떨어진 프로세스(자기 갱신과 같은 방식). ④ 글로벌 llm-wiki 밑 동봉 qmd의 n-l-c는 형제 위치에 있다(llm-wiki/node_modules/node-llama-cpp). ⑤ 기준선(2026-12-13, 이 머신 RTX 4070 Laptop 8GB·드라이버 610.47): 하네스 S4 5/10 크래시 ggml-cuda.cu:111, 여유 VRAM ≈4.7GB — scripts/qmd-cuda-repro/results-2026-12-13T03-57-55-918Z.json
- 2026-12-13T13:34+09:00 — 2026-12-13 — AC1: 기준선 n-l-c 3.22.3 하네스 S4 5/10 크래시(ggml-cuda.cu:111, 여유 VRAM 약 4.7GB) → 패치 뒤 해석 버전 3.22.4, S4 0/12 — scripts/qmd-cuda-repro/results-2026-12-13T03-57-55-918Z.json·results-2026-12-13T04-13-45-881Z.json. AC2: search 고유 질의 10회·실제 리랭크 20회·크래시 서명 0회(판정은 ggml-cuda.cu:<줄>: CUDA error 서명 — "CUDA error" 부분 문자열로 세면 결과가 인용한 지식 문서 줄 40개를 허본다). AC3: test/auto-update-qmd-nlc.test.js 22종, npm test 250/250, 진짜 홈 상태는 테스트 전후 동일. AC4: README EN·KO·TROUBLESHOOTING·위키 qmd-reranker-fake-oom(자동 적용이 정본, 수동 레시피는 실패 시 폴백). 커밋 24d6a29(코드·문서)·29405f7(지식 기록). 한계: 예방 트리거의 실기기 발동은 이 머신이 이미 수리본이라 다른 NVIDIA 기기에서 0.16.0 설치 뒤 확인된다.

## Handoff

## Result
- 2026-12-13T13:34+09:00 — 자동 갱신 패스(버전이 바뀐 뒤의 예방 트리거)와 search의 CUDA 크래시(되돌려진 패치의 재발 트리거)가 findQmd가 고른 qmd 사본의 node-llama-cpp 3.22.3을 3.22.4로 바꾼다 — qmd 디렉터리를 cwd로 한 떨어진 설치, 해석 버전으로 확인하는 완료 보고, 60분 재시도와 수동 명령 폴백. 이 머신 실측: 하네스 S4 5/10 → 0/12, search 고유 질의 10회 0크래시, npm test 250/250 (24d6a29). 발행과 다른 기기 전파는 마일스톤의 발행 카드 몫.
