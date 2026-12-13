#!/usr/bin/env node
// llm-wiki — LLM-friendly knowledge graph CLI for AI coding agents.
// 서브커맨드: search, compile, lint, init.
// 스킬(SKILL.md)이 이 명령을 호출한다. 에이전트 CLI(Claude/ZCode/Cursor) 무관.
const { search } = require('../lib/wiki-search');
const { compile } = require('../lib/wiki-compile');
const { lint } = require('../lib/wiki-lint');
const { init } = require('../lib/init');
const kanbanCmd = require('../lib/kanban-cmd');
const kanbanMonitor = require('../lib/kanban-monitor');
const kanbanWait = require('../lib/kanban-wait');
const kanbanWatchdog = require('../lib/kanban-watchdog');
const skills = require('../lib/skills');
const { findDocRoot } = require('../lib/find-doc-root');
const { maybeMigrateDocDir } = require('../lib/migrate-doc-dir');
const { maybeAutoUpdate, flushQmdRerankerPatch } = require('../lib/auto-update');
const { version } = require('../package.json');

// 미뤄둔 qmd 리랭커 패치를 건다 — qmd를 쓰는 명령의 작업이 끝난 뒤(maybeAutoUpdate 참조).
// 격리·옵트아웃·대상 없음이면 조용하다. 시작 줄 하나만 말한다.
function reportFlushedQmdPatch() {
  const line = flushQmdRerankerPatch();
  if (line) console.log(line);
}

function printUsage() {
  console.log(`llm-wiki — LLM-friendly knowledge graph + kanban for AI coding agents

Usage:
  llm-wiki search "<query>"          Semantic+grep merged search over wiki + raw logs
  llm-wiki compile list              Show raw logs modified since last compile
  llm-wiki compile index             Rebuild wiki index.md + sync QMD search index
  llm-wiki lint                      Validate wiki integrity (links, metadata, evidence)
  llm-wiki init [--check]            Scaffold docs/ + skills/ + hooks (--check: report only)

Skills (git channel — prompt edits without npm publish, plan.md 6.2):
  llm-wiki skills add <url>          Register a skill repo (owner/repo → GitHub)
  llm-wiki skills remove <url>       Unregister
  llm-wiki skills list               Show registered sources
  llm-wiki skills sync [--yes]       Clone, show diff, install after approval (6.5);
                                     same-version content forks are reported and never
                                     overwritten, --yes included (double-counter guard)
                                     [--skill <name>]   sync one skill only

Kanban (cards are files; CLI is the only writer):
  llm-wiki board                     Derived board view (columns, WIP, queue) — text only, no flags
  llm-wiki board report              Dashboard (done:abandoned ratio, trend, reverts)
  llm-wiki board video               Timelapse of board activity → MP4 (needs video/ project)
  llm-wiki monitor [--port <n>] [--all]  Live read-only board view at http://127.0.0.1:<n>
                                     (default 4747, walks to the next free port past other
                                     projects' monitors) — claims, elapsed, gates, activity;
                                     --all = fleet view of EVERY llm-wiki project on this
                                     machine (tiles + per-project boards); the CLI stays the
                                     only writer (405 on any write method)
  llm-wiki card new "<title>"        Create card (--goal, --ac, --depends, --not-before;
                                     --kind milestone = milestone card, --milestone "<t>"
                                     attaches to one — plan-level grouping, plan.md 3.8;
                                     without --milestone a normal card is born into
                                     무소속, creating the parking-lot milestone if absent)
  llm-wiki card show <title>         Print card file
  llm-wiki card edit <title>         Sentinel-safe edits; unknown/blank flags fail, output
                                     says what changed (--goal/--plan/--ac/--add-ac/
                                     --check-ac/--note/--renew-claim/--depends/
                                     --add-depends/--remove-depends/--milestone)
                                     --milestone (re)groups an active card under a
                                     milestone card — a milestone that already has
                                     members is scope-sealed: adding needs
                                     --scope-amend "<reason>" (recorded in Notes as
                                     범위 변경); memberless milestones attach freely;
                                     무소속(conclusion: never) has no finish line —
                                     attach freely. A TERMINAL card joins an ACTIVE
                                     milestone only via --retro "<reason>" (사후 편입,
                                     audited; concluded milestones are immutable).
                                     --remove-milestone parks the card back in 무소속
                                     (terminal cards need --retro; concluded-milestone
                                     membership never changes)
  llm-wiki pick --claim <name> [--card <title>]
                                     Atomically claim the next eligible card (locks, WIP, deps);
                                     --card names a specific card — gates are never bypassed;
                                     milestone cards are never picked (plan.md 3.8)
  llm-wiki unpick <title> --why "…"        Return a doing card to todo — the inverse of pick:
                                     claim released, reason (required) recorded in Notes;
                                     frees the WIP slot immediately. Don't misuse handoff
                                     for this — that parks for human judgment (review queue)
  llm-wiki handoff <title> --question "…"   Park for human judgment, release claim
  llm-wiki done <title> --result "…"        Complete (Result required). Completing the
                                     last member auto-completes its milestone (3.8)
  llm-wiki supersede <title> --by a,b       Replace by children (parent dissolves)
  llm-wiki abandon <title> --reason "…"     Discard (reason required, never deleted)
  llm-wiki reopen <title> --why "…"         QA: revert a fake-done card to doing
  llm-wiki resume <title> [--note "…"]      Return a review (parked) card to todo
  llm-wiki verdict <title> --outcome adopted|rejected|superseded --why "…"
                                     Attach a post-hoc route/product verdict to a
                                     TERMINATED card (done/superseded/abandoned) — status
                                     and folder untouched, append-only (frontmatter
                                     outcome/outcome_at + Result line + activity
                                     verdict/milestone-verdict; re-verdicts stack as
                                     lines, latest wins in frontmatter). Milestone
                                     auto-completion means WORK FINISHED, not a verdict —
                                     this is where the late-arriving judgment lives.
                                     Active cards are rejected: put their verdict in
                                     done --result
  llm-wiki wait [--for <필터>] [--since <ISO ts>] [--timeout <초>] [--stall-min <분>] [--json]
                                     Block until a board event, then exit. 종료 코드가 계약:
                                     0 = 이벤트(stdout 한 줄), 2 = 타임아웃(출력 없음 — 조용히
                                     재무장), 1 = 오류. 필터: handoff(기본) | done | any |
                                     stall(--stall-min 분 무활동 후 0, 기본 20). --since 생략
                                     시 지금 — 이후의 기존 이벤트는 대기 전에 먼저 검사한다
  llm-wiki watchdog [--pick] [--dir "<dir>"]
                                     Quota watchdog for unattended overnight loops — the FIRST
                                     stdout line is the contract: \`exit <hold|alive|idle|error>
                                     — …\` (hands off; print it and stop) or \`work — "<title>" …\`
                                     (with --pick the card is ALREADY claimed as \`watchdog\` — run
                                     the work-loop on it). No arming switch: unless someone is
                                     alive (live claim, board activity / llm-wiki command /
                                     tracked-file edit within the last 20 min) or TASK.md says
                                     hold, the board decides the night. Subcommands:
                                     hold ["why"] · release · register (prints the canonical
                                     automation title/cron/prompt — paste verbatim)

Optional:
  npm i @tobilu/qmd                  Enable semantic search (falls back to grep if absent)
  npm update -g @kybird/llm-wiki     Manual: apply a new version now. The global CLI also
                                     self-updates (daily check, background install), and
                                     copied skills/hooks/scripts follow on the next command
                                     ("autoUpdate": false in llm-wiki.config.json,
                                     or LLM_WIKI_NO_AUTO_UPDATE=1, to opt out)
  --json                             Machine-readable output: {schemaVersion: 1, kind: ...}
                                     (search, lint, compile list|index, board report, pick, watchdog)
  LLM_WIKI_ROOT=/path                Override docs/ root location
  llm-wiki.config.json               { "projectName": "...", "collections": {...},
                                       "hooksPath": "templates/githooks",
                                       "skills": { "sources": ["<git-url>"], "enabled": ["<name>"] } }`);
}

const [, , subcommand, ...rest] = process.argv;
// --json은 어느 위치에 와도 플래그로 뽑아낸다 (검색어 문자열에서 제외). board는
// --json/--html을 받지 않는다 — 추출된 사실을 dispatch 너머 명령에 넘겨 명시적으로
// 실패시킨다(전역 선추출이 validateFlags를 우회하게 두면 조용한 no-op 성공이 된다).
const jsonRequested = rest.includes('--json');
const args = rest.filter(a => a !== '--json');

// 가드 — 탐색용 호출이 보드를 건드리지 못하게(2026-09-11·12 사고). 부작용 있는
// 서브커맨드를 확인하려고 `pick --help`를 쳤다가 실제로 카드를 집는 일을 원천
// 차단한다: 알려진 서브커맨드의 args 어디에 --help/-h가 있어도 그 명령의 사용법만
// 찍고 나간다. 종료 코드 0 — --help는 오류가 아니고, 카드 파일과 activity 로그는
// 한 글자도 바뀌지 않는다. 사용법 문자열은 각 명령의 fail()이 쓰는 것과 같은 곳
// (kanban-cmd의 USAGE)에서 온다. 전용 문자열이 없는 읽기 전용 명령(search 등)은
// 전체 사용법으로 대신한다. return으로 자연 종료한다 — Windows 파이프 stdout은
// 비동기라 process.exit은 마지막 줄을 지울 수 있다(kanban-wait 교훈).
const KNOWN_SUBCOMMANDS = ['search', 'compile', 'lint', 'init', 'skills', 'board', 'monitor', 'card',
  'pick', 'unpick', 'handoff', 'done', 'supersede', 'abandon', 'reopen', 'resume', 'verdict', 'wait', 'watchdog'];
if (KNOWN_SUBCOMMANDS.includes(subcommand) && (args.includes('--help') || args.includes('-h'))) {
  const usageKey = subcommand === 'card' && ['new', 'show', 'edit'].includes(args[0]) ? `card ${args[0]}` : subcommand;
  const usage = kanbanCmd.USAGE[usageKey];
  if (usage) console.log(usage);
  else printUsage();
  return;
}

// npm 업데이트 자동 반영(README "Updating") — 리포를 실제로 쓰는 명령 앞에서만.
// init은 자체 동기화 흐름이 있고, 도움말·버전·오타 명령은 리포를 건드릴 이유가 없다.
// wait도 빠진다 — 백그라운드 관측 명령이라 동기화를 몰고 올 이유가 없고, 무엇보다
// stdout이 "이벤트 한 줄 or 침묵" 계약이라 auto-update 배너가 그 계약을 깬다.
// 실패는 maybeAutoUpdate 안에서 삼켜진다 — 갱신 실패가 명령을 막지 않는다.
if (['search', 'compile', 'lint', 'skills', 'board', 'card', 'pick', 'unpick', 'handoff',
  'done', 'supersede', 'abandon', 'reopen', 'resume', 'verdict'].includes(subcommand)) {
  // doc/ → docs/ 레이아웃 전환(0.6.0) — auto-update와 같은 트리거·같은 제외 사유.
  // 성공 요약 몇 줄은 배너 선례(search에서의 auto-update 안내)로 허용된다.
  maybeMigrateDocDir(process.cwd());
  // qmd를 쓰는 명령(search·compile index)은 qmd 리랭커 패치 설치를 미룬다 — 디스패치 뒤에
  // 자기 qmd가 설치와 경주하지 않게. search는 수집이 끝난 뒤 자체적으로 건다.
  maybeAutoUpdate({ deferQmdPatch: subcommand === 'search' || subcommand === 'compile' });
}

switch (subcommand) {
  case 'search':
    search(args.join(' '), { json: jsonRequested });
    break;
  case 'compile':
    compile(args[0], { json: jsonRequested }); // 'list' | 'index'
    // index는 컬렉션마다 qmd를 띄운다 — 미뤄둔 패치 설치는 그게 전부 끝난 뒤에야 시작된다.
    // --json에서는 줄을 뺀다: 결과는 다음 명령의 패스가 다시 보고한다.
    if (!jsonRequested) reportFlushedQmdPatch();
    break;
  case 'lint':
    lint({ json: jsonRequested });
    break;
  case 'init': {
    // init은 위치인자를 받지 않는다(pick 2026-11-08 계열) — `init check`가 --check의
    // 오타인 줄 모르고 풀 init(스캐폴딩 쓰기)을 조용히 돌린다. 모르는 토큰은 실패.
    const stray = args.filter(a => !a.startsWith('--'));
    if (stray.length) {
      console.error(`✗ init은 위치인자를 받지 않는다: ${stray.join(' ')} — 사용법: llm-wiki init [--check]`);
      process.exitCode = 1;
      break;
    }
    init({ check: args.includes('--check') });
    break;
  }
  case 'skills':
    // sync는 diff 제시 후 승인 프롬프트를 위해 async다.
    skills.dispatch(args, findDocRoot()).catch(e => {
      console.error(e.message);
      process.exitCode = 1;
    });
    break;
  case 'board':
    if (args[0] === 'report') kanbanCmd.boardReport({ json: jsonRequested });
    else if (args[0] === 'video') kanbanCmd.boardVideo({ rest: args, json: jsonRequested });
    else kanbanCmd.boardView({ rest: args, json: jsonRequested });
    break;
  case 'monitor':
    // auto-update 트리거 목록에 없다 — stdout 첫 줄이 URL 계약이라 배너가 깨면
    // 안 된다(wait 제외와 같은 이유). monitor는 async(멱등 재사용 검사)다.
    kanbanMonitor.monitor({ rest: args, json: jsonRequested }).catch(e => {
      console.error(`✗ ${e.message}`);
      process.exit(1);
    });
    break;
  case 'card':
    kanbanCmd.dispatchCard(args);
    break;
  case 'pick':
    kanbanCmd.pick({ rest: args, json: jsonRequested });
    break;
  case 'unpick':
    kanbanCmd.unpick({ rest: args });
    break;
  case 'handoff':
    kanbanCmd.handoff({ rest: args });
    break;
  case 'done':
    kanbanCmd.doneCard({ rest: args });
    break;
  case 'supersede':
    kanbanCmd.supersede({ rest: args });
    break;
  case 'abandon':
    kanbanCmd.abandon({ rest: args });
    break;
  case 'reopen':
    kanbanCmd.reopen({ rest: args });
    break;
  case 'resume':
    kanbanCmd.resume({ rest: args });
    break;
  case 'verdict':
    kanbanCmd.verdict({ rest: args });
    break;
  case 'wait':
    kanbanWait.wait({ rest: args, json: jsonRequested });
    break;
  // auto-update 트리거 목록에 없다(wait·monitor와 같은 이유) — stdout 첫 줄이 판정 계약이고,
  // 스스로 등록부 lastSeen을 갱신하면 자기를 살아 있는 세션으로 표시하게 된다.
  case 'watchdog':
    kanbanWatchdog.watchdog({ rest: args, json: jsonRequested });
    break;
  case '--help':
  case '-h':
  case undefined:
    printUsage();
    break;
  case '--version':
  case '-v':
    console.log(version);
    break;
  default:
    console.error(`Unknown command: ${subcommand}`);
    printUsage();
    process.exit(1);
}
