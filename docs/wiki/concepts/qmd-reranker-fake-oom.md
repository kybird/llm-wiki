---
status: active
title: qmd 리랭커 CUDA 가짜 OOM
description: "win32 CUDA에서 qmd `query`의 리랭크가 여유 VRAM과 무관하게 `CUDA error: out of memory`로 프로세스째 죽는 node-llama-cpp 3.22.3 결함 — 수리 빌드 3.22.4를 llm-wiki 자동 갱신이 기계마다 적용한다."
version_context: "qmd 2.8.3·2.9.0 · node-llama-cpp 3.20.0·3.22.1(반감)·3.22.3(광범위 결함)·3.22.4(수리) · NVIDIA 610.47/610.88 · 자동 패치 lib/auto-update.js(2026-12-13, 0.16.0)"
tags: [qmd, cuda, crash, troubleshooting]
aliases: [리랭커 가짜 OOM, CUDA error out of memory, ggml-cuda.cu:106, ggml-cuda.cu:111, rankAll 크래시, fake OOM, 공존 크래시, win32 CUDA 리랭커, CUDA pool reserved 16 GiB, 리랭크 캐시 가짜 무크래시, qmd node-llama-cpp 버전 고정, 리랭커 수리 빌드 패치, node-llama-cpp 3.22.4 자동 패치, qmd-nlc-patch, 기계 로컬 패치 되돌려짐, 수리가 다른 기기로 전달 안 됨, 패치 설치 중 qmd 죽음, 첫 검색 시맨틱 결과 없음, Cannot find module @node-llama-cpp, 패치 대기 중 Vulkan, flushQmdRerankerPatch, deferQmdPatch]
created: 2026-11-21
confidence: 5
---
# qmd 리랭커 CUDA 가짜 OOM
win32 CUDA에서 qmd `query`의 리랭크 단계가 여유 VRAM과 무관하게 `CUDA error: out of memory`로 프로세스째 죽는 상류 결함 — 트리거는 임베드 컨텍스트 상주 중 `rankAll`, **수리는 node-llama-cpp 3.22.4**(qmd 2.9.0은 3.22.3을 정확 고정이라 아직 못 싣는다) — **그 수리를 llm-wiki 자동 갱신이 기계마다 적용한다**(2026-12-13, 0.16.0+).

## The Rule (트리거와 수리)
- **필요조건 = 살아있는 임베드 '컨텍스트'가 상주한 채 `rankAll` 실행.** 소거 행렬(S1-S7 × 5회): S4 임베드 상주+리랭크 3/5·S1 qmd 풀스택 4/5 크래시 ↔ S2 임베드만·S3 리랭크만·S5 랭킹 2컨텍스트 병렬·S6 임베드 완전 폐기·S7 컨텍스트만 폐기(웨이트 상주) **전부 0/5**. 웨이트 상주·전환 이력·동시 실행 무관(유휴 컨텍스트의 존재만으로 충분) — S3/S7 대조는 2026-12-06 재검증에서도 재현(0/10씩).
- **수리 = node-llama-cpp 3.22.4**(2026-11-25 출시). 결함의 본체는 3.22.3 프리빌트의 win CUDA **가상메모리 풀 예약** — 3.22.4가 예약 정책을 바꿨다는 직접 증표: `[node-llama-cpp] CUDA pool[0]: reserved 16.00 GiB of virtual memory instead of 32.00 GiB`. 실측(2026-12-06): 하네스 S4 3.22.3 **5/10** → 3.22.4 **0/12**(같은 기기·같은 모델·빌드만 교체), 적용 후 종단 CUDA 리랭크 **31회 0크래시**, 리랭크 0.3~1.9s.
- **qmd 2.9.0은 n-l-c를 `"3.22.3"`으로 정확 고정**(범위 아님)이라 npm 정상 경로로는 수리가 못 들어온다 — qmd 릴리스 간격 80→93일, upstream에 동일 서명 이슈 #1149(2026-11-29)가 있지만 범프 PR은 부재. qmd가 n-l-c ≥3.22.4를 실으면 패치는 자연 소멸한다.
- **전달 = 자동 갱신 패스(2026-12-13)**: llm-wiki가 `findQmd()`가 고른 사본 하나에 **qmd 디렉터리를 cwd로** `npm i node-llama-cpp@3.22.4 --no-save`를 떨어진 프로세스로 돈다(상위에서 top-level로 심으면 npm이 qmd의 고정 사양을 지키려 qmd 밑에 3.22.3을 새로 중첩시키고 해석도 그쪽이 된다 — 우회, 실측). 트리거 둘 — llm-wiki 버전이 바뀐 뒤 도는 자동 반영 패스(기계의 레포가 각자 한 번, qmd 동반 갱신 뒤)와 `search`가 CUDA 크래시를 보는 순간(되돌려진 패치). 표에 있는 결함 빌드(`3.22.3`)만 바꾸고 나머지는 손대지 않는다. "완료"는 npm의 말이 아니라 **해석 버전**으로 확인한다. 실패는 1시간 뒤 재시도, 수동 명령을 싣는다.
- **설치 시점 = 그 명령의 qmd가 전부 끝난 뒤**(2026-12-13 실측, [[detached-work-waits-for-owner]]): qmd를 직접 돌리는 명령(`search`·`compile index`)은 패스가 패치를 **미뤄두고**(스탬프는 찍는다) 자기 작업이 끝나야 건다. 패스에서 바로 띄우면 같은 명령의 qmd가 npm의 패키지 교체를 정통으로 친다 — 갱신 뒤 첫 명령이 `search`인 기기에서 `Cannot find module …@node-llama-cpp/win-x64-cuda`·`Failed to build llama.cpp` 스택 30여 줄과 시맨틱 결과 **0**으로 끝났다. 패치 대기 중인 검색은 처음부터 Vulkan으로 돈다(곧 수리될 결함의 크래시 추적을 보일 이유가 없다 — 수정 후 리허설: `Reranking 21·20 chunks` 정상, 마지막 줄이 시작 안내).
- **기계 로컬 패치는 채널이 아니고 기록이다**(2026-12-06→12-13): 12-06에 한 기계의 qmd 사본 3곳에 손으로 넣은 `--no-save` 패치는 어느 매니페스트에도 없고, git·npm이 실을 산출물이 아니며, 기계마다 qmd에 손대는 유일한 자동 경로(동반 갱신)가 qmd의 버전만 보고 n-l-c 버전은 몰랐다. 그 결과 7일 뒤 패치 안 된 다른 기기에서 같은 크래시(S4 5/10)가 그대로 재현됐다 — [[instruct-propagation]]의 "차량에 안 탄 산출물은 영구 동결"이 지시(스킬 사본)뿐 아니라 **기계의 설치 상태**에도 성립한다. 수동 레시피(README·TROUBLESHOOTING)는 자동 적용이 실패 줄을 낼 때의 폴백이다.
- **되돌려짐**: 레포 `npm install`/`npm ci`(extraneous 제거·lockfile 복원)·qmd 재설치(auto-update 동반갱신 포함). 0.16.0+에서는 되돌려진 뒤의 다음 qmd 명령이 크래시를 기다리지 않고 다시 패치하고(NVIDIA 기기), 크래시를 봤으면 GPU 확인 없이 건다. 재발 시 먼저 `node -p "require('<qmd경로>/node_modules/node-llama-cpp/package.json').version"`.
- **안전망 유지**: llm-wiki의 자동 vulkan 강하(efe4c14) — CUDA error 마커 감지 시 같은 수집을 1회 재시도. 2026-12-06 재발 때도 11/11 전량 회수(체감은 에러 줄 + 5~12s 지연).
- qmd는 임베드 풀을 5분간 웜유지(비활성 타임아웃)하므로 `qmd query`는 매번 트리거 조건을 만든다 — 직렬화(win32 CUDA parallelism=1) 아래 재현된 이유도 이것.
- 급히 피할 대안(패치 전 임시): `QMD_LLAMA_GPU=vulkan` — 끝간 3/3 무크래시·~14s(3.22.4 CUDA ~10s보다 느림).

## Why (근거)
- 크래시 순간 여유 VRAM 실측: 12,341MB(2026-10-13)·≈6.7GB(2026-11-21)·≥10GB(2026-12-06, 피크 6.0/16.4GB 사용 중) — 진짜 OOM이 아니다.
- **"수리 = qmd 2.9.0"(2026-11-21 판정)은 철회(2026-12-06)**: 그 근거(타기기 S4 0/5·S1 0/10)가 **고정 질의 캐시 함정 + 작은 표본**으로 오염됐다(아래 진단 주의). 사용자 관측 "모든 기기에서 크래시"가 맞았고 — 3.22.3은 기기 특이성 없는 win32 CUDA 광범위 결함, 3.22.4가 첫 실제 수리. 제3자 보고(#1149)와 정합.
- **기각된 가설(전부 실측)**: 리랭커 모델 단독(S3)·#519 동시 랭킹 컨텍스트(S5)·임베더 단독(S2)·PATH/DLL 구성·지연로드 해석·드라이버/기기 특이성(2026-12-06: 같은 기기에서 빌드만 갈아 5/10→0/12 — 환경이 아니라 빌드)·리랭커 모델 교체(트리거가 모델이 아님).
- **기각된 수습**: 리랭크 컨텍스트 축소(2048/3072)·MMQ/CUBLAS 강제·n-l-c 3.22.1 bisect(반감일 뿐).

## 진단 주의
- **같은 질의로 반복 재현 금지** — qmd는 같은 질의의 리랭크 결과를 캐시(index.sqlite)해 성공 1회(강하 포함) 뒤엔 `Reranking N chunks... (1ms)`로 rankAll을 실행조차 않는다(가짜 무크래시). 재현은 질의마다 고유하게(번호 접미 등). 하네스 S1(`matrix.js` 고정 질의 ×10)도 취약 — 11-21 "수리" 측정을 오염시킨 장본인. 일반화: 캐시 있는 시스템의 반복 측정은 "같은 입력"이 아니라 "같은 계산 경로"가 보장되는지부터 확인.
- 검색 결과 문서가 'CUDA error' 문자열을 **인용**한다 — grep 판정은 `│` 인용 라인 제외 후 세라(실측: 포함 3 → 제외 0). **2026-12-13 2회차**: 검증 스크립트가 "CUDA error" 부분 문자열만 세어 run마다 4회를 허보였다(전부 인용 줄, 실제 크래시 0). 크래시 판정은 눈이나 부분 문자열이 아니라 qmd가 찍는 서명(`ggml-cuda.cu:<줄>: CUDA error`)으로 코드에 묶을 것.
- **패키지 교체 중의 죽음은 CUDA 시그니처가 아니다**(2026-12-13): `Cannot find module '…@node-llama-cpp/win-x64-cuda'`·`Failed to build llama.cpp with CUDA support, falling back to using Vulkan…`·`(QMD error on …)`는 결함 빌드의 크래시가 아니라 **누군가 그 패키지를 갈아끼우는 중**이라는 뜻이다(설치·재설치·패치). CUDA 크래시용 안전망(vulkan 강하·패치 트리거)은 이 죽음을 알아보지 못한다 — 복구 경로는 아는 죽음만 알아본다. 크래시를 봤는데 `수리 빌드 패치는 방금 시도됐다(…)` 줄이 붙으면 설치가 진행 중이거나 방금 실패한 것이다 — 결함이 남은 게 아니라 수리가 한창이다.
- "X로도 못 막는다"류 기록은 **버전을 남겨라** — 3.22.1은 반감, 3.22.3은 결함, 3.22.4는 수리. 버전 없는 결론이 다음 세션을 해결된 벽에 다시 세운다.
- CPU 강제(`QMD_LLAMA_GPU=false`)는 리랭크 21청크 ~650초 — 120초 타임아웃 초과로 우회 불가.

## Anti-Pattern
"CUDA error = OOM = VRAM 부족" 읽기 · "크래시니까 PATH/DLL부터 의심" · **버전 없는 결함/수리 인용**(qmd 버전과 n-l-c 버전은 독립적으로 움직인다) · **캐시 우회 확인 없는 반복 벤치** · **패스에서 바로 띄운 패치 설치**(자기 qmd와 경주 — 수리가 첫 검색을 죽인다).

## Related
- [[qmd-optional-dependency]] · [[cuda-version-coexistence]](다른 병 — 다중 버전 공존 아님) · [[silent-failure-impersonates-normal-limit]] · [[detached-work-waits-for-owner]](설치 시점) · [[instruct-propagation]](전달 채널)

## Grounding (References)
- [[2026-10-13]] Case 1·3·4 — 격리 재현(리랭커 단독 6/6·임베딩 상주 11/13), PATH/DLL·환경 지렛대 전면 기각, prebuilt 로드성 정정
- [[2026-11-21]] Case 2 — 트리거 확정(소거 행렬, 현재도 유효) · 당시 "2.9.0 수리" 결론은 2026-12-06 철회(측정 오염)
- [[2026-12-06]] Case 1 — 결함 좌표 n-l-c 3.22.3 가상메모리 풀·3.22.4 수리 실측(S4 5/10→0/12, 종단 31회 0크래시), 기계 로컬 패치 레시피·되돌림 조건, upstream #1149·범프 부재
- [[2026-12-06]] Case 2 — 리랭크 캐시 함정 발견(같은 질의 20/20 가짜 무크래시), 11-21 측정 오염 확정
- [[2026-12-13]] Case 2 — 패치 안 된 기기(RTX 4070 Laptop 8GB)에서 재현: S4 5/10, 패치 뒤 0/12·search 고유 질의 10회 0크래시 (`hash:951e348`)
- [[2026-12-13]] Case 3 — 기계 로컬 패치가 어느 채널에도 없어 전달되지 않은 이유(매니페스트 없음·node_modules·동반 갱신은 qmd 버전만 봄)
- [[2026-12-13]] Case 4 — 자동 갱신 패스로 전달: 두 트리거·떨어진 설치·해석 버전 확인·측정 함정 2회차
- [[2026-12-13]] Case 6 — 갱신 뒤 첫 명령이 search인 기기 리허설: 패스가 바로 띄운 설치와 qmd가 경주해 시맨틱 0·빌드 오류 벽(결함 시점 `hash:d09f8e6`) → 미루기·Vulkan·스로틀 안내로 수리(`hash:bf014fa`), 같은 조건 리허설에서 Reranking 21·20 정상
- 재현 하네스: `scripts/qmd-cuda-repro/` — 캐시 무관 최소 재현은 `case.js S4`, S1(고정 질의)은 캐시 함정 주의. 대조 기록 `results-2026-12-13T03-57-55-918Z.json`(3.22.3, 5/10)·`results-2026-12-13T04-13-45-881Z.json`(3.22.4, 0/12). 전제 되돌리기: qmd 사본에서 `npm i node-llama-cpp@3.22.3 --no-save`(캐시 있으면 10초)
