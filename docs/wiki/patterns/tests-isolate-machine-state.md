---
status: active
version_context: "llm-wiki 테스트 스위트 (node --test, spawn 기반)"
tags: [testing, pattern]
aliases: [LLM_WIKI_STATE_DIR 밀폐, 등록부 오염, 테스트 state 격리, recordProject 오염, 전제 되돌려 검증, 산출물 리허설, preload 끝단 테스트]
created: 2026-10-03
confidence: 5
---
# tests-isolate-machine-state

llm-wiki 명령을 spawn하는 테스트는 반드시 `LLM_WIKI_STATE_DIR`을 임시 디렉터리로 밀폐한다 —
안 그러면 board·monitor류 명령이 실제 기계 상태(`~/.llm-wiki/projects.json` 등록부,
`~/.llm-wiki/auto-update/` 스탬프)에 temp 프로젝트를 기록한다.

## The Rule

```js
const STATE = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-<suite>-state-'));
function run(args, cwd) {
  return spawnSync(process.execPath, [BIN, ...args], {
    cwd, encoding: 'utf8',
    env: { ...process.env, LLM_WIKI_STATE_DIR: STATE },
  });
}
test.after(() => { try { fs.rmSync(STATE, { recursive: true, force: true }); } catch {} });
```

- spawn으로 도는 모든 llm-wiki 명령(board·search·monitor·pick…)에 적용 — recordProject는
  auto-update와 monitor 시작이 매번 부른다.
- 임시 docRoot 실험도 같은 규칙(LLM_WIKI_STATE_DIR 밀폐) — 레포 안 .agents 사본 회귀와는 별개 축.
- 테스트 파일을 **새로 만들 때** 이 규칙을 스스로 적용해야 한다 — 기존 파일들은 지키고 있어도
  전파되지 않는다(2026-10-03 재발이 정확히 이 경로).

## Why it works

오염은 조용하다 — 테스트는 통과하고 콘솔 출력도 멀쩡한데, 플릿(`monitor --all`)을 열어봐야
죽은 temp 보드 타일로 보인다. 통과 개수로는 잡히지 않는 유형이라 관례의 문서화가 유일한 예방.

## Trade-offs

- 밀폐하면 스탬프·등록부가 매 런 새로 시작 — auto-update 테스트처럼 스탬프 상태를 다루는
  테스트는 오히려 이 밀폐가 전제다. 비용 없음.

## Anti-Pattern

- "임시 레포니까 state도 자연히 분리되겠지" — state는 cwd가 아니라 홈 디렉터리에 산다.
- 오염 발견을 "지웠다"로만 끝내기 — 격리 추가가 수습의 본체다(2026-09-19 사고의 재발 원인).

## Related

- [[npm-scoped-publishing]] — 같은 "~/.npmrc·~/.llm-wiki는 기계 상태" 인식
- [[probing-side-effect-commands]] — 무해해 보이는 호출의 부작용
- [[test-manifest-swallows-new-tests]] — 새 테스트 파일의 두 번째 함정(첫째는 목록 편입)

## 추가 규칙 — cwd와 시각도 테스트의 입력이다 (2026-11-28)

- **cwd**: 명령이 cwd에서 기계 상태를 읽는다면(`git status` 등) spawn에 `cwd`를 임시 폴더로
  준다. 상속된 cwd = 실제 레포 → 작업 트리의 미커밋 변경이 테스트 입력이 된다. `LLM_WIKI_STATE_DIR`
  밀폐는 홈 디렉터리 상태만 막는다 — git 상태는 cwd의 속성이다(llm-wiki watchdog의 추적 파일
  생존 신호가 이것을 드러냈다). 신호를 켜는 테스트만 임시 git 저장소를 만든다.
- **시각**: 분 단위로 자른 시각(`localIso`는 초를 버린다)을 비교하는 단언은 분 경계에서 1씩
  어긋난다(남은 분 60↔59, 만료 분 120↔121). 단독 실행은 통과하고 병렬 전체 실행에서만 — 그것도
  매번 다른 테스트에서 — 실패한다. `(59|60)`처럼 경계 ±1을 허용할 것.
- **환경 변수**(2026-12-13): `LLM_WIKI_NO_AUTO_UPDATE=1`이 설정된 셸에서 `npm test`는 패스
  테스트 18건을 실패한다 — `maybeAutoUpdate`가 그 변수를 보고 조기 반환하는데 테스트들은
  지우지 않는다(수리는 보드 카드). 패스 테스트는 자기 전제(옵트아웃 꺼짐)를 스스로 지켜야
  한다. 그리고 한 셸에서 `export`한 값은 다음 명령이 물려받는다 — 일회성 옵트아웃은
  명령 앞 접두로. 코드와 무관한 변경 뒤의 대량 실패는 셸부터 본다(`env | grep`).
- 테스트 도우미의 결함이 제품 결함처럼 보일 수 있다 — 치환 문자열에 닫는 중괄자가 하나 더
  들어가 활동 로그 줄이 깨진 JSON이 되자 파서가 그 줄을 버려 "활동 없음"으로 판정됐다. 실패
  출력에 **입력 파일의 실제 내용**을 찍고 나서 원인을 추측할 것.

## 추가 규칙 — 설치를 부르는 결합부는 자식 프로세스에서 spawn을 막고 홈도 임시로 (2026-12-13)

`LLM_WIKI_STATE_DIR` 게이트가 뚫리면(게이트 하나 빠뜨린 실수만으로) 테스트가 **진짜 `npm i`**를
쏜다 — qmd 동반 갱신·자기 갱신·리랭커 패치처럼 글로벌 설치를 시작하는 결합부는 격리 한 겹으론
부족하다. 결합부의 배선을 검증하려면 격리를 **끈 상태**에서 돌아야 하므로 둘을 함께 한다.

```js
// 자식 프로세스(runner) — require보다 먼저 가로챈다: 모듈이 로드 시점에 spawn을 구조 분해한다.
const cp = require('child_process');
global.__spawns = [];
cp.spawn = (cmd, args, opts) => { global.__spawns.push({ cmd, opts }); return { on() {}, unref() {} }; };
const autoUpdate = require(path.join(PKG_ROOT, 'lib', 'auto-update'));
```
- 부모는 `USERPROFILE`·`HOME`도 임시 폴더로 바꿔 자식을 띄운다 — `os.homedir()`가 그것을
  읽으므로 스탬프·결과 파일이 진짜 홈에 남을 일이 원천 차단된다. 자식이 돌려준 홈 경로가
  임시인지 단언한다(옵트아웃·격리 케이스는 spawn 없음 + 스탬프 없음까지).
- qmdDir 없는 호출은 이 기계의 진짜 qmd를 보게 돼 실행 환경에 좌우된다 — 테스트엔 항상
  가짜 사본을 넘긴다.
- 떨어진 인라인 스크립트는 **조립본을** 검사한다: join 뒤 문자열을 `vm.Script`로 구문 검사하고,
  명령을 환경변수로 받는 스크립트는 무해한 명령으로 진짜 실행해 결과 파일 계약까지 본다
  ([[ui-changes-need-browser-verification]]의 다섯째 함정).

## 추가 규칙 — 수리 검증은 전제를 되돌려서, 끝단 경로는 preload로 (2026-12-13)

- **수리된 기계에서는 수리가 켜지는 경로를 볼 수 없다.** 패치된 qmd 사본에서는 패치 트리거가
  영원히 "대상 없음"이다. 전제를 되돌린다(전역 qmd 사본에서 `npm i node-llama-cpp@3.22.3
  --no-save` — npm 캐시가 있으면 10초) — 단위·배선 테스트 250/250과 범프까지 마친 뒤에도
  이 리허설이 첫 검색의 치명적 결함을 찾아냈다([[detached-work-waits-for-owner]]). 도구:
  `scripts/qmd-cuda-repro/rehearsal-fresh-device.js`(포장 산출물 shim으로 첫 명령을 돌리고
  떨어진 설치 결과·다음 명령의 보고까지 채집 — 머신 상태 부작용은 스크립트 머리말).
- **리허설은 소비자가 쓰는 산출물로**: `npm pack` → 임시 prefix에 `npm install -g` → 그
  shim(`llm-wiki.cmd`)을 **진짜 홈·진짜 qmd·진짜 떨어진 설치**로. 진짜 상태를 쓰는 순간
  `LLM_WIKI_STATE_DIR` 밀폐는 쓸 수 없다(그 게이트가 패치·자기 갱신 자체를 끈다) — 대신
  ① 시도 스탬프를 미리 적어 두었다가 되돌리고 ② 리허설이 남긴 질의 로그 줄은 복원한다.
- **명령의 첫 사용자 경로를 고를 것**: AGENTS.md의 세션 의식은 `search`가 첫 명령이다 —
  "패스 뒤에 qmd를 돌리는" 경로가 바로 그것이었다.
- **bin 자체를 띄우는 배선 테스트**: `node -r <preload> bin/llm-wiki.js …` — require보다 먼저
  `child_process.spawn`(설치)과 `spawnSync('nvidia-smi')`(GPU 게이트 — 실행 환경에 기대지
  않게)만 가로채고, 자식 stub qmd와 spawn이 같은 추적 파일에 순서를 남긴다. 순서를
  `deepEqual`로 묶으면(끝단 테스트에서 `QMD vulkan ×2 → SPAWN`) 원칙이 어긋날 때 정확히
  그 순서가 뒤집힌다(변이 확인: `SPAWN → QMD cuda → QMD vulkan`). 네트워크 호출은 스탬프
  (qmd·자기 갱신)를 미리 적어 막는다.
- 교훈 일반화: "통과한 테스트"가 지키는 것은 **테스트가 세운 전제**까지다 — 전제를 그대로
  둔 채 통과 수를 늘리는 것과 전제를 무너뜨려 보는 것은 다른 검증이다.

## Grounding (References)

- [[2026-10-03]] — 등록부 오염 재발(위 본문)
- [[2026-11-28]] Case 8·9 — 분 경계 흔들림, cwd 격리(`hash:ac118d8`·`hash:88291ee`)
- [[2026-12-13]] Case 4·5 — spawn 가로채기·임시 홈·조립본 구문 검사 (`hash:951e348`)
- [[2026-12-13]] Case 6 — 전제 되돌려 산출물로 리허설(첫 검색 결함 발견), preload 끝단 테스트 (`hash:bf014fa`)
- [[2026-12-13]] Case 7 — 셸에 남은 `LLM_WIKI_NO_AUTO_UPDATE=1`이 패스 테스트 18건을 죽였다 (`hash:b5d2e66`)
