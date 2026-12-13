// kanban 명령 계층 — 카드 쓰기는 전부 이 모듈의 CLI 경로로만 일어난다.
// 사람은 카드를 읽기만 하고, 에이전트는 이 명령들로만 고친다 (개선계획 §3.2).
// 서브커맨드:
//   card new "<제목>" [--goal …] [--ac … …] [--depends a,b] [--not-before YYYY-MM-DD]
//                     [--kind milestone] [--milestone "<마일스톤 제목>"]
//   card show <제목>
//   card edit <제목> [--goal …] [--plan …] [--ac … …] [--add-ac …] [--check-ac 1,2]
//                     [--note …] [--renew-claim] [--depends a,b] [--add-depends a,b]
//                     [--remove-depends a,b] [--milestone "<마일스톤 제목>"]
//   pick [--claim 이름] [--card 제목]        원자적 집기 (락 안에서)
//   handoff <제목> --question "…"             review로 park + 클레임 반납
//   done <제목> --result "…"                  완료 — Result 없으면 거부
//   supersede <제목> --by a,b                 대체 — 부모는 superseded/로 소멸
//   abandon <제목> --reason "…"               폐기 — 사유 없으면 거부
//   verdict <제목> --outcome adopted|rejected|superseded --why "…"
//                                            종결 카드 사후 판정 — 상태 불변·append-only
//   board                                     유도 뷰 (컬럼/WIP/대기/만료 클레임) — 플래그 없음
// card new/edit은 모르는 플래그·값 없는 플래그·바꿀 것 없는 호출을 실패로 끝낸다 —
// no-op을 성공으로 보고하면 에이전트가 다음 단계를 거짓 전제 위에 세운다.
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const { findDocRoot, loadConfig } = require('./find-doc-root');
const kanban = require('./kanban');
const overnight = require('./overnight');
const { localToday } = require('./local-today');

// ── 공용 ────────────────────────────────────────────────────────────────

function parseArgs(rest) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg.startsWith('--')) {
      let key; let value;
      const eq = arg.indexOf('=');
      if (eq !== -1) {
        key = arg.slice(2, eq);
        value = arg.slice(eq + 1);
      } else {
        key = arg.slice(2);
        // 다음 토큰이 또 플래그면 값을 삼키지 않는다 — `done --result --yes`가
        // result='--yes'로 기록되던 결함(2026-09-09 리뷰 5-2). 값 자체가 --로
        // 시작해야 하면 `--result=--x` 등호 형식으로 쓴다.
        if (rest[i + 1] !== undefined && !rest[i + 1].startsWith('--')) {
          value = rest[i + 1];
          i++;
        } else {
          value = true; // 값 없는 플래그 — 필수 문자열 플래그에 이 값이 오면 거부된다.
        }
      }
      // 같은 플래그 반복(--ac a --ac b)은 배열로 누적.
      if (flags[key] !== undefined) {
        flags[key] = [].concat(flags[key], value);
      } else {
        flags[key] = value;
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

function asArray(v) {
  return v === undefined ? [] : [].concat(v);
}

// 필수 문자열 플래그 검증 — 값 없는 `--result` 등은 parseArgs가 true를 심는다.
// 그대로 쓰면 기록에 문자열 'true'가 남는다(2026-09-09 리뷰 5-2). 문자열만 통과.
function flagString(v) {
  return typeof v === 'string' && v.trim() ? v : undefined;
}

// 선택 문자열 플래그 — 배열 원소 중 문자열만 (값 없는 반복 플래그의 true 제거).
function stringArray(v) {
  return asArray(v).filter(s => typeof s === 'string');
}

// 플래그 명세 검증 (card new/edit 공용) — 모르는 플래그와 값 없는 필수 플래그를
// 조용히 삼키면 no-op이 성공으로 보고된다(2026-09-10 접수 결함 A). 주 사용자는
// 종료 코드와 출력으로만 결과를 판단하는 에이전트다 — 오타 하나가 조용한 성공이
// 되면 다음 단계가 "걸렸다"를 전제로 진행된다.
// spec: { 이름: 'string' | 'flag' } — 'string'은 값 필수(반복 허용), 'flag'는 값 없는 스위치.
function validateFlags(flags, spec) {
  const unknown = Object.keys(flags).filter(k => !(k in spec));
  if (unknown.length) {
    fail(`모르는 플래그: ${unknown.map(k => `--${k}`).join(', ')} — 쓸 수 있는 플래그: ${Object.keys(spec).map(k => `--${k}`).join(', ')}`);
  }
  for (const key of Object.keys(spec)) {
    if (spec[key] !== 'string' || flags[key] === undefined) continue;
    if ([].concat(flags[key]).some(v => typeof v !== 'string' || !String(v).trim())) {
      fail(`--${key} 에 값이 없다 — \`--${key} "<값>"\` 또는 \`--${key}=값\` 형태로 줘야 한다.`);
    }
  }
}

// 쉼표 목록 플래그("--depends a,b" → [a, b]) — validateFlags가 값 있음을 보증한다.
function csvList(v) {
  return stringArray(v).flatMap(s => String(s).split(',')).map(s => s.trim()).filter(Boolean);
}

// 로컬 타임존 ISO (분 단위) — 2026-08-29T23:14+09:00 형태. 클레임 만료 판정은
// Date.parse가 오프셋을 이해하므로 이 형태로 충분하다.
function localIso(date = new Date()) {
  const pad = n => String(n).padStart(2, '0');
  const offsetMin = -date.getTimezoneOffset();
  const sign = offsetMin >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMin);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

function fail(message) {
  console.error(`✗ ${message}`);
  process.exit(1);
}

// 보드가 스캐폴드돼 있어야 한다 — 없으면 init으로 안내. 에러는 실제 탐색 루트와
// LLM_WIKI_ROOT 값을 함께 보고한다 — 오버라이드가 다른 곳을 보고 있었다는 단서.
function requireBoardAt(docRoot) {
  const paths = kanban.kanbanPaths(docRoot);
  if (!fs.existsSync(paths.kanbanDir)) {
    fail(`docs/kanban/ 이 없다 (${paths.kanbanDir}${process.env.LLM_WIKI_ROOT ? ` — LLM_WIKI_ROOT=${process.env.LLM_WIKI_ROOT}` : ''}). 먼저 \`llm-wiki init\`을 실행하라.`);
  }
  return { docRoot, paths, config: kanban.loadConfig(paths) };
}

function requireBoard() {
  return requireBoardAt(findDocRoot());
}

function nowIso() { return localIso(); }

// ── depends_on 검증 (card new/edit 공용) ──────────────────────────────────
// 의존성은 보통 카드를 만들 때가 아니라 계획하다가 알게 된다 — card new 때만 걸 수
// 있으면 선행 카드가 늦게 생기는 정상 흐름을 기록할 길이 없다(2026-09-10 결함 B).
// 여기는 쓰는 규칙만 정한다 — pick이 읽는 규칙(resolved 판정)은 바꾸지 않는다.

// start에서 target까지 depends_on 간선을 따라 닿는 경로 — 순환 보고용. 없으면 null.
function depCyclePath(graph, start, target) {
  const seen = new Set();
  const walk = (node, trail) => {
    if (node === target) return trail;
    if (seen.has(node)) return null;
    seen.add(node);
    for (const next of graph.get(node) || []) {
      const found = walk(next, [...trail, next]);
      if (found) return found;
    }
    return null;
  };
  return walk(start, [start]);
}

// 새로 거는 의존성(deps)만 검증한다 — 이미 있던 것의 제거는 레거시의 끊어진 간선을
// 정리하는 길이어야 한다. 카드는 4폴더를 딱 한 번 로드한다(findCard 1회와 같은
// 비용) — 락 안에서 도니 반복 로드를 피한다.
function validateDepTargets(paths, title, deps) {
  if (deps.includes(title)) {
    fail(`자기 자신을 의존성으로 넣을 수 없다: ${title}`);
  }
  const all = kanban.listAllCards(paths);
  const known = new Set(all.map(c => c.meta.title));
  const missing = deps.filter(d => !known.has(d));
  if (missing.length) {
    fail(`의존성 카드가 없다: ${missing.join(', ')} — 끊어진 의존성은 pick을 영구히 막는다. card new로 먼저 만들어라.`);
  }
  // 순환은 활성(cards/) 카드의 간선으로만 판정한다 — 종결 카드를 의존성으로 넣는 것은
  // 허용되고(pick의 resolved 판정: done/superseded는 이미 해소), 종결 카드 자신의
  // depends_on은 아무도 기다리지 않는 죽은 이력이라 순환을 만들지 않는다.
  const graph = new Map(
    all
      .filter(c => kanban.ACTIVE_STATUSES.includes(c.meta.status))
      .map(c => [c.meta.title, Array.isArray(c.meta.depends_on) ? c.meta.depends_on : []])
  );
  for (const d of deps) {
    const cyc = depCyclePath(graph, d, title);
    if (cyc) fail(`순환 의존성이다: ${[title, ...cyc].join(' → ')} — 순환은 두 카드를 다 영구히 못 집게 만든다.`);
  }
}

// ── card new / show / edit ──────────────────────────────────────────────

const CARD_NEW_FLAGS = { goal: 'string', ac: 'string', depends: 'string', 'not-before': 'string', kind: 'string', milestone: 'string' };
const CARD_EDIT_FLAGS = {
  goal: 'string', plan: 'string',
  ac: 'string', 'add-ac': 'string', 'check-ac': 'string',
  note: 'string', 'renew-claim': 'flag',
  depends: 'string', 'add-depends': 'string', 'remove-depends': 'string',
  milestone: 'string', 'remove-milestone': 'flag',
  'scope-amend': 'string',
  retro: 'string',
};

// 각 명령의 사용법 문자열 — fail(인자 오류)과 bin의 --help 가드가 같은 문자열을
// 쓴다(2026-09-11·12 사고: `pick --help`를 확인하려다 실제로 카드를 집었다). 두
// 군데로 갈라지면 어느 한쪽만 갱신돼 거짓 사용법을 가르치게 된다.
const USAGE = {
  'card new': '사용법: llm-wiki card new "<제목>" [--goal …] [--ac …] [--depends a,b] [--not-before YYYY-MM-DD] [--kind milestone] [--milestone "<마일스톤 제목>"]',
  'card show': '사용법: llm-wiki card show <제목>',
  'card edit': '사용법: llm-wiki card edit <제목> [--goal …] [--plan …] [--ac …] [--add-ac …] [--check-ac 1,2] [--note …] [--renew-claim] [--depends a,b] [--add-depends a,b] [--remove-depends a,b] [--milestone "<마일스톤 제목>" [--scope-amend "<범위 변경 사유>" | --retro "<사후 편입 사유>"]] [--remove-milestone [--retro "<사후 편입 해제 사유>"]]',
  card: '사용법: llm-wiki card <new|show|edit> …',
  handoff: '사용법: llm-wiki handoff <제목> --question "…"',
  done: '사용법: llm-wiki done <제목> --result "…" — Result 없는 완료는 거부한다.',
  supersede: '사용법: llm-wiki supersede <제목> --by 자식1,자식2',
  abandon: '사용법: llm-wiki abandon <제목> --reason "…" — 폐기 사유가 안티패턴의 원재료다.',
  reopen: '사용법: llm-wiki reopen <제목> --why "…" — 되돌림 사유가 기록되지 않으면 QA가 아니다.',
  verdict: '사용법: llm-wiki verdict <제목> --outcome adopted|rejected|superseded --why "…" — 종결 카드의 노선/제품 판정을 상태 불변으로 기록한다(append-only). 활성 카드의 판정은 done --result 에 담는다.',
  resume: '사용법: llm-wiki resume <제목> [--note "…"]',
  unpick: '사용법: llm-wiki unpick <제목> --why "…" — 반납(doing→todo). 사유가 기록되지 않으면 집기 취소 패턴이 아침에 보이지 않는다.',
  board: '사용법: llm-wiki board — 텍스트 유도 뷰(플래그 없음). 하위: board report [--json] 대시보드 · board video 타임랩스',
  monitor: '사용법: llm-wiki monitor [--port <번호>] [--all] — 읽기 전용 실시간 보드 뷰어(127.0.0.1, 기본 4747부터 빈 포트 탐색). --all은 이 머신 전체 프로젝트 집계(플릿)',
  pick: '사용법: llm-wiki pick [--claim <이름>] [--card "<제목>"] — --card 없으면 ordinal 최저를 집는다',
  watchdog: '사용법: llm-wiki watchdog [--pick] [--dir "<제어 폴더>"] | llm-wiki watchdog hold ["사유"] | llm-wiki watchdog release | llm-wiki watchdog register — 판정은 첫 줄 하나다(exit … 멈춤 / work … 루프). 쓸 수 있는 플래그: --pick, --dir',
};

// 카드를 집거나 끝내는 명령의 플래그 명세 — card new/edit과 같은 규칙으로
// validateFlags를 태운다(2026-09-12 사고: 없는 pick --card 플래그가 검증 없이
// 위임 프롬프트에 들어가 무시됐고 다른 카드가 집혔다). spec은 지금 코드가 실제로
// 읽는 플래그만 담는다 — 임의 플래그 추가가 아니라 오타·조용한 no-op 차단이 목적.
const PICK_FLAGS = { claim: 'string', card: 'string' };
const HANDOFF_FLAGS = { question: 'string' };
const DONE_FLAGS = { result: 'string' };
const SUPERSEDE_FLAGS = { by: 'string' };
const ABANDON_FLAGS = { reason: 'string', 'no-raw-log': 'flag' };
const REOPEN_FLAGS = { why: 'string', reason: 'string' };
const RESUME_FLAGS = { note: 'string' };
const UNPICK_FLAGS = { why: 'string' };
const VERDICT_FLAGS = { outcome: 'string', why: 'string' };
const VERDICT_OUTCOMES = ['adopted', 'rejected', 'superseded'];

// ── milestone 검증 (card new/edit 공용) ───────────────────────────────────
// 소속 대상은 존재하고 kind: milestone이어야 하며, 마일스톤 카드 자신은 다른
// 마일스톤에 속할 수 없다(평면 — plan.md 3.8). 검증은 쓰기 전에 — 의존성과 같은
// 규칙(끊어진 소속은 회고 뷰를 영구히 비뚜러뜨린다).
function validateMilestoneTarget(paths, milestoneTitle, selfKind) {
  const target = kanban.findCard(paths, milestoneTitle);
  if (!target) {
    fail(`마일스톤 카드가 없다: ${milestoneTitle} — \`card new "${milestoneTitle}" --kind milestone\` 로 먼저 만들어라.`);
  }
  if (target.meta.kind !== 'milestone') {
    fail(`마일스톤 대상이 마일스톤 카드가 아니다: ${milestoneTitle} — 일반 카드에는 소속을 걸 수 없다.`);
  }
  if (selfKind === 'milestone') {
    fail(`마일스톤 카드는 다른 마일스톤에 속할 수 없다(평면 — plan.md 3.8): ${milestoneTitle}`);
  }
  // 종결 마일스톤은 회고 이력이다 — 산 멤버를 붙이면 "종결된 계획 아래 진행 중
  // 카드"라는 썩은 상태가 되고, 자동 종결도 이미 종결 상태를 못 되돌아본다.
  if (kanban.TERMINAL_FOLDERS.includes(target.meta.status)) {
    fail(`종결된 마일스톤(${target.meta.status})에는 소속을 걸 수 없다: ${milestoneTitle} — 새 마일스톤을 만들거나 reopen으로 되돌려라.`);
  }
}

// ── 무소속 마일스톤 (2026-10-15, plan.md 3.8) ─────────────────────────────
// 예약 제목 '무소속'의 영구 마일스톤(conclusion: never). 모든 카드의 기본 소속 —
// 인터럽트의 착지지점이자 사후 편입 대기열. 종결이 없으므로 제목 재생성 충돌도
// 없다. 반드시 보드 락 안에서 호출한다(card new이 이미 잡고 있다).
const UNASSIGNED_TITLE = '무소속';

function ensureUnassigned(paths) {
  const existing = kanban.findCard(paths, UNASSIGNED_TITLE);
  if (existing) {
    if (kanban.TERMINAL_FOLDERS.includes(existing.meta.status)) {
      fail(`종결된 '${UNASSIGNED_TITLE}' 카드가 있다(${existing.meta.status}): ${existing.filePath} — 무소속은 영구다(conclusion: never). reopen으로 되돌려라.`);
    }
    if (existing.meta.kind !== 'milestone') {
      fail(`'${UNASSIGNED_TITLE}' 제목의 마일스톤 아닌 카드가 있다: ${existing.filePath} — 예약 제목이다. 제목을 바꾸거나 supersede하라.`);
    }
    // 살아있는 무소속인데 종료 규칙 필드가 없다(손으로 만든 경우) — 예약 제목의
    // 의미가 곧 규칙이므로 보정한다. 조용히 넘기지 않고 보고한다.
    if (existing.meta.conclusion !== 'never') {
      const meta = { ...existing.meta, conclusion: 'never' };
      const parsed = { goal: existing.card.goal, ac: existing.card.ac.map(a => ({ ...a })), sections: new Map(existing.card.sections) };
      kanban.writeCard(existing, meta, parsed);
      console.log(`  무소속 카드에 conclusion: never 보정: ${existing.filePath}`);
    }
    return UNASSIGNED_TITLE;
  }
  const msFile = path.join(paths.cardsDir, `${kanban.slugify(UNASSIGNED_TITLE)}.md`);
  if (fs.existsSync(msFile)) {
    fail(`'${UNASSIGNED_TITLE}' 파일(${msFile})이 이미 있는데 제목 파싱이 안 맞는다 — 살펴보고 정리하라.`);
  }
  const ordinals = kanban.listCardsInDir(paths.cardsDir).map(c => Number(c.meta.ordinal) || 0);
  const ordinal = ordinals.length ? Math.max(...ordinals) + 1000 : 1000;
  const meta = {
    title: UNASSIGNED_TITLE,
    status: 'todo',
    ordinal,
    created: localToday(),
    kind: 'milestone',
    conclusion: 'never',
  };
  const parsed = {
    goal: '인터럽트 기본 착지 — 목적 축 아님, 정산 대상 아님, 영구(conclusion: never). 같은 목적이 보이면 사후 편입으로 승격',
    ac: [],
    sections: new Map([['Plan', ''], ['Notes', ''], ['Handoff', ''], ['Result', '']]),
  };
  fs.writeFileSync(msFile, kanban.serializeCard(meta, parsed));
  kanban.appendActivity(paths, { action: 'created', title: UNASSIGNED_TITLE, detail: '무소속 마일스톤 자동 생성(conclusion: never, 2026-10-15 규약)' });
  console.log(`  무소속 마일스톤 자동 생성: ${msFile}`);
  return UNASSIGNED_TITLE;
}

// 사후 편입 사건을 대상 마일스톤의 Result에 append — 종결 시점의 멤버 수 기록은
// 그때의 것이므로 소급 수정하지 않고 뒤에 붙인다(2026-10-15, plan.md 3.8).
// 반드시 보드 락 안에서 호출한다.
function appendMilestoneResult(paths, milestoneTitle, line) {
  const ms = kanban.findCard(paths, milestoneTitle);
  if (!ms || ms.meta.kind !== 'milestone') return; // validate가 이미 걸렀어야 정상
  const parsed = { goal: ms.card.goal, ac: ms.card.ac.map(a => ({ ...a })), sections: new Map(ms.card.sections) };
  const existing = parsed.sections.get('Result') || '';
  const entry = `- ${nowIso()} — ${line}`;
  parsed.sections.set('Result', existing ? `${existing}\n${entry}` : entry);
  kanban.writeCard(ms, { ...ms.meta }, parsed);
}

function cardNew(paths, config, { positional, flags }) {
  return kanban.withLock(paths, kanban.BOARD_LOCK_NAME, () => {
    const title = positional[0];
    if (!title) fail(USAGE['card new']);
    validateFlags(flags, CARD_NEW_FLAGS);

    const fileName = `${kanban.slugify(title)}.md`;
    const filePath = path.join(paths.cardsDir, fileName);
    if (fs.existsSync(filePath)) {
      fail(`같은 제목 카드가 이미 있다: ${filePath} — 제목이 곧 식별자다(3.5). 다른 제목을 쓰거나 supersede로 대체하라.`);
    }
    // cards/뿐 아니라 종결 3폴더까지 검사 — 예전엔 cards/만 보아 같은 제목 재생성을
    // 허용했고, 그 카드의 종결이 아카이브 원본을 덮어썼다(2026-09-09 리뷰 5-1-3).
    const existingAnywhere = kanban.findCard(paths, title);
    if (existingAnywhere) {
      fail(`같은 제목 카드가 이미 있다: ${existingAnywhere.filePath} — 제목이 곧 식별자다(3.5). 종결 기록과 충돌하므로 다른 제목을 쓰거나 기존 카드를 reopen/resume하라.`);
    }
    // 슬러그 충돌도 같은 파일명이 된다 — slugify가 '/', ':' 등을 같은 '-'로 접으므로
    // 'a/b'와 'a:b'는 같은 파일에 쓴다. 두 번째 생성이 첫 카드를 조용히 덮어쓰는
    // 일을 만들지 않는다(2026-09-09 리뷰 5-2).
    const slugClash = ['cardsDir', 'doneDir', 'supersededDir', 'abandonedDir']
      .map(k => paths[k])
      .filter(dir => fs.existsSync(dir))
      .some(dir => fs.readdirSync(dir).includes(fileName));
    if (slugClash) {
      fail(`같은 파일명(${fileName})이 이미 있다 — 제목이 달라도 슬러그가 같으면 한 파일을 공유해 덮어쓴다. 제목을 달리하라.`);
    }

    // ordinal: float, 스텝 1000, 컬럼(todo) 내 순서 (Backlog.md 방식).
    const ordinals = kanban.listCardsInDir(paths.cardsDir).map(c => Number(c.meta.ordinal) || 0);
    const ordinal = ordinals.length ? Math.max(...ordinals) + 1000 : 1000;

    const dependsOn = csvList(flags.depends);
    // 의존성 검증은 파일을 쓰기 전에 — 결함 B의 쓰기 규칙을 card new에도 같이
    // 적용한다(어디는 엄격하고 어디는 관대하면 규칙을 못 배운다).
    if (dependsOn.length) validateDepTargets(paths, title, dependsOn);
    const acTexts = stringArray(flags.ac);

    // kind — 현재 유일한 값은 'milestone'. 일반 카드는 kind를 아예 안 적는다:
    // 기본값 필드는 전 카드에 누적되는 잡음이다.
    if (flags.kind !== undefined && flags.kind !== 'milestone') {
      fail(`--kind 값이 잘못됐다: ${flags.kind} — 쓸 수 있는 값: milestone`);
    }
    // 소속 검증도 쓰기 전에(같은 규칙) — 대상·평면 위반은 여기서 막힌다.
    let milestoneTitle = flagString(flags.milestone);
    if (milestoneTitle) {
      validateMilestoneTarget(paths, milestoneTitle, flags.kind);
    } else if (flags.kind !== 'milestone') {
      // 무소속 기본 소속(2026-10-15, plan.md 3.8) — 소속 지정 없는 일반 카드는
      // 무소속 마일스톤에서 태어난다. "소속 없는 카드 0장"이 기계적으로 보장되고
      // 인터럽트의 착지지점이 데이터에 생긴다. 마일스톤 카드 자신은 제외(평면).
      milestoneTitle = ensureUnassigned(paths);
    }

    const meta = {
      title,
      status: 'todo',
      ordinal,
      created: localToday(),
    };
    if (flags.kind === 'milestone') meta.kind = 'milestone';
    if (dependsOn.length) meta.depends_on = dependsOn;
    // 시간 게이트 — 이 날짜 전에는 pick이 집지 않는다 (조건만족시 진행, plan.md 9번 원칙의 기계적 절반).
    if (typeof flags['not-before'] === 'string') meta.not_before = flags['not-before'];
    // 계획 단위 소속 (plan.md 3.8) — 마일스톤의 진행 상태는 전부 유도된다.
    if (milestoneTitle) meta.milestone = milestoneTitle;

    const parsed = {
      goal: flagString(flags.goal) || '',
      ac: acTexts.map((text, i) => ({ checked: false, idx: i + 1, text: String(text) })),
      sections: new Map([['Plan', ''], ['Notes', ''], ['Handoff', ''], ['Result', '']]),
    };

    fs.writeFileSync(filePath, kanban.serializeCard(meta, parsed));
    kanban.appendActivity(paths, { action: 'created', title });
    console.log(`Card created: ${filePath}`);
    console.log(`  ordinal: ${ordinal}${flags.kind === 'milestone' ? ', kind: milestone' : ''}${dependsOn.length ? `, depends_on: ${dependsOn.join(', ')}` : ''}${milestoneTitle ? `, milestone: ${milestoneTitle}` : ''}`);
  });
}

function cardShow(paths, { positional }) {
  const title = positional[0];
  if (!title) fail(USAGE['card show']);
  const cardObj = kanban.findCard(paths, title);
  if (!cardObj) fail(`카드를 못 찾았다: ${title}`);
  console.log(fs.readFileSync(cardObj.filePath, 'utf8'));
}

function cardEdit(paths, { positional, flags }) {
  return kanban.withLock(paths, kanban.BOARD_LOCK_NAME, () => {
    const title = positional[0];
    if (!title) {
      fail(USAGE['card edit']);
    }
    // 검증은 파일을 건드리기 전에 — 모르는 플래그(오타)·값 없는 플래그·바꿀 것 없는
    // 호출은 전부 조용한 no-op이 성공으로 보고되던 길이다(결함 A).
    validateFlags(flags, CARD_EDIT_FLAGS);
    if (!Object.keys(CARD_EDIT_FLAGS).some(k => flags[k] !== undefined)) {
      fail('바꿀 것이 지정되지 않았다 — 최소한 하나의 플래그가 필요하다.');
    }
    const cardObj = kanban.findCard(paths, title);
    if (!cardObj) fail(`카드를 못 찾았다: ${title}`);

    const meta = { ...cardObj.meta };
    const parsed = { goal: cardObj.card.goal, ac: cardObj.card.ac.map(a => ({ ...a })), sections: new Map(cardObj.card.sections) };
    const changes = [];

    if (typeof flags.goal === 'string') { parsed.goal = flags.goal; changes.push('goal'); }
    if (typeof flags.plan === 'string') { parsed.sections.set('Plan', flags.plan); changes.push('plan'); }

    // --ac는 목록 전체 교체, --add-ac는 뒤에 붙이기(번호는 최대+1 — 재정렬 후에도 #N 안정).
    const replaceAc = stringArray(flags.ac);
    if (replaceAc.length) {
      parsed.ac = replaceAc.map((text, i) => ({ checked: false, idx: i + 1, text: String(text) }));
      changes.push(`ac=${replaceAc.length}`);
    }
    const addAc = stringArray(flags['add-ac']);
    if (addAc.length) {
      let nextIdx = parsed.ac.reduce((m, a) => Math.max(m, a.idx), 0) + 1;
      for (const text of addAc) parsed.ac.push({ checked: false, idx: nextIdx++, text: String(text) });
      changes.push(`ac +${addAc.length}`);
    }

    // --check-ac 1,2 — AC는 객관적 증거로만 체크하라는 건 에이전트의 규율(루프 스킬)이고
    // CLI는 번호의 안전성(#N)만 보장한다.
    if (flags['check-ac'] !== undefined) {
      const idxs = asArray(flags['check-ac']).map(String).join(',').split(',').map(s => Number(s.trim()));
      for (const idx of idxs) {
        if (!Number.isInteger(idx) || idx < 1) fail(`--check-ac 는 AC 번호(쉼표 구분)를 받는다 — 받은 값: ${String(flags['check-ac'])}`);
        const ac = parsed.ac.find(a => a.idx === idx);
        if (!ac) fail(`AC #${idx} 가 없다 — 번호는 재정렬해도 유지된다.`);
        ac.checked = true;
      }
      changes.push(`check-ac #${idxs.join(', #')}`);
    }

    // Notes는 append-only 저널 — 타임스탬프와 함께 덧붙인다.
    const notes = stringArray(flags.note);
    if (notes.length) {
      const existing = parsed.sections.get('Notes') || '';
      const stamped = notes.map(n => `- ${nowIso()} — ${n}`).join('\n');
      parsed.sections.set('Notes', existing ? `${existing}\n${stamped}` : stamped);
      changes.push(`note +${notes.length}`);
    }

    // depends_on 편집 — --depends 전체 교체 → --add-depends 합집합 → --remove-depends
    // 차집합 순서(ac 계열 어법). 종결 카드의 의존성은 pick이 읽지 않는 이력이다.
    const replaceDeps = csvList(flags.depends);
    const addDeps = csvList(flags['add-depends']);
    const removeDeps = csvList(flags['remove-depends']);
    if (replaceDeps.length || addDeps.length || removeDeps.length) {
      if (!kanban.ACTIVE_STATUSES.includes(cardObj.meta.status)) {
        fail(`종결 카드(${cardObj.meta.status})의 의존성은 바꾸지 않는다 — pick이 이미 기다리지 않는 이력이다: ${cardObj.filePath}`);
      }
      const before = Array.isArray(meta.depends_on) ? [...new Set(meta.depends_on)] : [];
      let next = replaceDeps.length ? [...new Set(replaceDeps)] : [...before];
      for (const d of [...new Set(addDeps)]) {
        if (!next.includes(d)) next.push(d);
      }
      // 제거 대상이 목록에 없으면 오타일 확률이 높다 — 조용히 성공하면 "걸었다"고
      // 믿은 채 진행된다(check-ac가 없는 번호를 거부하는 것과 같은 규칙).
      const absent = removeDeps.filter(d => !next.includes(d));
      if (absent.length) {
        fail(`제거할 의존성이 이 카드에 없다: ${absent.join(', ')} — 현재 depends_on: [${next.join(', ') || '없음'}]`);
      }
      next = next.filter(d => !removeDeps.includes(d));
      // 검증은 새로 들어온 간선에만 — 이미 있던 의존성의 제거(레거시 정리)는
      // 대상 카드가 살아있어야 하는 게 아니다.
      const introduced = next.filter(d => !before.includes(d));
      validateDepTargets(paths, title, introduced);
      const removed = before.filter(d => !next.includes(d));
      if (introduced.length) changes.push(`depends +${introduced.join(', ')}`);
      if (removed.length) changes.push(`depends -${removed.join(', ')}`);
      if (next.length) meta.depends_on = next;
      else delete meta.depends_on;
    }

    // ── 소속 변경 (plan.md 3.8, 2026-10-15 개정) ─────────────────────────
    // 활성 카드: 진행 중 계획에 붙이는 건 봉인(범위 변경). 무소속(conclusion:
    // never)은 결승선이 없어 봉인 대상이 아니다. 종결 카드: 사후 편입(--retro) —
    // 이력 큐레이션으로 활성 마일스톤에만 붙인다(종결 마일스톤은 불변).
    const milestoneTitle = flagString(flags.milestone);
    const scopeAmendReason = flagString(flags['scope-amend']);
    const retroReason = flagString(flags.retro);
    const cardActive = kanban.ACTIVE_STATUSES.includes(cardObj.meta.status);
    if (scopeAmendReason !== undefined && !milestoneTitle) {
      fail(`--scope-amend 는 --milestone 지정과 함께 쓴다 — 사유만으로는 소속이 정해지지 않는다.`);
    }
    if (scopeAmendReason !== undefined && retroReason !== undefined) {
      fail(`--scope-amend 와 --retro 는 같이 쓰지 않는다 — 활성 카드 범위 변경과 종결 카드 사후 편입은 다른 사건이다.`);
    }
    if (retroReason !== undefined && !milestoneTitle && !flags['remove-milestone']) {
      fail(`--retro 는 소속 변경(--milestone 또는 --remove-milestone)과 함께 쓴다 — 사유만으로는 소속이 정해지지 않는다.`);
    }
    if (retroReason !== undefined && cardActive) {
      fail(`--retro 는 종결 카드 전용이다 — 활성 카드의 소속 변경은 --milestone (봉인된 계획엔 --scope-amend): ${cardObj.filePath}`);
    }
    if (milestoneTitle) {
      if (!cardActive && retroReason === undefined) {
        fail(`종결 카드(${cardObj.meta.status})의 편입은 사후 편입이다 — \`--retro "<사유>"\` 를 함께 줘라. 종결 마일스톤은 불변이라 활성 마일스톤에만 붙을 수 있다(2026-10-15, plan.md 3.8): ${cardObj.filePath}`);
      }
      // 무소속은 기본 홈 — 없으면 만들고 규칙 필드가 빠졌으면 보정한다(card new
      // 기본 부착과 같은 대우. 없다고 거부하면 소속 없음 상태가 부활한다).
      if (milestoneTitle === UNASSIGNED_TITLE) ensureUnassigned(paths);
      validateMilestoneTarget(paths, milestoneTitle, cardObj.meta.kind);
      if (meta.milestone !== milestoneTitle) {
        if (cardActive) {
          // ── 범위 봉인(scope seal, 2026-09-21 규약) ── 마일스톤 멤버는 계획 시점
          // (kanban-plan 분해)의 카드가 전부다 — 그 시점에 결승선이 확정된다. 멤버가
          // 하나라도 있는 마일스톤에 카드를 더 붙이는 건 범위 변경이라 명시적이어야
          // 한다. 활성 판정은 '멤버 중 하나라도 todo/doing/review'가 정의(규약 원문)
          // 이고, 전 멤버 종결 + 마일스톤 review 대기(자동 종결이 판정 뒤로 미뤄진
          // 상태)도 결승선은 확정됐으므로 같은 봉인 아래 둔다. 멤버 0장은 아직 계획
          // 분해 중 — 자유 소속. 자동 완료 동작은 바꾸지 않는다.
          // 예외(2026-10-15): conclusion: never(무소속)에는 결승선이 없다 — 주차장
          // 이동은 범위 변경이 아니므로 봉인을 걸지 않는다.
          const targetMs = kanban.findCard(paths, milestoneTitle);
          const targetNever = targetMs && targetMs.meta.conclusion === 'never';
          if (targetNever && scopeAmendReason !== undefined) {
            fail(`--scope-amend 는 봉인된(멤버 있는) 마일스톤에 붙일 때만 쓴다: '${milestoneTitle}' 는 conclusion: never — 결승선이 없어 봉인도 없다. 그냥 --milestone 로 붙여라.`);
          }
          if (!targetNever) {
            const members = kanban.listAllCards(paths).filter(c => c.meta.milestone === milestoneTitle);
            const activeMembers = members.filter(c => kanban.ACTIVE_STATUSES.includes(c.meta.status));
            if (members.length && !scopeAmendReason) {
              fail(`진행 중 마일스톤에 카드 추가는 범위 변경이다: '${milestoneTitle}' — 멤버 ${members.length}장(활성 ${activeMembers.length}장). 결승선은 계획 시점(kanban-plan 분해)에 확정된다. 새 일이면 무소속에 둔 채로(card new 기본 소속) 아침 의식에서 정리하라. 정말 범위를 넓히는 거면 \`--scope-amend "<사유>"\` 를 함께 줘라 — 사유는 카드 Notes에 '범위 변경'으로 남는다.`);
            }
            if (!members.length && scopeAmendReason) {
              fail(`--scope-amend 는 멤버가 있는(봉인된) 마일스톤에 붙일 때만 쓴다: '${milestoneTitle}' 는 아직 멤버가 없다 — 계획 시점이니 그냥 --milestone 로 붙여라.`);
            }
            if (members.length) {
              const notes = parsed.sections.get('Notes') || '';
              const line = `- ${nowIso()} — 범위 변경: 마일스톤 '${milestoneTitle}' 소속 추가 — ${scopeAmendReason}`;
              parsed.sections.set('Notes', notes ? `${notes}\n${line}` : line);
              changes.push('범위 변경(Notes 기록)');
            }
          }
        } else {
          // 사후 편입 감사 — 이력 큐레이션은 명시적 사유와 흔적으로. 종결 마일스톤
          // 대상은 validateMilestoneTarget 이 이미 거부했다. 편입은 종결 체크를
          // 트리거하지 않는다(조립 중 경쟁 방지, plan.md 3.8).
          const notes = parsed.sections.get('Notes') || '';
          const line = `- ${nowIso()} — 사후 편입: 마일스톤 '${milestoneTitle}' — ${retroReason}`;
          parsed.sections.set('Notes', notes ? `${notes}\n${line}` : line);
          changes.push('사후 편입(Notes 기록)');
          appendMilestoneResult(paths, milestoneTitle, `사후 편입: '${meta.title}' — ${retroReason}`);
          kanban.appendActivity(paths, { action: 'retro-attach', title: meta.title, detail: `마일스톤 '${milestoneTitle}' — ${retroReason}` });
        }
        meta.milestone = milestoneTitle;
        changes.push(`milestone=${milestoneTitle}`);
      }
    }
    // --remove-milestone — 해제는 곧 무소속 환원이다(2026-10-15). 활성 카드는
    // 환원만으로 충분, 종결 카드의 소속 이력을 고치는 건 오분류 정정이므로 --retro
    // 사유가 필요하고 종결 마일스톤 소속은 불변이라 막는다.
    if (flags['remove-milestone']) {
      if (!meta.milestone) {
        fail(`제거할 마일스톤 소속이 이 카드에 없다: ${title}`);
      }
      if (meta.milestone === UNASSIGNED_TITLE) {
        fail(`이미 무소속이다: ${title} — 해제는 곧 무소속 환원이라 no-op다(소속 없음 상태는 없다, 2026-10-15).`);
      }
      if (cardActive) {
        meta.milestone = ensureUnassigned(paths);
        changes.push(`milestone 환원=${UNASSIGNED_TITLE}`);
      } else {
        if (retroReason === undefined) {
          fail(`종결 카드(${cardObj.meta.status})의 소속 해제는 오분류 정정이다 — \`--retro "<사유>"\` 를 함께 줘라.`);
        }
        const from = kanban.findCard(paths, meta.milestone);
        if (from && kanban.TERMINAL_FOLDERS.includes(from.meta.status)) {
          fail(`종결된 마일스톤(${from.meta.status})의 멤버는 불변이다: ${meta.milestone} — 해제도 안 한다(2026-10-15, plan.md 3.8).`);
        }
        const notes = parsed.sections.get('Notes') || '';
        const line = `- ${nowIso()} — 사후 편입 해제: 마일스톤 '${meta.milestone}' → 무소속 환원 — ${retroReason}`;
        parsed.sections.set('Notes', notes ? `${notes}\n${line}` : line);
        meta.milestone = ensureUnassigned(paths);
        changes.push('사후 편입 해제(Notes 기록) + 무소속 환원');
        kanban.appendActivity(paths, { action: 'retro-detach', title: meta.title, detail: `마일스톤 '${from ? from.meta.title : meta.milestone}' 해제 → 무소속 — ${retroReason}` });
      }
    }

    // --renew-claim — 긴 카드는 타임아웃 전에 클레임을 갱신한다 (루프 스킬 규칙 6).
    // 클레임은 만료 있는 협동 락이므로, 살아있는 작업자는 주기적으로 시각을 다시 심는다.
    // 락 안에서 만료를 재검증한다 — 만료된 클레임의 갱신은 다른 세션이 이미 재집어
    // 작업 중인 카드의 시각을 되살려 이중 작업을 만든다. 갱신 거부 → 재집기(pick) 유도.
    if (flags['renew-claim']) {
      if (!meta.claimed_by) fail(`클레임이 없는 카드다: ${title} — renew가 아니라 pick으로 집어라.`);
      const config = kanban.loadConfig(paths);
      if (kanban.isClaimExpired({ meta }, config)) {
        fail(`클레임이 만료됐다 (${meta.claimed_at}) — 다른 세션이 재집었을 수 있다. pick으로 다시 집어라.`);
      }
      meta.claimed_at = nowIso();
      changes.push('renew-claim');
    }

    // 성공 문구는 실제로 무엇이 바뀌었는지 말한다. 플래그는 있었지만 결과가 동일하면
    // (멱등 재시도) 성공을 주장하지 않고 파일도 다시 쓰지 않는다.
    if (!changes.length) {
      console.log(`변경 없음 — 이미 그 상태다: ${cardObj.filePath}`);
      return;
    }
    kanban.writeCard(cardObj, meta, parsed);
    console.log(`Card edited: ${cardObj.filePath} (${changes.join(', ')})`);
  });
}

// QA 루프의 되돌림 원시형 (개선계획 4-3) — 증거 빈약한 완료를 doing으로 역류시킨다.
// 카드 수가 일시적으로 늘어나는 것이 곡선의 진짜를 만든다 (plan.md 2.4).
function reopen(options = {}) {
  const { paths } = requireBoard();
  const { positional, flags } = parseArgs(options.rest || []);
  const title = positional[0];
  const why = flagString(flags.why) || flagString(flags.reason);
  if (!title || !why) fail(USAGE.reopen);
  validateFlags(flags, REOPEN_FLAGS);

  return kanban.withLock(paths, kanban.BOARD_LOCK_NAME, () => {
    const cardObj = kanban.findCard(paths, title);
    if (!cardObj) fail(`카드를 못 찾았다: ${title}`);
    if (cardObj.meta.status !== 'done') fail(`done 카드만 되돌린다 (현재: ${cardObj.meta.status}): ${cardObj.filePath}`);

    const content = fs.readFileSync(cardObj.filePath, 'utf8');
    const meta = kanban.parseFrontmatter(content);
    const parsed = kanban.parseBody(content);
    meta.status = 'doing';
    delete meta.claimed_by;
    delete meta.claimed_at;
    const notes = parsed.sections.get('Notes') || '';
    const line = `- ${nowIso()} — REVERTED: ${why}`;
    parsed.sections.set('Notes', notes ? `${notes}\n${line}` : line);

    fs.writeFileSync(path.join(paths.cardsDir, cardObj.fileName), kanban.serializeCard(meta, parsed));
    // cards/ 안의 역방향 불일치 카드(status: done인데 이동 누락, 2026-12-12 lint 지목
    // 대상)를 reopen하면 쓰기와 삭제가 같은 경로를 노려 카드가 통째로 사라진다 —
    // 제자리 reopen은 unlink를 건너뛴다.
    if (path.resolve(cardObj.filePath) !== path.resolve(path.join(paths.cardsDir, cardObj.fileName))) {
      fs.unlinkSync(cardObj.filePath);
    }
    kanban.appendActivity(paths, { action: 'reverted', title: meta.title, detail: String(why) });
    console.log(`Reverted to doing: ${path.join(paths.cardsDir, cardObj.fileName)}`);

    // 마일스톤 역동기화 — 멤버가 되돌아왔는데 마일스톤이 이미 종결돼 있으면 같이
    // 되돌린다. 자동 종결의 역방향: 안 하면 종결된 계획 아래 살아있는 멤버라는
    // 썩은 상태(3.7 원칙 1)가 된다.
    if (meta.milestone) {
      const ms = kanban.findCard(paths, meta.milestone);
      if (ms && ms.meta.kind === 'milestone' && kanban.TERMINAL_FOLDERS.includes(ms.meta.status)) {
        const msMeta = kanban.parseFrontmatter(fs.readFileSync(ms.filePath, 'utf8'));
        const msParsed = kanban.parseBody(fs.readFileSync(ms.filePath, 'utf8'));
        msMeta.status = 'todo';
        delete msMeta.claimed_by;
        delete msMeta.claimed_at;
        const msNotes = msParsed.sections.get('Notes') || '';
        const msLine = `- ${nowIso()} — REVERTED: 멤버 '${meta.title}'의 reopen으로 마일스톤도 복귀`;
        msParsed.sections.set('Notes', msNotes ? `${msNotes}\n${msLine}` : msLine);
        fs.writeFileSync(path.join(paths.cardsDir, ms.fileName), kanban.serializeCard(msMeta, msParsed));
        fs.unlinkSync(ms.filePath);
        kanban.appendActivity(paths, { action: 'milestone-reverted', title: ms.meta.title, detail: `멤버 ${meta.title} reopen` });
        console.log(`Milestone reverted to todo: ${path.join(paths.cardsDir, ms.fileName)}`);
      }
    }
  });
}

// ── pick — 원자적 집기 ───────────────────────────────────────────────────

// 준비 필터(미클레임/만료/의존 충족/WIP 여유) → ordinal 정렬 → 클레임 → doing.
// 전 과정을 락 안에서 — 동시 pick 빈틈을 처음부터 막고 출발한다 (kanban-md 교훈).

// 지정 집기(--card)의 게이트 판정 — 통상 pick의 후보 판정과 같은 규칙(review →
// not_before → 클레임 → todo 의존)을 지정 카드 한 장에 적용한다. --card는 우선권이
// 아니라 지정이다: 하나라도 걸리면 집지 않고 이 사유를 낸다. 통과면 null.
function pickGateBlock(cardObj, resolvedTitles, config) {
  const status = cardObj.meta.status;
  if (kanban.TERMINAL_FOLDERS.includes(status)) {
    return `이미 종결됐다 (${status}): ${cardObj.filePath}`;
  }
  if (!kanban.ACTIVE_STATUSES.includes(status)) {
    return `활성 카드가 아니다 (status: ${status || '없음'}): ${cardObj.filePath}`;
  }
  if (status === 'review') {
    return '사람 판정 대기(review)다 — resume으로 todo에 복귀시킨 뒤 집어라';
  }
  if (cardObj.meta.kind === 'milestone') {
    return '마일스톤 카드다 — 작업 항목이 아니라 목적 축이다. 소속 카드를 집어라 (plan.md 3.8)';
  }
  if (cardObj.meta.not_before && String(cardObj.meta.not_before) > localToday()) {
    return `시작 예정: ${cardObj.meta.not_before} 이후 (not_before)`;
  }
  if (cardObj.meta.claimed_by && !kanban.isClaimExpired(cardObj, config)) {
    return `클레임 중: ${cardObj.meta.claimed_by}`;
  }
  if (status === 'todo') {
    const deps = Array.isArray(cardObj.meta.depends_on) ? cardObj.meta.depends_on : [];
    const unmet = deps.filter(dep => !resolvedTitles.has(dep));
    if (unmet.length) return `의존 미충족: ${unmet.join(', ')}`;
  }
  return null;
}

// pick의 판정 순수부 — 쓰기 없이 후보 한 장을 고른다. pick(락 안)과 워치독 판정이 같은
// 규칙을 쓴다: 두 벌로 두면 워치독이 "집을 수 있다"고 볼 때 보드가 "없다"고 말하는 날이 온다.
// 반환: { fatal } 지정 카드 없음(호출자가 fail) | { chosen, reason: null, detail } |
//       { chosen: null, reason, detail } — reason·detail은 pick의 종전 출력 형태 그대로다.
//
// WIP 상한: 재집기 — 이미 doing인 카드(만료 클레임·미클레임)를 다시 집는 것 — 는 doing 수를
// 늘리지 않으므로 상한에 걸리지 않는다. 종전 검사는 후보 선택 앞에서 무조건 막아서, 고아가
// 상한을 채운 밤(고아 2장·WIP 2)에 보드는 "[클레임 만료 — 재집기 가능]"이라 쓰는데 pick은
// wip-limit, renew-claim은 "pick으로 다시 집어라"로 서로 밀어내며 소유권을 옮길 길이 없었다
// (2026-11-28 임시 보드 실측). 상한이 찼을 때 새 카드(todo)는 여전히 막힌다.
function selectPickCandidate({ active, resolvedTitles, config, wantTitle, doing, wipLimit, today, findTarget }) {
  const wipFull = doing.length >= wipLimit;
  const wipDetail = `doing WIP 상한 도달 (${doing.length}/${wipLimit}) — 하던 카드를 먼저 종결하라.`;
  const blocked = [];
  const candidates = [];
  if (wantTitle) {
    // 지정 집기 — 매칭은 findCard 규칙 그대로(제목이 곧 식별자, 3.5). 없는 제목은
    // 인자 오류로 실패하고, 게이트에 막히면 이유를 내고 파일을 그대로 둔다.
    const target = findTarget(wantTitle);
    if (!target) {
      return { fatal: `--card 대상 카드를 못 찾았다: ${wantTitle} — board로 제목을 확인하라.` };
    }
    const why = pickGateBlock(target, resolvedTitles, config);
    if (why) return { chosen: null, reason: 'blocked', detail: `${target.meta.title} — ${why}` };
    if (wipFull && target.meta.status !== 'doing') {
      return { chosen: null, reason: 'wip-limit', detail: wipDetail };
    }
    candidates.push(target);
  } else {
    for (const cardObj of active) {
      const status = cardObj.meta.status;
      // 마일스톤 카드는 작업 대상이 아니다(3.8) — 집을 게 없을 때 이유로는
      // 보고한다(사람이 보는 No pickable 상세).
      if (cardObj.meta.kind === 'milestone') {
        blocked.push({ title: cardObj.meta.title, isMilestone: true });
        continue;
      }
      // review는 사람 판정 대기 — pick이 집지 않는다.
      if (status === 'review') continue;

      // 시간 게이트 — not_before가 미래면 아직 시작하지 않는 카드다.
      if (cardObj.meta.not_before && String(cardObj.meta.not_before) > today) {
        blocked.push({ title: cardObj.meta.title, notBefore: cardObj.meta.not_before });
        continue;
      }

      // 클레임이 살아있는 doing은 남의 작업. 만료됐으면 재집기 후보 — 밤에 죽은
      // 세션의 카드를 자동 회수하는 것이 협동 락의 존재 이유다.
      if (cardObj.meta.claimed_by && !kanban.isClaimExpired(cardObj, config)) {
        blocked.push({ title: cardObj.meta.title, claimedBy: cardObj.meta.claimed_by });
        continue;
      }

      if (status === 'todo') {
        const deps = Array.isArray(cardObj.meta.depends_on) ? cardObj.meta.depends_on : [];
        const unmet = deps.filter(dep => !resolvedTitles.has(dep));
        if (unmet.length) { blocked.push({ title: cardObj.meta.title, unmet }); continue; }
      }
      candidates.push(cardObj);
    }
    candidates.sort((a, b) => (Number(a.meta.ordinal) || 0) - (Number(b.meta.ordinal) || 0));
    // 상한이 찼으면 재집기(이미 doing인 후보)만 남긴다 — 없으면 종전대로 wip-limit.
    if (wipFull) {
      const reclaimable = candidates.filter(c => c.meta.status === 'doing');
      if (!reclaimable.length) return { chosen: null, reason: 'wip-limit', detail: wipDetail };
      return { chosen: reclaimable[0], reason: null, detail: blocked };
    }
  }
  const chosen = candidates[0];
  if (!chosen) {
    return { chosen: null, reason: blocked.length ? 'blocked-or-claimed' : 'empty', detail: blocked };
  }
  return { chosen, reason: null, detail: blocked };
}

// Notes에 저널 한 줄을 덧붙인 카드 본문 사본 — reopen의 REVERTED·unpick의 UNPICKED와
// 같은 자리맞춤(append-only, 타임스탬프는 CLI가 찍는다).
function withAppendedNote(card, line) {
  const notes = card.sections.get('Notes') || '';
  return {
    goal: card.goal,
    ac: card.ac.map(a => ({ ...a })),
    sections: new Map(card.sections).set('Notes', notes ? `${notes}\n${line}` : line),
  };
}

function pick(options = {}) {
  const { paths, config } = requireBoard();
  const { flags, positional } = parseArgs(options.rest || []);
  validateFlags(flags, PICK_FLAGS);
  // pick은 위치인자를 받지 않는다(2026-11-08 재발) — `pick "<제목>"`이 조용히
  // 무시돼 ordinal 최저 카드를 집는 함정(10-15 실측, 이날 오클레임 사고로 2회차).
  // 지정 집기는 --card다. 모르는 토큰은 이름을 말하고 실패한다(에이전트 CLI 계약).
  if (positional.length) {
    fail(`pick은 위치인자를 받지 않는다: ${positional.join(' ')} — 지정 집기는 pick --card "<제목>" (USAGE 참고)`);
  }
  const claimName = typeof flags.claim === 'string' && flags.claim ? flags.claim : 'unnamed-agent';
  const wantTitle = flagString(flags.card) || null;

  const result = kanban.withLock(paths, kanban.BOARD_LOCK_NAME, () => {
    // cards/의 모든 .md가 카드는 아니다(README 등) — 활성 status가 없는 파일은
    // 후보에서 제외한다. 예전엔 이를 집어 재직렬화하며 `## ` 앞 본문을 지웠다(5-1-4).
    const active = kanban.listCardsInDir(paths.cardsDir)
      .filter(c => kanban.ACTIVE_STATUSES.includes(c.meta.status));
    const doing = active.filter(c => c.meta.status === 'doing');
    const wipLimit = config.wipLimits.doing !== undefined ? config.wipLimits.doing : Infinity;

    // 종결 = done 또는 superseded 폴더에 존재. abandoned 의존은 미충족(길이 틀렸다는 신호).
    const resolvedTitles = new Set([
      ...kanban.listCardsInDir(paths.doneDir).map(c => c.meta.title),
      ...kanban.listCardsInDir(paths.supersededDir).map(c => c.meta.title),
    ]);

    const sel = selectPickCandidate({
      active, resolvedTitles, config, wantTitle, doing, wipLimit,
      today: localToday(), // not_before 게이트 — 현지 날짜(5-1-5)
      findTarget: title => kanban.findCard(paths, title),
    });
    if (sel.fatal) fail(sel.fatal);
    if (!sel.chosen) return { picked: null, reason: sel.reason, detail: sel.detail };
    const chosen = sel.chosen;
    return { picked: applyClaim(paths, config, chosen, claimName), reason: null };
  });

  if (options.json) {
    console.log(JSON.stringify({ schemaVersion: 1, kind: 'kanban-pick', ...result }, null, 2));
    return;
  }
  if (!result.picked) {
    console.log(`No pickable card (${result.reason}).`);
    if (Array.isArray(result.detail)) {
      for (const b of result.detail) {
        if (b.notBefore) console.log(`  - ${b.title} — 시작 예정: ${b.notBefore} 이후 (not_before)`);
        else if (b.unmet && b.unmet.length) console.log(`  - ${b.title} — 의존 미충족: ${b.unmet.join(', ')}`);
        else if (b.claimedBy) console.log(`  - ${b.title} — 클레임 중: ${b.claimedBy}`);
        else if (b.isMilestone) console.log(`  - ${b.title} — 마일스톤 카드(집기 대상 아님, plan.md 3.8)`);
      }
    } else if (result.detail) {
      console.log(`  ${result.detail}`);
    }
    return;
  }
  printPicked(config, result.picked);
}

// 집기 실행(락 안) — pick과 watchdog --pick이 같은 쓰기를 공유한다: 상태·클레임·재집기 흔적·
// 활동 로그. 반환은 pick 결과의 picked 객체(path·title·claimedAt·claimExpiresAt·reclaimed).
function applyClaim(paths, config, chosen, claimName) {
  const meta = { ...chosen.meta };
  const reclaim = chosen.meta.status === 'doing'; // 만료 클레임·미클레임 doing을 다시 집었다
  meta.status = 'doing';
  meta.claimed_by = claimName;
  meta.claimed_at = nowIso();
  // 재집기의 흔적 — 원 소유자의 세션이 살아 돌아왔을 때 자기 카드가 넘어간 사실을 보드에서
  // 읽게 한다. 활동 로그의 claimed 이벤트에도 사유를 싣는다(action은 'claimed' 그대로 —
  // 타임랩스·플릿·wait가 아는 동작만 남는다).
  let reclaimNote = null;
  if (reclaim) {
    const prev = chosen.meta.claimed_by;
    const prevMs = Date.parse(String(chosen.meta.claimed_at || ''));
    const expiredMin = prev && !Number.isNaN(prevMs)
      ? Math.max(0, Math.floor((Date.now() - prevMs) / 60000) - config.claimTimeoutMinutes)
      : null;
    reclaimNote = prev
      ? `'${prev}'의 만료 클레임(${chosen.meta.claimed_at}·만료 ${expiredMin !== null ? `${expiredMin}분` : '시각 불명'})을 '${claimName}'이 재집기`
      : `미클레임 doing 카드를 '${claimName}'이 재집기`;
  }
  kanban.writeCard(chosen, meta, reclaimNote ? withAppendedNote(chosen.card, `- ${nowIso()} — RECLAIMED: ${reclaimNote}`) : undefined);
  kanban.appendActivity(paths, {
    action: 'claimed', title: meta.title, actor: claimName,
    ...(reclaimNote ? { detail: `재집기 — ${reclaimNote}` } : {}),
  });
  return {
    path: chosen.filePath,
    title: meta.title,
    claimedAt: meta.claimed_at,
    claimExpiresAt: localIso(new Date(Date.now() + config.claimTimeoutMinutes * 60 * 1000)),
    reclaimed: reclaim,
  };
}

// 집기 성공 출력 — 첫 줄 PICKED, 둘째 줄에 클레임 만료 시각과 renew 안내, 그 아래 카드 본문.
// 안내를 여기 두는 이유: 긴 카드에서 갱신을 잊으면 같은 밤의 다른 루프(워치독 포함)가 카드를
// 재집기한다 — 필요한 순간에만 말하는 안내다(스킬 산문은 잊힌다).
function printPicked(config, picked) {
  console.log(`PICKED: ${picked.path}`);
  console.log(`클레임 만료: ${picked.claimExpiresAt} (상한 ${config.claimTimeoutMinutes}분) — 긴 카드는 만료 전에 llm-wiki card edit "${picked.title}" --renew-claim${picked.reclaimed ? ' · 이 카드는 재집기다(Notes의 RECLAIMED 줄을 먼저 읽어라)' : ''}`);
  console.log(fs.readFileSync(picked.path, 'utf8'));
}

// ── 종결 3갈래 + handoff ────────────────────────────────────────────────

// 활성 카드만 상태 전이 대상. 종결 카드는 이미 끝난 이력이다 — 종결 여부는 폴더가
// 말한다(listCardsInDir 정규화, 2026-12-12). frontmatter status 불일치 카드는
// 수리 안내까지 붙인다: 예전엔 "제목을 바꿔 재생성하라"로 히스토리를 쪼개게 했다.
function assertActiveCard(cardObj) {
  if (kanban.TERMINAL_FOLDERS.includes(cardObj.meta.status)) {
    const mismatch = cardObj.rawStatus !== cardObj.meta.status
      ? ` — frontmatter status는 '${cardObj.rawStatus}'로 불일치(llm-wiki lint가 지목). done/ 폴더면 done "<제목>" --result "…" 가 status를 폴더 진실로 정정한다`
      : '';
    fail(`카드는 이미 종결됐다 (${cardObj.meta.status}${mismatch}): ${cardObj.filePath}`);
  }
  if (!kanban.ACTIVE_STATUSES.includes(cardObj.meta.status)) {
    fail(`카드 status가 활성 값(todo/doing/review)이 아니다 (${cardObj.meta.status}): ${cardObj.filePath} — llm-wiki lint가 불일치를 지목한다`);
  }
  return cardObj;
}

function requireActiveCard(paths, title) {
  const cardObj = kanban.findCard(paths, title);
  if (!cardObj) fail(`카드를 못 찾았다: ${title}`);
  return assertActiveCard(cardObj);
}

function handoff(options = {}) {
  const { paths } = requireBoard();
  const { positional, flags } = parseArgs(options.rest || []);
  const title = positional[0];
  const question = flagString(flags.question);
  if (!title || !question) fail(USAGE.handoff);
  validateFlags(flags, HANDOFF_FLAGS);

  return kanban.withLock(paths, kanban.BOARD_LOCK_NAME, () => {
    const cardObj = requireActiveCard(paths, title);
    const meta = { ...cardObj.meta };
    const parsed = { ...cardObj.card, ac: cardObj.card.ac.map(a => ({ ...a })), sections: new Map(cardObj.card.sections) };

    meta.status = 'review';
    delete meta.claimed_by;   // 클레임 반납 — park하고 다음 카드로
    delete meta.claimed_at;

    const existing = parsed.sections.get('Handoff') || '';
    const line = `- ${nowIso()} — QUESTION: ${question}`;
    parsed.sections.set('Handoff', existing ? `${existing}\n${line}` : line);

    kanban.writeCard(cardObj, meta, parsed);
    kanban.appendActivity(paths, { action: 'handoff', title: meta.title, detail: String(question) });
    console.log(`Handed off (parked for human judgment): ${cardObj.filePath}`);
  });
}

// ── 마일스톤 자동 종결 (done·supersede·abandon이 멤버 종결 뒤에 부른다) ────
// 마지막 멤버가 종결되는 순간 마일스톤도 종결한다 — 상태를 저장하면 반드시
// 어느 밤엔 잊히고 썩는다(3.7 원칙 1), 종결 사건이 일어나는 쓰기 안에서
// 동기화한다. review 대기 중이면 판정을 덮지 않고 보고만. 반드시 락 안에서.
function completeMilestoneIfAllTerminal(paths, milestoneTitle) {
  const ms = kanban.findCard(paths, milestoneTitle);
  if (!ms || ms.meta.kind !== 'milestone') {
    console.log(`  ⚠ 마일스톤 카드를 못 찾았다 — 소속 참조가 끊어졌다: ${milestoneTitle}`);
    return;
  }
  // 종료 규칙 never — 무소속. 멤버가 전부 종결돼도 끝나지 않는다(2026-10-15,
  // plan.md 3.8): 다음 인터럽트의 착지지점이므로 결승선이 애초에 없다.
  if (ms.meta.conclusion === 'never') return;
  if (kanban.TERMINAL_FOLDERS.includes(ms.meta.status)) return; // 이미 종결된 이력
  const members = kanban.listAllCards(paths).filter(c => c.meta.milestone === milestoneTitle);
  if (members.some(c => kanban.ACTIVE_STATUSES.includes(c.meta.status))) return; // 진행 중 멤버 남음
  if (ms.meta.status === 'review') {
    console.log(`  마일스톤 전원 종결 — 다만 판정 대기(review) 중이라 자동 종결하지 않는다: ${milestoneTitle} — resume 뒤 다음 종결 사건에 종결된다`);
    return;
  }
  const counts = { done: 0, superseded: 0, abandoned: 0 };
  for (const m of members) counts[m.meta.status] += 1;
  const meta = { ...ms.meta };
  const parsed = { ...ms.card, ac: ms.card.ac.map(a => ({ ...a })), sections: new Map(ms.card.sections) };
  // "전원 종결"은 작업 완결(lifecycle)이지 노선/제품 판정(outcome)이 아니다 —
  // 판정 없이 읽으면 채택 성공으로 오독된다(2026-10-11 TTSTextViewer 사고:
  // 전원 종결 3일 뒤 노선이 기각됐는데 보드에 흔적이 없어 후속 세션이 잘못 보고).
  // 판정은 verdict 명령이 종결 뒤에 붙인다.
  const result = `- ${nowIso()} — 전원 종결 자동 반영: 멤버 ${members.length}장 (done ${counts.done} · superseded ${counts.superseded} · abandoned ${counts.abandoned}) — 작업 완결이지 노선/제품 판정이 아니다(판정은 verdict 명령으로 별도 기록)`;
  const existing = parsed.sections.get('Result') || '';
  parsed.sections.set('Result', existing ? `${existing}\n${result}` : result);
  delete meta.claimed_by;
  delete meta.claimed_at;
  kanban.writeCard(ms, meta, parsed);
  kanban.moveCardTo(ms, paths.doneDir, 'done');
  kanban.appendActivity(paths, { action: 'milestone-done', title: ms.meta.title, detail: `멤버 ${members.length}장 전원 종결 — 작업 완결·판정 별도(verdict)` });
  console.log(`  ◉ milestone 완료: '${ms.meta.title}' — 전원 종결 (${members.length}/${members.length}: done ${counts.done} · superseded ${counts.superseded} · abandoned ${counts.abandoned}) — 작업 완결·판정 별도`);
}

// done/ 아카이브의 status 불일치 수리(2026-12-12) — 파일은 제자리, status 필드만
// 폴더 진실로 정정하고 Result에 이번 종결 기록을 append한다. 아카이브 이동은 이미
// 일어났으므로 moveCardTo를 타지 않는다(같은 경로 EEXIST로 "제목을 바꿔 재생성하라"
// 거부하던 Bug A의 원인).
function repairDoneArchiveStatus(paths, cardObj, result) {
  const meta = { ...cardObj.meta }; // listCardsInDir가 status를 done으로 정규화해 뒀다
  const parsed = { ...cardObj.card, ac: cardObj.card.ac.map(a => ({ ...a })), sections: new Map(cardObj.card.sections) };
  const existing = parsed.sections.get('Result') || '';
  const line = `- ${nowIso()} — ${result}`;
  parsed.sections.set('Result', existing ? `${existing}\n${line}` : line);
  kanban.writeCard(cardObj, meta, parsed);
  kanban.appendActivity(paths, { action: 'done', title: meta.title, detail: `status 불일치 정정(${cardObj.rawStatus}→done) + 종결 기록` });
  console.log(`Repaired: ${cardObj.filePath}`);
  console.log(`  done/ 아카이브의 status 불일치를 정정했다 (${cardObj.rawStatus} → done) — 폴더가 진실이다. 기존 Result는 보존됐다.`);
  if (meta.milestone) completeMilestoneIfAllTerminal(paths, meta.milestone);
}

function doneCard(options = {}) {
  const { paths } = requireBoard();
  const { positional, flags } = parseArgs(options.rest || []);
  const title = positional[0];
  const result = flagString(flags.result);
  if (!title || !result) fail(USAGE.done);
  validateFlags(flags, DONE_FLAGS);

  return kanban.withLock(paths, kanban.BOARD_LOCK_NAME, () => {
    const cardObj = kanban.findCard(paths, title);
    if (!cardObj) fail(`카드를 못 찾았다: ${title}`);
    // done/ 아카이브 도착(2026-12-12) — 폴더가 진실이므로 여기 있는 카드는 이미
    // 종결됐다. status 불일치(구버전 CLI가 파일만 옮긴 흔적)면 status를 정정하고
    // Result에 이번 종결 기록을 붙인다(제자리 — 이동은 이미 일어났다).
    if (cardObj.dir === paths.doneDir) {
      if (cardObj.rawStatus === 'done') {
        fail(`이미 완결된 카드다 (done): ${cardObj.filePath} — 종결 뒤 판정·기록은 verdict <제목> --outcome … 으로 붙인다`);
      }
      return repairDoneArchiveStatus(paths, cardObj, result);
    }
    assertActiveCard(cardObj);
    const meta = { ...cardObj.meta };
    const parsed = { ...cardObj.card, ac: cardObj.card.ac.map(a => ({ ...a })), sections: new Map(cardObj.card.sections) };

    const unchecked = parsed.ac.filter(a => !a.checked);
    if (unchecked.length) {
      console.error(`⚠ AC ${unchecked.map(a => `#${a.idx}`).join(', ')} 가 체크 안 됐다 — 증거로 체크했는지 스스로 검증하라 (QA 루프가 되돌릴 수 있다).`);
    }

    const existing = parsed.sections.get('Result') || '';
    const line = `- ${nowIso()} — ${result}`;
    parsed.sections.set('Result', existing ? `${existing}\n${line}` : line);

    delete meta.claimed_by;
    delete meta.claimed_at;
    kanban.writeCard(cardObj, meta, parsed);
    try {
      kanban.moveCardTo(cardObj, paths.doneDir, 'done');
    } catch (e) {
      fail(e.message); // 카드는 활성으로 남는다 — Result는 이미 반영돼 있다.
    }
    kanban.appendActivity(paths, { action: 'done', title: meta.title });
    console.log(`Done: ${path.join(paths.doneDir, cardObj.fileName)}`);
    // 마일스톤 소속이 있으면 전원 종결 확인 — 자동 종결은 이 쓰기 안에서(3.8).
    if (meta.milestone) completeMilestoneIfAllTerminal(paths, meta.milestone);
  });
}

// 대체 — 이 카드가 저 카드들이 됨. 부모는 완료가 아니라 소멸(3.1).
function supersede(options = {}) {
  const { paths } = requireBoard();
  const { positional, flags } = parseArgs(options.rest || []);
  const title = positional[0];
  const by = stringArray(flags.by).flatMap(s => s.split(',')).map(s => s.trim()).filter(Boolean);
  if (!title || !by.length) fail(USAGE.supersede);
  validateFlags(flags, SUPERSEDE_FLAGS);

  return kanban.withLock(paths, kanban.BOARD_LOCK_NAME, () => {
    const parent = requireActiveCard(paths, title);
    for (const child of by) {
      const childCard = kanban.findCard(paths, child);
      if (!childCard) fail(`자식 카드를 먼저 만들어라 (card new): ${child}`);
      if (!kanban.ACTIVE_STATUSES.includes(childCard.meta.status)) {
        fail(`자식 카드가 이미 종결됐다 (${childCard.meta.status}): ${child}`);
      }
    }

    const meta = { ...parent.meta, superseded_by: by };
    kanban.writeCard(parent, meta);
    try {
      kanban.moveCardTo(parent, paths.supersededDir, 'superseded');
    } catch (e) {
      fail(e.message);
    }
    kanban.appendActivity(paths, { action: 'superseded', title: parent.meta.title, detail: `by ${by.join(', ')}` });
    console.log(`Superseded: ${parent.meta.title} → [${by.join(', ')}]`);
    console.log(`  parent: ${path.join(paths.supersededDir, parent.fileName)}`);
    if (parent.meta.milestone) completeMilestoneIfAllTerminal(paths, parent.meta.milestone);
  });
}

// 폐기 — 사유가 가장 값비싼 정보다(3.3). 없으면 거부하고, 기록은 지우지 않는다.
function abandon(options = {}) {
  const { docRoot, paths } = requireBoard();
  const { positional, flags } = parseArgs(options.rest || []);
  const title = positional[0];
  const reason = flagString(flags.reason);
  if (!title || !reason) fail(USAGE.abandon);
  validateFlags(flags, ABANDON_FLAGS);

  return kanban.withLock(paths, kanban.BOARD_LOCK_NAME, () => {
    const cardObj = requireActiveCard(paths, title);
    // 마일스톤 폐기 가드 — 살아있는 멤버가 남은 계획을 조용히 버리지 않는다.
    // 회고 이력(3.3)을 지키려면 멤버를 먼저 종결하거나, 의도된 계획 접기면
    // 멤버부터 폐기하라.
    if (cardObj.meta.kind === 'milestone') {
      const activeMembers = kanban.listAllCards(paths)
        .filter(c => c.meta.milestone === cardObj.meta.title && kanban.ACTIVE_STATUSES.includes(c.meta.status));
      if (activeMembers.length) {
        fail(`마일스톤에 활성 멤버가 ${activeMembers.length}장 남아 있다: ${activeMembers.map(c => c.meta.title).join(', ')} — 멤버를 먼저 종결하거나 폐기하라.`);
      }
    }
    const meta = { ...cardObj.meta, discard_reason: String(reason) };
    kanban.writeCard(cardObj, meta);
    try {
      kanban.moveCardTo(cardObj, paths.abandonedDir, 'abandoned');
    } catch (e) {
      fail(e.message);
    }
    kanban.appendActivity(paths, { action: 'abandoned', title: cardObj.meta.title, detail: String(reason) });

    // 4-2: 폐기 사유를 raw에 자동 기록 (기본 on — --no-raw-log로 끈다).
    if (!flags['no-raw-log']) {
      try {
        const rawPath = appendAbandonRaw(docRoot, cardObj.meta.title, String(reason), path.relative(process.cwd(), path.join(paths.abandonedDir, cardObj.fileName)));
        if (rawPath) console.log(`폐기 사유를 raw에 기록했다 (안티패턴 원재료): ${rawPath}`);
      } catch (e) {
        console.error(`⚠ raw 기록 실패 (폐기 자체는 완료): ${e.message}`);
      }
    }

    console.log(`Abandoned: ${path.join(paths.abandonedDir, cardObj.fileName)}`);
    // 멤버 폐기도 종결 사건이다 — 마일스톤 전원 종결 확인(3.8).
    if (meta.milestone) completeMilestoneIfAllTerminal(paths, meta.milestone);
  });
}

// ── board — 유도 뷰 ──────────────────────────────────────────────────────

// 카드가 정본이고 이 출력은 유도물이다 (3.7 원칙 2 — 갱신을 강제하지 않는다).
// collectBoard() — 이 보드(cwd 기준). collectBoardAt(docRoot) — 플릿(monitor --all)이
// 다른 프로젝트의 보드를 같은 계산으로 유도하기 위한 진입점.
function collectBoard() {
  return collectBoardAt(findDocRoot());
}

function collectBoardAt(docRoot) {
  const { paths, config } = requireBoardAt(docRoot);
  const active = kanban.listCardsInDir(paths.cardsDir);
  // 마일스톤 카드는 컬럼(작업 축)이 아니라 마일스톤 패널(목적 축)에만 나온다(3.8).
  const byStatus = status => active
    .filter(c => c.meta.status === status && c.meta.kind !== 'milestone')
    .sort((a, b) => (Number(a.meta.ordinal) || 0) - (Number(b.meta.ordinal) || 0));

  // 소속 멤버는 4폴더 전역에서 유도한다 — 종결 멤버가 회고 뷰를 채운다(3.8).
  // 멤버는 viewCard급 필드를 통째로 실는다(2026-11-23) — 마일스톤 칸반이 전역
  // 컬럼을 대체하면서 게이트(클레임 만료·시작 예정·의존 대기)·판정 대기 질문이
  // 마일스톤 뷰로 이주했다. status만 viewCard에 없으니 얹는다.
  const membersByMilestone = new Map();
  const addMember = c => {
    const m = c.meta.milestone;
    if (!m) return;
    if (!membersByMilestone.has(m)) membersByMilestone.set(m, []);
    membersByMilestone.get(m).push({ ...viewCard(c, config), status: c.meta.status });
  };
  active.forEach(addMember);

  // 종결 3폴더를 한 번만 훑는다 — 개수·최근 목록(모니터 종결 컬럼)·의존 해소
  // 판정·마일스톤 수집을 같은 패스에서 뽑는다(모니터가 2초 폴링으로 이 뷰를
  // 계속 요청한다). 최근 항목의 시각은 파일 mtime — 카드가 종결 폴더로 옮겨진
  // 시각이다.
  const terminalView = {
    counts: { done: 0, superseded: 0, abandoned: 0 },
    recent: [],
    resolvedTitles: [],
    milestones: [],
  };
  for (const [kind, dir] of [['done', paths.doneDir], ['superseded', paths.supersededDir], ['abandoned', paths.abandonedDir]]) {
    for (const c of kanban.listCardsInDir(dir)) {
      terminalView.counts[kind] += 1;
      if (kind !== 'abandoned') terminalView.resolvedTitles.push(c.meta.title);
      terminalView.recent.push({ title: c.meta.title, kind, at: fs.statSync(c.filePath).mtime.toISOString(), milestone: c.meta.milestone || null });
      addMember(c);
      if (c.meta.kind === 'milestone') terminalView.milestones.push({ card: c, at: fs.statSync(c.filePath).mtime.toISOString() });
    }
  }

  // 마일스톤 진행 상태는 전부 유도 — 저장하지 않는다(3.7 원칙 1·2). 활성
  // 마일스톤(ordinal순) 뒤에 종결 마일스톤(최근순).
  const msCounts = members => {
    const counts = { active: 0, done: 0, superseded: 0, abandoned: 0 };
    for (const m of members) {
      counts[kanban.ACTIVE_STATUSES.includes(m.status) ? 'active' : m.status] += 1;
    }
    return counts;
  };
  const msView = (c, completedAt) => {
    const members = (membersByMilestone.get(c.meta.title) || []);
    return {
      title: c.meta.title,
      status: c.meta.status,
      goal: c.card.goal || '',
      ordinal: Number(c.meta.ordinal) || 0,
      members,
      counts: msCounts(members),
      total: members.length,
      completedAt: completedAt || null,
      // 노선/제품 판정(verdict) — 종결 마일스톤에만 있고, 없으면 null(구 보드 그대로).
      outcome: c.meta.outcome || null,
      // 종료 규칙(2026-10-15) — 'never'(무소속)는 완료율이 아니라 대기·누적으로
      // 읽는다. 뷰·모니터가 구분 근거로 쓴다.
      conclusion: c.meta.conclusion || null,
    };
  };
  const milestones = [
    ...active
      .filter(c => c.meta.kind === 'milestone')
      .sort((a, b) => (Number(a.meta.ordinal) || 0) - (Number(b.meta.ordinal) || 0))
      .map(c => msView(c, null)),
    ...terminalView.milestones
      .sort((a, b) => (a.at < b.at ? 1 : -1))
      .map(({ card, at }) => msView(card, at)),
  ];

  const view = {
    schemaVersion: 1,
    kind: 'kanban-board',
    // 보드 신원 — 모니터 멀티 인스턴스가 "같은 보드 재사용 vs 다음 포트"를 판정하는
    // 키다(2026-09-17 접수 결함: 타 프로젝트 모니터를 가로채던 재사용). 읽기 전용
    // localhost 뷰이므로 로컬 경로 노출은 안전하다. 이름은 리포 디렉터리(doc의 부모).
    repo: { name: config.projectName || path.basename(path.dirname(docRoot)), docRoot },
    generatedAt: new Date().toISOString(),
    wip: { doing: { used: byStatus('doing').length, limit: config.wipLimits.doing } },
    columns: {
      todo: byStatus('todo').map(c => viewCard(c, config)),
      doing: byStatus('doing').map(c => viewCard(c, config)),
      review: byStatus('review').map(c => viewCard(c, config)),
    },
    // 목적 축 — 시간 축(terminal·terminalRecent)과 분리(3.8).
    milestones,
    terminal: terminalView.counts,
    // 의존 충족 판정용 종결 제목들 — done/superseded는 이미 해소(pick 판정과 일치).
    resolved: terminalView.resolvedTitles,
    // 모니터 종결 컬럼 — 완료가 쌓이는 모습이 수렴의 증거다(3.2). mtime 내림차순 8건.
    terminalRecent: terminalView.recent.sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 8),
  };
  return { view, paths, config, docRoot };
}

// board/video는 플래그를 받지 않는다 — 유도 뷰·타임랩스는 인자 없는 명령이다.
// bin이 --json을 전역 선추출해 dispatch로 넘기므로 여기서 명시적으로 실패하지
// 않으면 텍스트 보드를 뱉으며 exit 0 — 조용한 no-op 성공이다(2026-09-16 폐지:
// --html/--json 유도물 경로 제거와 함께 막았다).
const BOARD_FLAGS = {};
const VIDEO_FLAGS = {};

function boardView(options = {}) {
  const flags = { ...parseArgs(options.rest || []).flags };
  if (options.json) flags.json = true;
  validateFlags(flags, BOARD_FLAGS);
  const { view, config, docRoot } = collectBoard();
  renderBoard(view, config, docRoot);
}

function viewCard(cardObj, config) {
  const expired = cardObj.meta.status === 'doing' && kanban.isClaimExpired(cardObj, config);
  // 대기 사유 — handoff가 남긴 마지막 QUESTION을 끌어낸다. 대기 큐가 제목만
  // 나열하면 아침의 사람이 카드를 하나씩 열어야 하므로(3단계 완료 기준 ②).
  const handoff = cardObj.card.sections.get('Handoff') || '';
  const qLine = [...handoff.split(/\r?\n/)].reverse().find(l => l.includes('QUESTION:'));
  return {
    title: cardObj.meta.title,
    ordinal: Number(cardObj.meta.ordinal) || 0,
    claimedBy: cardObj.meta.claimed_by || null,
    // 모니터 뷰어가 경과 시간을 계산한다 — board --json 폐지(2026-09-16)로 이
    // 스키마를 소비하는 건 모니터뿐이라 노출이 안전해졌다.
    claimedAt: cardObj.meta.claimed_at || null,
    claimExpired: expired,
    notBefore: cardObj.meta.not_before || null,
    question: qLine ? qLine.split('QUESTION:')[1].trim() : null,
    dependsOn: cardObj.meta.depends_on || [],
    milestone: cardObj.meta.milestone || null,
  };
}

// 밤샘 워치독 상태 한 줄씩(2026-11-28 v16) — hold는 잊히면 밤이 조용히 비고, 왜 안 돌았는지는
// 발사 이력에만 남는다. 사람이 매 세션 보는 이 면에 띄운다. 읽기만 한다(쓰기는 watchdog 명령이).
function renderWatchdogNote(docRoot) {
  const ctl = overnight.peekControl(overnight.controlDir({ docRoot }));
  if (ctl.status === 'hold') {
    console.log(`⚠ 밤샘 워치독: hold${ctl.reason ? ` (${ctl.reason})` : ''} — 밤 자율 작업이 걸려 있다. 풀려면 llm-wiki watchdog release`);
  }
  const last = overnight.lastLog(ctl.dir);
  if (last) console.log(`밤샘 워치독 마지막 판정${last.at ? `(${last.at})` : ''}: ${last.line}`);
}

function renderBoard(view, config, docRoot) {
  const line = '────────────────────────────────────────';
  console.log(`Kanban board (${localToday()}) — 정본은 docs/kanban/ 카드 파일들`);
  console.log(line);
  renderWatchdogNote(docRoot);

  // 목적 축(3.8) — 활성 마일스톤은 멤버 상태 요약, 종결은 ✓ 한 줄. 컬럼에는
  // 마일스톤 카드가 안 나온다(collectBoard에서 제외). 무소속(conclusion: never)은
  // 계획이 아니라 인테이크 버퍼 — 마일스톤 개수에서 분리하고 완료율 대신 대기·누적.
  if (view.milestones.length) {
    const plans = view.milestones.filter(m => m.conclusion !== 'never');
    const buffers = view.milestones.filter(m => m.conclusion === 'never');
    if (plans.length) {
      console.log(`마일스톤 (${plans.length})`);
      for (const m of plans) {
        if (kanban.ACTIVE_STATUSES.includes(m.status)) {
          const finished = m.total - m.counts.active;
          const byMs = s => m.members.filter(x => x.status === s).length;
          console.log(`  • ${m.title} — ${finished}/${m.total} (todo ${byMs('todo')} · doing ${byMs('doing')} · review ${byMs('review')})`);
        } else {
          // 판정이 붙었으면 상태 옆에 함께 — ✓ (done)만 읽으면 채택 성공으로 오독된다.
          console.log(`  ✓ ${m.title} — ${m.total}/${m.total} (${m.status}${m.outcome ? ` · 판정 ${m.outcome}` : ''})`);
        }
      }
    }
    for (const m of buffers) {
      console.log(`무소속 (영구) — 대기 ${m.counts.active}장 · 누적 ${m.total}장`);
    }
    console.log(line);
  }

  const wip = view.wip.doing;
  console.log(`DOING (${wip.used}/${wip.limit}${wip.used >= wip.limit ? ' — WIP 상한' : ''})`);
  if (!view.columns.doing.length) console.log('  (비어 있음)');
  for (const c of view.columns.doing) {
    console.log(`  • ${c.title}${c.claimExpired ? '  [클레임 만료 — 재집기 가능]' : `  [${c.claimedBy}]`}`);
  }

  console.log(line);
  console.log(`REVIEW (사람 판정 대기 — ${view.columns.review.length})`);
  if (!view.columns.review.length) console.log('  (비어 있음)');
  for (const c of view.columns.review) {
    console.log(`  • ${c.title}`);
    if (c.question) console.log(`      ↳ ${c.question}`);
  }

  console.log(line);
  console.log(`TODO (${view.columns.todo.length}) — ordinal 순`);
  const resolved = new Set(view.resolved);
  if (!view.columns.todo.length) console.log('  (비어 있음)');
  for (const c of view.columns.todo) {
    const unmet = c.dependsOn.filter(dep => !resolved.has(dep));
    const gate = c.notBefore && c.notBefore > localToday();
    console.log(`  • ${c.title}${gate ? `  [시작 예정 — ${c.notBefore}]` : ''}${unmet.length ? `  [대기 — 의존: ${unmet.join(', ')}]` : ''}`);
  }

  console.log(line);
  console.log(`종결: done ${view.terminal.done} · superseded ${view.terminal.superseded} · abandoned ${view.terminal.abandoned}`);
}

// review(대기) → todo 복귀 — 조건이 충족됐거나 사람이 판정을 내렸을 때.
// 조건부 카드(Activation/not_before)의 진행 스위치다. 대기에서 저절로 풀리는 건
// not_before(기계 판정)뿐이고, 관측형 조건은 이 명령으로 명시적으로 푼다.
function resume(options = {}) {
  const { paths } = requireBoard();
  const { positional, flags } = parseArgs(options.rest || []);
  const title = positional[0];
  if (!title) fail(USAGE.resume);
  validateFlags(flags, RESUME_FLAGS);

  return kanban.withLock(paths, kanban.BOARD_LOCK_NAME, () => {
    const cardObj = kanban.findCard(paths, title);
    if (!cardObj) fail(`카드를 못 찾았다: ${title}`);
    if (cardObj.meta.status !== 'review') fail(`review 카드만 복귀시킨다 (현재: ${cardObj.meta.status}): ${cardObj.filePath}`);

    const meta = { ...cardObj.meta, status: 'todo' };
    const parsed = { ...cardObj.card, ac: cardObj.card.ac.map(a => ({ ...a })), sections: new Map(cardObj.card.sections) };
    const line = `- ${nowIso()} — RESUMED: ${typeof flags.note === 'string' && flags.note ? flags.note : '대기 조건 충족 또는 사람 판정'}`;
    const notes = parsed.sections.get('Notes') || '';
    parsed.sections.set('Notes', notes ? `${notes}\n${line}` : line);

    kanban.writeCard(cardObj, meta, parsed);
    kanban.appendActivity(paths, { action: 'resumed', title: meta.title, detail: typeof flags.note === 'string' ? flags.note : undefined });
    console.log(`Resumed to todo: ${cardObj.filePath}`);
  });
}

// ── unpick — doing→todo 반납 (pick의 역수, 2026-09-22) ────────────────────
// 집었는데 내려놓는 원시형. 이 전에는 우회로가 전부 상태를 거짓으로 만들었다:
// handoff는 판정 목록(4종)용 파킹이라 review 큐와 노화 지표를 오염시키고
// (2026-09-12 실보드 사고 두 번의 수습책이었다 — docs/wiki/antipatterns/
// probing-side-effect-commands.md), 클레임 만료 대기는 doing 칸을 WIP 상한만큼
// 묶는다. 사유는 필수: 같은 벽(집었다 되돌리는 패턴)을 아침에 보게 하는 기록이다.
function unpick(options = {}) {
  const { paths } = requireBoard();
  const { positional, flags } = parseArgs(options.rest || []);
  const title = positional[0];
  const why = flagString(flags.why);
  if (!title || !why) fail(USAGE.unpick);
  validateFlags(flags, UNPICK_FLAGS);

  return kanban.withLock(paths, kanban.BOARD_LOCK_NAME, () => {
    const cardObj = kanban.findCard(paths, title);
    if (!cardObj) fail(`카드를 못 찾았다: ${title}`);
    if (cardObj.meta.status !== 'doing') {
      if (cardObj.meta.status === 'review') {
        fail(`review 카드는 unpick 대상이 아니다 — resume <제목> --note "판정 결과" 로 todo에 복귀시킨다: ${cardObj.filePath}`);
      }
      if (cardObj.meta.status === 'done') {
        fail(`done 카드는 unpick 대상이 아니다 — reopen <제목> --why "…" 로 되돌린다: ${cardObj.filePath}`);
      }
      if (cardObj.meta.status === 'todo') {
        fail(`이미 todo다 — 반납할 클레임이 없다: ${cardObj.filePath}`);
      }
      fail(`종결 카드(${cardObj.meta.status})는 반납 대상이 아니다: ${cardObj.filePath}`);
    }

    const meta = { ...cardObj.meta };
    const parsed = { ...cardObj.card, ac: cardObj.card.ac.map(a => ({ ...a })), sections: new Map(cardObj.card.sections) };
    meta.status = 'todo';
    delete meta.claimed_by; // 클레임 반납 — pick의 역수
    delete meta.claimed_at;
    const line = `- ${nowIso()} — UNPICKED: ${why}`;
    const notes = parsed.sections.get('Notes') || '';
    parsed.sections.set('Notes', notes ? `${notes}\n${line}` : line);

    kanban.writeCard(cardObj, meta, parsed);
    kanban.appendActivity(paths, { action: 'unpicked', title: meta.title, detail: String(why) });
    console.log(`Unpicked to todo: ${cardObj.filePath}`);
    console.log(`  사유: ${why}`);
  });
}

// ── verdict — 종결 카드 사후 판정 (2026-10-11) ───────────────────────────
// "작업 완결(lifecycle)"과 "노선/제품 판정(outcome)"은 다른 사건이다. 마일스톤은
// 전원 종결로 자동 완결되지만 판정은 그 뒤에 도착한다(TTSTextViewer: 전원 종결
// 3일 뒤 노선 기각 — raw에만 남고 보드에 흔적이 없어 오독 사고). reopen은 되돌리기라
// "진짜로 다 한 작업에 판정만 늦게 도착"을 표현 못 했다 — 이 명령이 그 경로다.
// 순수 부착(append-only): 상태·폴더는 불변이고 reopen/abandon/supersede 의미를
// 건드리지 않는다. 판정 이력도 지우지 않는다(3.3과 같은 근거).
function verdict(options = {}) {
  const { paths } = requireBoard();
  const { positional, flags } = parseArgs(options.rest || []);
  const title = positional[0];
  const outcome = flagString(flags.outcome);
  const why = flagString(flags.why);
  if (!title || !outcome || !why) fail(USAGE.verdict);
  validateFlags(flags, VERDICT_FLAGS);
  if (!VERDICT_OUTCOMES.includes(outcome)) {
    fail(`--outcome 값이 잘못됐다: ${outcome} — 쓸 수 있는 값: ${VERDICT_OUTCOMES.join('|')}`);
  }

  return kanban.withLock(paths, kanban.BOARD_LOCK_NAME, () => {
    const cardObj = kanban.findCard(paths, title);
    if (!cardObj) fail(`카드를 못 찾았다: ${title}`);
    if (!kanban.TERMINAL_FOLDERS.includes(cardObj.meta.status)) {
      fail(`활성 카드(${cardObj.meta.status})에는 판정을 붙이지 않는다 — 살아 있는 카드의 판정은 done --result 에 판정을 담아 종결한다. verdict는 종결(done/superseded/abandoned) 뒤에 도착한 노선/제품 판정용이다: ${cardObj.filePath}`);
    }

    const meta = { ...cardObj.meta };
    const parsed = { ...cardObj.card, ac: cardObj.card.ac.map(a => ({ ...a })), sections: new Map(cardObj.card.sections) };
    const previous = meta.outcome;
    // 최신 판정이 frontmatter를 이긴다 — 보드·리포트가 읽는 단일 값. 재판정 이력은
    // Result 라인으로 누적된다(감사 가능성).
    meta.outcome = outcome;
    meta.outcome_at = nowIso();
    const line = `- ${nowIso()} — VERDICT: ${outcome} — ${why}`;
    const existing = parsed.sections.get('Result') || '';
    parsed.sections.set('Result', existing ? `${existing}\n${line}` : line);
    kanban.writeCard(cardObj, meta, parsed); // 제자리 재작성 — 폴더·상태 불변
    kanban.appendActivity(paths, {
      action: cardObj.meta.kind === 'milestone' ? 'milestone-verdict' : 'verdict',
      title: cardObj.meta.title,
      detail: `${outcome} — ${String(why)}`,
    });
    console.log(`Verdict recorded: ${cardObj.filePath} (outcome: ${outcome})`);
    console.log(`  상태 불변 (${cardObj.meta.status} 유지) — 판정만 부착했다.`);
    if (previous) console.log(`  이전 판정(${previous}) 갱신 — 이력은 Result 라인으로 누적된다.`);
  });
}

// ── board report — 계기판 (개선계획 4-1) ─────────────────────────────────

// 계기판은 카드 수가 아니라 완료:폐기 비율이다 (plan.md 3.2 확정 — 폐기도 곡선을
// 떨어뜨린다. 30장이 1장이 됐을 때 다 끝나서인지 다 갖다버려서인지 카드 수만으로는
// 모른다). 아침의 사람이 보는 한 화면.
function boardReport(options = {}) {
  const { docRoot, paths, config } = requireBoard();

  const done = kanban.listCardsInDir(paths.doneDir);
  const superseded = kanban.listCardsInDir(paths.supersededDir);
  const abandoned = kanban.listCardsInDir(paths.abandonedDir);
  const active = kanban.listCardsInDir(paths.cardsDir);
  const activity = kanban.readActivity(paths);

  // 판정 차원(2026-10-11) — verdict가 붙은 종결 마일스톤은 done 카운트에서 분리해
  // adopted/rejected/superseded로 집계한다. 전원 종결 자동완결은 "작업 완결"이지
  // 노선/제품 판정이 아니라서 done에 섞여 있으면 채택 성공으로 오독된다. 판정 없는
  // 과거 마일스톤은 기존대로 done — 스키마 추가뿐 마이그레이션은 없다.
  const verdictMilestones = [done, superseded, abandoned]
    .flat()
    .filter(c => c.meta.kind === 'milestone' && c.meta.outcome);
  const outcomeCounts = { adopted: 0, rejected: 0, superseded: 0 };
  for (const c of verdictMilestones) {
    if (c.meta.outcome in outcomeCounts) outcomeCounts[c.meta.outcome] += 1;
  }
  const doneCount = done.length
    - done.filter(c => c.meta.kind === 'milestone' && c.meta.outcome).length;

  const resolved = doneCount + abandoned.length;
  const doneShare = resolved > 0 ? Math.round((doneCount / resolved) * 100) : null;

  const expired = active.filter(c => c.meta.status === 'doing' && kanban.isClaimExpired(c, config));
  const review = active.filter(c => c.meta.status === 'review');
  const reverted = activity.filter(a => a.action === 'reverted');

  // review 큐 노화(2026-09-21 규약) — Handoff의 마지막 QUESTION 시각이 현재 대기의
  // 시작이다(handoff가 review로 파는 유일한 명령이고, 재파킹마다 QUESTION 가 더해진다).
  // activity.jsonl 은 10k줄 캡이 있어 오래된 이벤트가 잘리므로 정본인 카드 파일에서
  // 유도한다. 시각을 못 읽는 손편집 카드는 노화 미상(null)로 센다.
  const reviewWaitingDays = c => {
    const handoff = c.card.sections.get('Handoff') || '';
    const qLine = [...handoff.split(/\r?\n/)].reverse().find(l => l.includes('QUESTION:'));
    const m = qLine ? qLine.match(/^-\s+(.+?)\s+—\s+QUESTION:/) : null;
    const ts = m ? Date.parse(m[1]) : NaN;
    return Number.isNaN(ts) ? null : Math.floor((Date.now() - ts) / 86400000);
  };
  const waitingAges = review.map(reviewWaitingDays).filter(d => d !== null);
  const reviewAging = {
    oldestWaitingDays: waitingAges.length ? Math.max(...waitingAges) : null,
    over7Days: waitingAges.filter(d => d > 7).length,
    unknownAge: review.length - waitingAges.length,
  };

  // 마일스톤 경과일(생성일 기준) — 목적 축의 드래그 감지. 날짜(YYYY-MM-DD)끼리의
  // 로컬 자정差로 센다(offset 없는 date-time 은 로컬시간으로 파싱된다).
  // 무소속(conclusion: never)은 계획이 아니라 인테이크 버퍼 — 통계에서 분리(2026-10-15).
  const todayStart = Date.parse(`${localToday()}T00:00:00`);
  const milestoneAges = active
    .filter(c => c.meta.kind === 'milestone' && c.meta.conclusion !== 'never')
    .map(c => {
      const created = String(c.meta.created || '');
      const start = /^\d{4}-\d{2}-\d{2}$/.test(created) ? Date.parse(`${created}T00:00:00`) : NaN;
      return {
        title: c.meta.title,
        status: c.meta.status,
        elapsedDays: Number.isNaN(start) ? null : Math.floor((todayStart - start) / 86400000),
      };
    });

  // 무소속 인테이크 지표(2026-10-15) — 대기 인터럽트 수가 아침의 첫 새로 지표.
  // 멤버십은 4폴더 전역에서 유도한다(누적에는 종결 인터럽트까지 포함).
  const allCards = [active, done, superseded, abandoned].flat().filter(c => c.meta.kind !== 'milestone');
  const unassignedCards = allCards.filter(c => c.meta.milestone === UNASSIGNED_TITLE);
  const unassigned = {
    pending: unassignedCards.filter(c => kanban.ACTIVE_STATUSES.includes(c.meta.status)).length,
    total: unassignedCards.length,
  };

  // 방치 묶음(2026-10-15) — 멤버 전원 종결인 활성 마일스톤. 사후 편입 조립 뒤
  // card done을 잊은 상태다(저장된 상태는 어느 밤 잊히고 썩는다 — 3.7 원칙 1).
  const staleBundles = active
    .filter(c => c.meta.kind === 'milestone' && c.meta.conclusion !== 'never')
    .map(c => {
      const members = allCards.filter(x => x.meta.milestone === c.meta.title);
      return members.length && members.every(x => !kanban.ACTIVE_STATUSES.includes(x.meta.status))
        ? { title: c.meta.title, members: members.length } : null;
    })
    .filter(Boolean);

  // 카드 수 추이 — activity.jsonl 기반 일별 집계 (최근 14일).
  const days = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date(); d.setDate(d.getDate() - i);
    days.push(localToday(d));
  }
  const trend = days.map(day => {
    const on = action => activity.filter(a => a.action === action && String(a.ts).startsWith(day)).length;
    const created = on('created');
    const closed = on('done') + on('superseded') + on('abandoned');
    return { day, created, done: on('done'), superseded: on('superseded'), abandoned: on('abandoned'), reverted: on('reverted'), closed };
  }).filter(t => t.created || t.closed || t.reverted);

  const report = {
    schemaVersion: 1,
    kind: 'kanban-board-report',
    generatedAt: new Date().toISOString(),
    convergence: {
      done: doneCount, abandoned: abandoned.length, superseded: superseded.length, doneSharePercent: doneShare,
      // outcome 차원 — verdict가 붙은 종결 마일스톤의 분리 집계. 판정 없는 보드는
      // 전부 0·빈 배열로 같은 스키마(하위호환).
      verdicts: outcomeCounts,
      verdictMilestones: verdictMilestones.map(c => ({
        title: c.meta.title, outcome: c.meta.outcome, outcomeAt: c.meta.outcome_at || null, status: c.meta.status,
      })),
    },
    active: { todo: active.filter(c => c.meta.status === 'todo').length, doing: active.filter(c => c.meta.status === 'doing').length, review: review.length },
    // review 노화 지표(2026-09-21 규약) — 대기 큐가 마일스톤 완료를 막는 마지막
    // 요소다. 아침 의식의 첫 항목(review 삼진)이 보는 한 줄.
    reviewAging,
    milestoneAges,
    // 무소속 인테이크(2026-10-15) — 마일스톤 통계와 분리된 대기 지표.
    unassigned,
    // 방치 묶음(2026-10-15) — 전원 종결인 활성 마일스톤(사후 편입 조립 잊음).
    staleBundles,
    waitingQueue: review.map(c => {
      const v = viewCard(c, config);
      return { title: v.title, question: v.question, waitingDays: reviewWaitingDays(c) };
    }),
    expiredClaims: expired.map(c => c.meta.title),
    revertCount: reverted.length,
    recentReverts: reverted.slice(-5),
    trend,
  };

  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  const line = '────────────────────────────────────────';
  // 헤더 날짜는 localToday 로 유도 — generatedAt(UTC ISO)을 잘라 쓰면 시간대가
  // 하루 앞서며, 추이·경과일 같은 로컬 날짜 계산과 모순된다(2026-09-22 접수).
  // UTC 절대 시각은 기계용 JSON 필드(generatedAt)에만 남는다.
  console.log(`📊 Board report (${localToday()})`);
  console.log(line);

  if (doneShare === null) {
    console.log('완료:폐기 비율 — 아직 종결된 카드가 없다.');
  } else {
    const alarm = doneShare < 50 ? '  ⚠ 폐기가 완료보다 많다 — 같은 벽에 반복 부딪히는 중인지 raw/안티패턴을 확인하라.' : '';
    console.log(`완료:폐기 비율 — done ${doneCount} : abandoned ${abandoned.length} (superseded ${superseded.length}) → 완료 점유율 ${doneShare}%${alarm}`);
  }
  if (verdictMilestones.length) {
    console.log(`마일스톤 판정(verdict): adopted ${outcomeCounts.adopted} · rejected ${outcomeCounts.rejected} · superseded ${outcomeCounts.superseded} — done ${doneCount} 과 분리 집계(작업 완결≠판정)`);
    for (const v of verdictMilestones) {
      console.log(`  • ${v.meta.title} — ${v.meta.outcome}${v.meta.outcome_at ? ` (${v.meta.outcome_at})` : ''}`);
    }
  }

  console.log(`활성: todo ${report.active.todo} · doing ${report.active.doing} (WIP ${config.wipLimits.doing}) · review ${report.active.review}`);
  const msAge = m => `'${m.title}' ${m.elapsedDays === null ? '?' : `${m.elapsedDays}일`}`;
  console.log(`마일스톤 경과(생성일 기준): ${report.milestoneAges.length ? report.milestoneAges.map(msAge).join(' · ') : '(없음)'}`);
  console.log(`무소속(인터럽트 인테이크): 대기 ${report.unassigned.pending}장 · 누적 ${report.unassigned.total}장 (영구 — 마일스톤 통계에서 분리)`);
  for (const s of report.staleBundles) {
    console.log(`  ⚠ 방치 묶음: '${s.title}' — 멤버 ${s.members}장 전원 종결인데 활성 — card done "<제목>" 으로 완결하라(2026-10-15)`);
  }
  console.log(`되돌림(QA): ${report.revertCount}건 — 가짜 완료를 잡아낸 신호다.`);

  if (report.expiredClaims.length) {
    console.log(`만료 클레임 (${report.expiredClaims.length}) — 재집기 가능:`);
    report.expiredClaims.forEach(t => console.log(`  • ${t}`));
  }

  console.log(line);
  console.log(`대기 큐 (사람 판정 대기 — ${report.waitingQueue.length})`);
  // 노화 지표(2026-09-21 규약) — review 삼진은 아침 의식의 첫 항목이다.
  const oldest = report.reviewAging.oldestWaitingDays;
  console.log(`REVIEW 노화 — 가장 오래된 대기 ${oldest === null ? '없음' : `${oldest}일`} · 7일 초과 ${report.reviewAging.over7Days}건${report.reviewAging.over7Days ? '  ⚠ 아침 의식 첫 항목: review 삼진 — 사람이 답한다/버린다' : ''}`);
  if (!report.waitingQueue.length) console.log('  (비어 있음 — 밤샘 동안 판단 질문이 없었다는 뜻)');
  for (const w of report.waitingQueue) {
    const age = w.waitingDays === null ? '' : ` (대기 ${w.waitingDays}일${w.waitingDays > 7 ? ' ⚠' : ''})`;
    console.log(`  • ${w.title}${age}`);
    if (w.question) console.log(`      ↳ ${w.question}`);
  }

  if (trend.length) {
    console.log(line);
    console.log('카드 수 추이 (activity.jsonl 기반, 변화 있던 날만):');
    for (const t of trend) {
      console.log(`  ${t.day}  created ${t.created} · done ${t.done} · superseded ${t.superseded} · abandoned ${t.abandoned} · reverted ${t.reverted}`);
    }
  }
}

// ── 폐기→안티패턴 파이프라인 (개선계획 4-2) ──────────────────────────────

// 폐기 사유를 raw 로그에 discovery 케이스로 기록한다 — 주기 compile이 이걸
// antipatterns/ 승격 후보로 삼는다. "폐기 사유가 지워지지 않고 위키로 흐르는 것"이
// plan.md 3.3의 실행이다. 사유는 이 시스템에서 가장 값비싼 정보다.
function appendAbandonRaw(docRoot, title, reason, cardPath) {
  const rawDir = path.join(docRoot, 'raw');
  if (!fs.existsSync(rawDir)) return null;

  const today = localToday(); // raw 로그 파일명은 현지 날짜(header-date-over-mtime)
  const rawPath = path.join(rawDir, `${today}.md`);
  let caseNum = 1;
  let header = `# ${today}\n`;
  if (fs.existsSync(rawPath)) {
    const content = fs.readFileSync(rawPath, 'utf8');
    header = '';
    caseNum = (content.match(/^## Case \d+:/gm) || []).length + 1;
  }
  const entry = [
    '',
    `## Case ${caseNum}: [폐기] ${title}`,
    '',
    '### Grounding',
    `- Evidence: ${cardPath}`,
    '- Confidence: 4/5',
    '',
    '### Discovery',
    '이 길은 아니었다 — 카드가 폐기됐다. 폐기 사유(안티패턴 원재료):',
    '',
    String(reason),
    '',
    '### Analysis',
    '- Why non-obvious: 다음 세션이 같은 벽에 다시 부딪히지 않게 하는 기록이다.',
    '- Action taken: 주기 compile에서 안티패턴 승격 후보로 검토할 것.',
    '',
    '### Related Knowledge',
    `- **Anti-Patterns**: [[${kanban.slugify(title)}]]`,
    '',
  ].join('\n');

  if (header) fs.writeFileSync(rawPath, header);
  fs.appendFileSync(rawPath, entry);
  return rawPath;
}

// ── board video — 활동 로그 재생 타임랩스 (work-loop 종료 산출물) ─────────
// activity.jsonl의 모든 이벤트는 타임스탬프가 있으므로 보드의 변화를 재현할 수
// 있다. 타임라인 JSON을 남기고, video/의 Remotion 프로젝트가 있으면 함께 렌더한다.
// 렌더는 headless Chrome 기반 CPU 작업이다 (GPU 불필요).
function boardVideo(options = {}) {
  const { paths, config } = requireBoard();
  // 미검증 플래그를 조용히 무시하던 결함(2026-09-16 설계 리뷰에서 접수) —
  // video는 플래그를 받지 않는다. bin이 전역 선추출한 --json도 여기로 넘어온다.
  const flags = { ...parseArgs(options.rest || []).flags };
  if (options.json) flags.json = true;
  validateFlags(flags, VIDEO_FLAGS);
  const activity = kanban.readActivity(paths);
  const cfg = loadConfig(findDocRoot());
  const repo = cfg.projectName || path.basename(process.cwd());

  const timeline = {
    schemaVersion: 1,
    kind: 'board-timeline',
    repo,
    wip: config.wipLimits.doing !== undefined ? config.wipLimits.doing : null,
    generatedAt: new Date().toISOString(),
    events: activity.map(a => ({ ts: a.ts, action: a.action, title: a.title, actor: a.actor, detail: a.detail })),
  };
  const timelinePath = path.join(paths.kanbanDir, 'board-timeline.json');
  fs.writeFileSync(timelinePath, JSON.stringify(timeline, null, 2) + '\n');
  console.log(`Timeline written: ${timelinePath} (${timeline.events.length} events)`);

  const videoProject = path.join(process.cwd(), 'video');
  if (!fs.existsSync(path.join(videoProject, 'package.json'))) {
    console.log('video/ Remotion 프로젝트가 없다 — 타임라인(board-timeline.json)만 남긴다.');
    console.log('  렌더 프로젝트는 npm 패키지에 포함되지 않는다(llm-wiki 레포의 video/ 참고).');
    return;
  }

  console.log('Rendering board timelapse (headless Chrome — 첫 실행은 Chrome 내려받기로 몇 분 걸린다)...');
  // kanbanDir 기준 절대경로로 렌더 — ../docs/ 하드코딩은 LLM_WIKI_ROOT 오버라이드와
  // 다른 doc 루트에서 엉뚱한 곳을 읽게 한다(2026-09-09 리뷰 5-2). 따옴표로 감싸
  // 경로의 공백도 안전하게.
  const mp4Path = path.join(paths.kanbanDir, 'board-timelapse.mp4');
  execSync(
    `npx remotion render src/index.ts BoardTimelapse "${mp4Path}" --props="${timelinePath}"`,
    { cwd: videoProject, stdio: 'inherit', timeout: 570000 }
  );
  console.log(`Video written: ${mp4Path}`);
}

// ── 디스패치 ─────────────────────────────────────────────────────────────

function dispatchCard(rest) {
  const { paths } = requireBoard();
  const parsedArgs = parseArgs(rest);
  const sub = parsedArgs.positional.shift();
  if (sub === 'new') cardNew(paths, kanban.loadConfig(paths), parsedArgs);
  else if (sub === 'show') cardShow(paths, parsedArgs);
  else if (sub === 'edit') cardEdit(paths, parsedArgs);
  else fail(USAGE.card);
}

module.exports = {
  // wait(kanban-wait)가 같은 플래그 규칙으로 재사용한다 — 계층 간 단일 파서.
  parseArgs,
  validateFlags,
  fail,
  // bin의 --help 가드가 fail()과 같은 사용법 문자열을 쓴다(한 곳 관리).
  USAGE,
  dispatchCard,
  pick,
  handoff,
  doneCard,
  supersede,
  abandon,
  reopen,
  resume,
  unpick,
  verdict,
  boardView,
  boardReport,
  boardVideo,
  // monitor(kanban-monitor)가 보드 수집·루트 검증을 재사용한다 — 유도물은 한 곳에서.
  requireBoard,
  collectBoard,
  collectBoardAt,
  scaffold: kanban.scaffold,
  // watchdog(kanban-watchdog)이 pick과 같은 규칙·같은 쓰기를 쓴다 — 두 벌이 되면
  // 워치독이 "집을 수 있다"고 볼 때 보드가 "없다"고 말하는 날이 온다.
  selectPickCandidate,
  applyClaim,
  printPicked,
  localIso,
};
