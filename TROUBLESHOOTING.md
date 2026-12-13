# Troubleshooting: QMD / node-llama-cpp build-time CUDA failures

> This document covers Windows + NVIDIA-specific diagnostics for the optional `@tobilu/qmd` dependency (used by `llm-wiki compile index` for semantic search embeddings). If `compile index` prints `falling back to using Vulkan` or a `CUDA error`, consult this.
>
> QMD is **optional**. Without it, `llm-wiki search` falls back to grep and the wiki index still rebuilds correctly.

## 워크트리마다 보드가 다르게 보인다 (kanban, not QMD)

Symptom: two `git worktree`s of the same repo show different boards — a card abandoned in the primary worktree is still live in a linked one, cards created in the primary are invisible in the link, and `docs/kanban/activity.jsonl` conflicts on every merge.

That was a defect, fixed in the doc-root resolution: the board is a project resource, not a branch resource. `findDocRoot` (`lib/find-doc-root.js`) now resolves to the **primary worktree's** `doc/` when run inside a linked worktree, so every worktree sees (and writes) the same cards, claims and activity log. Search order: `LLM_WIKI_ROOT` → primary worktree `doc/` (if a git repo and `docs/wiki` exists there) → walk up from cwd → `cwd/doc`.

- Intended side effect: `pick`/`done` run from a secondary worktree modify the primary worktree's files. Those changes stay uncommitted in the primary worktree and get committed there. This is by design, not a bug.
- Opt-out — restore the old per-worktree (cwd-based) behavior: set `LLM_WIKI_WORKTREE_LOCAL=1`.

## Runtime CUDA OOM vs build-time compile failure

These are two different failure modes:

| Symptom | Cause | Fix |
|---|---|---|
| `CUDA error: out of memory` at runtime | ~~Transient driver/VRAM state~~ **규명(2026-11-21, 정정 2026-12-06)**: 임베드 컨텍스트 상주 중 `rankAll` — n-l-c 3.22.3의 win CUDA **가상메모리 풀 예약** 결함, VRAM 무관·기기 무관 | **node-llama-cpp 3.22.4에 수리** — llm-wiki 자동 갱신 패스가 직접 적용한다(버전이 바뀐 뒤 한 번 + 검색이 크래시를 볼 때마다). 실패 줄이 나오면 아래 수동 레시피 |
| `error STL1002: Unexpected compiler version, expected CUDA 12.4+` | MSVC + CUDA Toolkit mismatch at build time | Upgrade CUDA Toolkit (see below) |

**해석 그림자 함정(2026-11-23 실측)**: qmd를 2.9.0으로 올렸는데도 같은 크래시가 재발하면,
실행된 qmd가 어디의 건지부터 확인하라. llm-wiki는 PATH의 `qmd` 명령을 쓰지 않고
`findQmd()`가 찾은 파일 경로로 실행하는데, 한 머신에 여러 사본(레포 node_modules ·
글로벌)이 있으면 늙은 사본이 새 사본을 가릴 수 있었다(레포 루트에서 실행하면 **cwd
레포의 node_modules** 사본이 먼저 발견돼 그 2.8.3이 글로벌 2.9.0을 가려 채택 처방이
해석 단계에서 무력화 → 크래시 재발). 수리: `findQmd()`는 이제 존재하는 후보 중
**버전이 가장 높은 사본**을 고른다(lib/find-qmd.js — 이 수리를 실은 버전의 CLI에만
있다. 진단 결과가 레포 node_modules 쪽인데 CLI가 그 버전 미만이면 `npm update -g`
먼저). 진단:
`node -e "const{execSync}=require('child_process'),p=require('path');const r=execSync('npm root -g').toString().trim();console.log(require(p.join(r,'@kybird/llm-wiki','lib','find-qmd')).findQmd())"`
— 출력된 경로 밑의 package.json 버전을 봐라. 의도적 핀은 `QMD_CLI_PATH`.

**node-llama-cpp 고정 함정과 수리 빌드 패치(2026-12-06 실측, 2026-12-13 자동화)**: qmd 2.9.0은 n-l-c를
`"3.22.3"`으로 **정확 고정**(범위 아님)한다. 그 빌드의 win CUDA 가상메모리 풀 예약 결함이
리랭크/임베드를 여유 VRAM에서도 죽이고(`ggml-cuda.cu:111: CUDA error`), 수리는
**n-l-c 3.22.4**(2026-11-25)에 있지만 qmd 릴리스(80~93일 간격)를 기다려야 배포로 온다.

**llm-wiki가 적용한다(0.16.0+).** qmd를 기계마다 건드리는 경로는 자동 갱신 패스 하나뿐이라 수리가
거기서 전달된다. 2026-12-06에 한 기계에 손으로 넣은 `--no-save` 패치는 어느 패키지 매니페스트에도
없어서 git·npm·auto-update 그 어느 채널로도 다른 기기에 가지 못했다 — 남은 것은 이 문서의 수동
레시피였고, 2026-12-13 패치 안 된 다른 기기에서 같은 크래시(하네스 S4 5/10)가 그대로 재현됐다.
**기계 로컬 수리는 채널이 아니고 기록이다.**

- **트리거 둘**: llm-wiki 버전이 바뀐 뒤 도는 자동 반영 패스(기계의 레포가 각자 한 번, qmd 동반
  갱신 뒤) — 그리고 `llm-wiki search`가 CUDA 크래시를 보는 순간(되돌려진 패치).
- **대상**: `findQmd()`가 고른 사본 하나(llm-wiki가 실제로 실행하는 것). 표에 있는 결함 빌드
  (현재 `3.22.3`)만 수리 빌드(`3.22.4`)로 바꾼다 — 다른 버전, 고르지 않는 사본은 손대지 않는다.
  qmd의 package.json·lockfile은 건드리지 않는다(`--no-save`).
- **시작·보고**: 설치는 떨어진 프로세스다(수백 MB의 바이너리 — npm 캐시가 있으면 10초, 없으면
  수 분). 시작 한 줄(`· qmd 리랭커 수리 빌드 패치 시작 — …`)을 찍고 끝난 뒤 첫 명령이 결과를
  보고한다(`패치 완료`, 또는 수동 명령을 담은 `패치 실패(…)` — '완료'는 npm의 말이 아니라 해석
  버전으로 확인한다). 설치가 끝나기 전의 명령은 아무것도 보고하지 않는다.
- **설치 시점 = 그 명령의 qmd가 전부 끝난 뒤**(2026-12-13 실측): qmd를 직접 돌리는 명령
  (`search`·`compile index`)은 패스가 패치를 미뤄두었다가 자기 작업이 끝나야 건다. 패스에서 바로
  띄우면 같은 명령의 qmd가 npm의 패키지 교체를 정통으로 친다 — 갱신 뒤 첫 명령이 `search`인
  기기에서 `Cannot find module …@node-llama-cpp/win-x64-cuda`·`Failed to build llama.cpp`
  스택 30여 줄과 시맨틱 결과 0으로 끝났고, CUDA 시그니처가 아니라서 재시도도 설명 줄도 없었다.
- **검색 출력**: 첫 패치가 대기 중인 `search`는 처음부터 Vulkan으로 돈다(크래시 추적 없이 결과).
  그 밖에 CUDA 크래시를 보면 맞은 수집을 Vulkan으로 재시도해 결과를 내고, 이전 시도에서 1시간
  안이면(설치 진행 중·방금 실패) `수리 빌드 패치는 방금 시도됐다(…)` 한 줄을 낸다.
- **실패·되돌림**: 실패는 1시간 뒤 재시도한다(기계 단위 스탬프
  `~/.llm-wiki/auto-update/qmd-nlc-patch.attempted`). 되돌려짐(레포 `npm install`/`npm ci`, qmd
  재설치 — 동반 갱신 포함)은 다음 qmd 명령(`search`·`compile`)이 크래시를 기다리지 않고 다시
  건다(NVIDIA 기기), 크래시를 봤으면 GPU 확인 없이 건다.
- **옵트아웃**: 자동 갱신과 같다(`"autoUpdate": false`, `LLM_WIKI_NO_AUTO_UPDATE=1`). CUDA가 없는
  Windows 기기(NVIDIA GPU 없음)에서는 예방 트리거가 건너뛴다 — 이 결함을 만나지 않으니까.

손으로 적용할 때(자동 적용이 실패 줄을 낼 때) — qmd 사본 **각각의 디렉터리 안에서** 3.22.4를 심는다:

```bash
# ① llm-wiki가 실행하는 사본(보통 이것)
cd "$(npm root -g)/@tobilu/qmd" && npm i node-llama-cpp@3.22.4 --no-save
# ② 그 레포의 사본을 실행할 때(llm-wiki 레포 안에서 실행하는 경우)
cd <레포>/node_modules/@tobilu/qmd && npm i node-llama-cpp@3.22.4 --no-save
```

- **주의**: 레포 **루트**에서 top-level로 `--no-save` 심으면 npm이 qmd의 고정 사양을
  지키려 qmd 밑에 3.22.3 중첩을 새로 심고 해석도 그쪽이 된다(우회됨) — 반드시 qmd
  디렉터리 안에서 설치할 것.
- **되돌려짐**: 레포 `npm install`/`npm ci`, qmd 재설치(`npm i -g @tobilu/qmd`,
  auto-update 동반갱신 포함) 시 3.22.3으로 돌아간다 — 0.16.0+에서는 다음 검색의 크래시가
  패치를 다시 건다. 크래시 재발 시 버전 확인:
  `node -p "require('<qmd경로>/node_modules/node-llama-cpp/package.json').version"`
- qmd 차기 릴리스가 n-l-c ≥3.22.4를 실으면 이 패치는 불필요해진다 — 동반 갱신이 그 qmd를
  끌어오고 패치 표에 해당하는 빌드가 남지 않아 저절로 소멸한다.
- 수리 확인 증표: 3.22.4 첫 리랭크 때 stderr에
  `[node-llama-cpp] CUDA pool[0]: reserved 16.00 GiB of virtual memory instead of 32.00 GiB`.
- 임시 우회(패치 전 한 실행): `QMD_LLAMA_GPU=vulkan`. llm-wiki의 search 경로는 자동
  vulkan 강하(lib/wiki-search.js, efe4c14)가 회수한다.
- **재현 주의**: 같은 질의의 반복은 리랭크 캐시로 가짜 무크래시를 낸다(`Reranking N
  chunks... (1ms)`) — 재현·검증은 질의마다 고유하게.

## Variable name reminder

Use **`QMD_LLAMA_GPU`** to force CPU. Do **not** use `NODE_LLAMA_CPP_GPU` — it is read by nothing in the qmd codebase and has no effect.

## node-llama-cpp v3.x prebuilt binary resolution

node-llama-cpp v3.x ships prebuilt binaries as npm `optionalDependencies`. `getLlama({build: "autoAttempt"})` priority:

1. **Prebuilt binary load** — `node_modules/@node-llama-cpp/<platform>/bins/.../llama-addon.node`. No MSBuild needed; only matching CUDA runtime DLLs required.
2. **Source build** (CMake/MSBuild) — reached only if (1) fails.
3. **Other backend fallback** (Vulkan, CPU).

**Most common real-world failure**: multiple CUDA versions coexisting → prebuilt DLL conflict. Example: CUDA 11.8 + 13.x coexist → `win-x64-cuda` prebuilt fails to load → falls to source build → exposes `.targets` problems.

**Fix (restore prebuilt path)**: keep only one CUDA version installed. Then prebuilt loads cleanly and source build is never attempted.

## Required CUDA version for prebuilt binaries

The prebuilt ggml-cuda DLL imports a specific `cublas64_XX.dll`. Check which one your installed prebuilt expects:

```powershell
$dll = "node_modules\@node-llama-cpp\win-x64-cuda\bins\win-x64-cuda\ggml-cuda.dll"
$bytes = [System.IO.File]::ReadAllBytes($dll)
$ascii = [System.Text.Encoding]::ASCII.GetString($bytes)
[regex]::Matches($ascii, "cublas64_\w+\.dll") | ForEach-Object { $_.Value } | Sort-Object -Unique
# cublas64_13.dll → CUDA 13.x required
# cublas64_12.dll → CUDA 12.x required
```

Install the matching CUDA Toolkit. The NVIDIA driver's `nvidia-smi` "CUDA Version" shows the max runtime the driver supports natively; if the Toolkit exceeds it, Forward Compatibility kicks in and some prebuilts break there too.

## MSVC / CUDA Toolkit version matrix

MSVC's `yvals_core.h` static assertion enforces a minimum CUDA version at compile time:

| MSVC version | Required CUDA minimum |
|---|---|
| 14.39 and below | CUDA 11.x allowed |
| 14.40–14.43 | CUDA 12.0+ recommended |
| **14.44+** | **CUDA 12.4+ required** |

VS 2022 auto-updates push MSVC forward, so if you don't upgrade CUDA Toolkit alongside it, build-time compatibility violations occur. **Unrelated to GPU hardware/driver state.**

## VS BuildCustomizations (.targets) conflict

> If CUDA Toolkit is upgraded but the build still invokes an old `nvcc.exe`, suspect this.

**Symptom**: After installing CUDA 13.x, CMake logs `Found CUDAToolkit: ...v13.3` correctly, but MSBuild still calls `v11.8\bin\nvcc.exe` during compilation → same `error STL1002`.

**Root cause**: stale CUDA `.targets` files in VS 2022 BuildCustomizations:

```
C:\Program Files\Microsoft Visual Studio\2022\<Edition>\MSBuild\Microsoft\VC\v170\BuildCustomizations\
├── CUDA 11.8.props   ← stale
├── CUDA 11.8.targets ← stale (hardcodes old nvcc path)
└── CUDA 11.8.xml     ← stale
```

MSBuild loads `.targets` regardless of CMake's CUDA detection. Environment variables (`CUDACXX`, `CMAKE_CUDA_COMPILER`, `CUDA_PATH`) cannot override it.

**Trigger**: unchecking "Visual Studio Integration" during CUDA Toolkit upgrade leaves the old `.targets` in place.

**Fix** (admin PowerShell):

```powershell
$dir = "C:\Program Files\Microsoft Visual Studio\2022\<Edition>\MSBuild\Microsoft\VC\v170\BuildCustomizations"
Remove-Item "$dir\CUDA 11.8.props" -Force
Remove-Item "$dir\CUDA 11.8.targets" -Force
Remove-Item "$dir\CUDA 11.8.xml" -Force
```

Or: Control Panel → uninstall "NVIDIA CUDA Visual Studio Integration 11.8".

Removing `.targets` does **not** delete the CUDA 11.8 toolkit itself — other projects can still use the v11.8 path explicitly. Side-by-side coexistence is preserved.

## Detection priority

1. Look for `falling back to using Vulkan` in `compile index` output → prebuilt DLL conflict (stage 1 failed).
2. Check for `error STL1002` or `expected CUDA 12.4 or newer` in the same output → MSVC/CUDA mismatch.
3. Compare `nvcc --version` against the VS 2022 MSVC version (`cl.exe` 19.44+ needs CUDA 12.4+).
4. Final result `✓ Done!` means embedding succeeded (functionally OK, only performance degraded).

## 다른 기기 진단 체크리스트 (2026-10-13 사용자 정리 — 드라이버 교체 전에)

에러 **메시지**가 모드를 가린다 — 순서대로 짝지어라:

1. `falling back to using Vulkan` / 로드 시 크래시 → **prebuilt DLL 충돌(최빈원인)**.
   prebuilt가 기대하는 cublas 버전 확인:
   `grep -aoE 'cublas64_[0-9]+\.dll' <qmd>/node_modules/@node-llama-cpp/win-x64-cuda/bins/win-x64-cuda/ggml-cuda.dll`
   → 그 버전의 **런타임 DLL**을 가진 툴킷 하나를 PATH 선두에. 런타임 DLL을 가진 CUDA가 2개 이상이면 그것부터 정리한다 — nvcc 등 툴킷 잔재만 있는 공존은 prebuilt 경로에 무하다(2026-10-13 실측).
2. `STL1002` / `expected CUDA 12.4+` → MSVC(cl 19.44+)↔툴킷 불일치. **빌드타임** 문제라 드라이버와 무관.
3. 런타임 `CUDA error: out of memory`(여유 VRAM에서도) → **n-l-c 3.22.3의 win CUDA 가상메모리 풀 결함**(2026-12-06 확정) — 수리는 n-l-c 3.22.4이고 llm-wiki 자동 갱신(0.16.0+)이 **위의 수리 빌드 패치**를 건다: 크래시를 본 검색이 시작 줄을 찍고 다음 명령이 결과를 보고한다. 실패 줄이 나오면 그 수동 명령으로. 계속 재발하면 먼저 실제 로드되는 n-l-c 버전부터 확인(패치가 `npm install`·qmd 재설치로 되돌아갔는지). 그림자(실행되는 qmd 사본) 확인은 그 다음. 그 실행만 급히 피하려면 `QMD_LLAMA_GPU=vulkan`(`false`는 CPU 리랭크 ~650s/21청크라 120s 타임아웃 초과 — 직접 qmd CLI에만). llm-wiki의 search 경로는 자동 vulkan 강하(lib/wiki-search.js, efe4c14)가 회수한다.
4. `nvidia-smi`의 "CUDA Version"은 드라이버가 지원하는 **최대 런타임** — 설치한 툴킷/런타임이 이것을 초과하면 안 된다.

## Anti-patterns (do not do)

- ❌ `NODE_LLAMA_CPP_GPU=false` — read by nothing; ineffective.
- ❌ "GPU failed so force CPU" for a **build-time** compiler mismatch — runtime env var can't fix a compile error.
- ❌ "Leave Vulkan fallback, it works" — ~16× slower than GPU; costly if you compile frequently.
- ❌ "CUDA 11.8 is stable, keep it" — VS 2022 auto-update forces MSVC up, making 11.8 unsustainable.
