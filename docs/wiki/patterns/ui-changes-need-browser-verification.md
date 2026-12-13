---
title: ui-changes-need-browser-verification
description: 임베디드 페이지 JS의 런타임 오류는 노드 테스트가 못 잡는다 — UI를 손대는 커밋의 게이트는 브라우저 실측이다.
status: active
version_context: "llm-wiki monitor(임베디드 HTML+JS), Node --test"
tags: [testing, ui, pattern]
aliases: [페이지 JS 테스트 공백, 브라우저 실측, 클라이언트 JS 검증, client JS]
created: 2026-09-16
confidence: 5
---
# ui-changes-need-browser-verification

> 서버가 내주는 페이지(임베디드 HTML+JS)를 고치면 노드 테스트는 서버 API와 페이지
> **문자열**까지만 검증한다 — 페이지 JS의 런타임 오류는 브라우저에서만 잡힌다.

## The Rule

페이지 JS를 바꾸는 커밋의 완료 근거는 브라우저 실측이다: (1) 실제 브라우저에서
로드 (2) 렌더 결과 확인 — DOM 스냅샷·클릭·Esc 등 상호작용까지 (3) 이상 시
요약 줄이 아닌 콘솔 원문 확인. 노드 테스트 통과는 게이트가 아니다.

## Why it works

페이지 스크립트는 서버 입장에선 문자열이라 문법 오류조차 서버 기동을 막지
않는다. 런타임 오류는 더 교묘하다 — 폴링 tick의 catch가 "연결 끊김"으로
뭉뚱그려 **서버 결함으로 위장**한다. 실측 사고: sed 일괄 치환이 종결 컬럼 맵
변수 `t`를 `c`로 바꿔 `c is not defined` ReferenceError가 났는데, 노드 테스트는
55/55 통과(페이지 문자열 골격만 검증), 브라우저(IAB) 실측이 요약 줄 이상으로
30초 안에 포착했다.

## Trade-offs

- 브라우저 실측은 사람/에이전트 손이 든다 ↔ 페이지 회귀를 사용자가 직접 발견하는
  비용. headless 자동화 배관은 아직 금지(작업 원칙 1 "배관을 먼저 깔지 마라") —
  실측 루틴이 무거워지는 시점에 다시 판단한다.
- 짝 규칙: 일괄 치환(sed)은 스코프를 모른다 — 동일 패턴처럼 보이는 네 곳 중 하나가
  다른 파라미터 이름을 쓰는 사고. 치환 후엔 변경 라인 전체를 눈으로 확인한다.

## Anti-Pattern

노드 테스트에 페이지 문자열 포함 여부(`page.includes('modal-title')`)만 확인하고
끝내기 — 골격은 있어도 그 안의 JS가 죽어 있는 걸 못 본다.

## Related

- [[agent-cli-contract]] — 오류가 다른 계층의 결함으로 위장하는 계열
- [[destructuring-live-getters]] — "테스트가 통과했다"가 증거가 아닌 경우
- [[kill-the-tree-not-the-wrapper]] — 옛 서버가 옛 페이지를 계속 줄 때 이 규칙과 겹침

## 추가 규칙 — 임베디드 클라이언트 스크립트엔 백틱 금지 (2026-10-15)

서버 파일 안 큰 템플릿 리터럴에 내장된 클라이언트 JS(예: `lib/kanban-monitor.js`)를 수정할 때 백틱을 넣으면 외부 리터럴이 거기서 닫혀 `SyntaxError: Unexpected identifier` — **bin이 로드 단계에서 죽는다**. 신호: 관련 없어 보이는 테스트 다수 동시 실패 = 로드 실패로 읽는다. 내장 스크립트에는 문자열 연결만 쓴다(실측: 한 줄 교체로 12개 테스트 동시 적화 → 연결로 즉시 133/133 복구).

## 추가 규칙 — 서버 페이지 검증 함정 3종 (2026-11-23)

"기능은 정상이라 결함이 숨는" 계열이다. (1) monitor 페이지는 백틱 템플릿 리터럴 안에 살아
있어서 주석에든 문자열에든 리터럴 `\u0000` 텍스트를 쓰면 렌더링 순간 **진짜 NUL 바이트가
페이지에 실린다** — 소스 파일엔 NUL이 없어 Edit 도구·node --check·구문 게이트(new Function)가
전부 통과했다. 페이지 검증은 눈이 아니라 `renderMonitorPage().includes('\x00')`처럼 산물
바이트를 직접 검사할 것. (2) IAB 웹뷰 엔진은 `display:-webkit-box`를 계산값에서 flow-root로
흘려보내 `-webkit-line-clamp`가 조용히 무효다 — max-height 폴백 필수. (3) monitor 서버는 require
시점 템플릿을 캐시한다 — 골격·CSS를 고친 뒤에는 브라우저 reload가 아니라 **서버 재시작**(1차
실측 "클램프 안 됨"은 코드가 아니라 캐시 탓). Playwright locator click이 액션어빌리티 대기에서
타임아웃 나면 `evaluate("el.click()")` 프로그램 클릭으로 논리 검증.

같은 축의 넷째 함정(2026-11-28) — **bin의 사용법 문자열**: `printUsage()`의 큰 템플릿 리터럴에
인라인 코드 백틱을 넣으면 리터럴이 거기서 닫혀 **모든 명령**이 로드 단계에서 죽는다:
```
SyntaxError: missing ) after argument list
```
사용법 문자열을 고칠 때마다 `node --check bin/llm-wiki.js`를 게이트로 돌린다(클라이언트
스크립트와 달리 이쪽은 로드 전에 잡힌다).

다섯째 함정(2026-12-13) — **떨어진 프로세스용 인라인 스크립트**: `node -e`에 넘기는 스크립트를
문자열 배열로 조립하면(자기 갱신·리랭커 패치의 설치 스크립트) 같은 종류의 구문 오류가
**아무에게도 보이지 않게** 죽는다 — stdio가 `ignore`인 떨어진 프로세스라 `node --check` 대상도
아니고 결과 파일만 남는다(없으면 "아무 일도 없음"). 조립을 함수로 분리해 **join 뒤 문자열을**
`vm.Script`로 구문 검사하고, 명령을 환경변수로 받는 스크립트는 무해한 명령으로 진짜 실행해
결과 파일 계약까지 본다. 같은 날 눈으로 리터럴을 읽고 "닫는 괄호가 하나 더 있다"고 보고했다가
틀렸다 — 문자열 조립 코드는 눈으로 판독하는 대상이 아니라 조립본을 실행해 증명하는 대상이다.

## Grounding (References)

- Git Context: `hash:fac5062` (수습 포함 커밋)
- Evidence: doc/raw/2026-09-16.md Case 5 — 페이지 요약 줄 `연결 끊김 — 서버가 죽었거나 보드를 읽을 수 없다 (c is not defined)`, 실제 ReferenceError `c is not defined`
- [[2026-11-23]] Case 2 — 템플릿 리터럴 `\u0000`이 NUL 바이트로 실림·IAB가 -webkit-box를 flow-root로·require 시점 캐시 (`hash:b21b498`)
- [[2026-11-28]] Case 7 — bin 사용법 문자열의 백틱이 템플릿을 닫아 명령 전체가 죽음 (`hash:ac118d8`)
- [[2026-10-15]] Case 2 — 임베디드 스크립트 백틱 → 외부 템플릿 조기 종료, bin 로드 사망(lib/kanban-monitor.js:607, 문자열 연결 수습 133/133)
- [[2026-12-13]] Case 5 — 떨어진 인라인 스크립트의 조립본 구문 검사, 눈 판독 오탐 (`hash:951e348`)
