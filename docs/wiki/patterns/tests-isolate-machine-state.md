---
status: active
version_context: "llm-wiki 테스트 스위트 (node --test, spawn 기반)"
tags: [testing, pattern]
aliases: [LLM_WIKI_STATE_DIR 밀폐, 등록부 오염, 테스트 state 격리, recordProject 오염]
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
- 테스트 도우미의 결함이 제품 결함처럼 보일 수 있다 — 치환 문자열에 닫는 중괄자가 하나 더
  들어가 활동 로그 줄이 깨진 JSON이 되자 파서가 그 줄을 버려 "활동 없음"으로 판정됐다. 실패
  출력에 **입력 파일의 실제 내용**을 찍고 나서 원인을 추측할 것.

## Grounding (References)

- [[2026-10-03]] — 등록부 오염 재발(위 본문)
- [[2026-11-28]] Case 8·9 — 분 경계 흔들림, cwd 격리(`hash:ac118d8`·`hash:88291ee`)
