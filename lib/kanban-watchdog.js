// llm-wiki watchdog — 밤샘 무인 루프의 워치독(2026-11-28 v16). 무장 스위치는 없다: 살아 있는
// 세션이 없고 집을 카드가 있으면 보드가 밤을 정한다.
//
// 판정은 이 명령의 몫이고 소비자(발사 프롬프트·사람)는 첫 줄 하나만 따른다 —
//   exit hold|alive|idle|error — <사유>   손댈 것이 없다. 그 줄만 출력하고 끝난다.
//   work — "<제목>" …                    --pick이면 이미 집었다(첫 줄 아래가 그 카드).
// 판정을 산문에 두지 않는 이유는 사고다. 종전 프롬프트는 모델이 TASK.md 상태·heartbeat 시각
// 산술·CLAIM 대기를 직접 판정했는데 모델마다 다르게 읽혔고, 시작 세션이 pick 뒤에야 TASK.md를
// running으로 바꾸다 죽으면 밤새 "할 일 없음"으로 끝났다(위키 quota-watchdog).
//
// 판정 순서 — 앞의 신호가 뒤를 덮는다. 전부 "손대지 마라" 쪽으로 어긋난다(무인 커밋이 조용한
// 하룻밤보다 비싸다).
//   hold → 살아 있는 클레임 → 최근 보드 활동 → 최근 llm-wiki 명령 → 최근 추적 파일 수정
//   → 고아(만료·미클레임 doing) 재집기 → 다음 카드 → idle
// --pick이면 판정과 집기가 같은 락 안에서 일어난다: 판정 뒤 누가 카드를 가져가는 틈이 없고,
// 워치독 두 발사가 겹쳐도 뒤의 것은 앞의 것의 클레임·활동을 보고 물러난다.
//
// 이 명령은 bin의 auto-update 트리거 목록에 없다 — stdout 첫 줄 계약을 지키고, 스스로 등록부의
// lastSeen을 갱신해 자기를 살아 있는 것으로 표시하는 일을 막는다.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { findDocRoot } = require('./find-doc-root');
const { localToday } = require('./local-today');
const kanban = require('./kanban');
const cmd = require('./kanban-cmd');
const overnight = require('./overnight');
const { projectLastSeen } = require('./auto-update');

const WATCHDOG_FLAGS = { pick: 'flag', dir: 'string' };
const SUBCOMMANDS = ['hold', 'release', 'register'];
const CLAIM_NAME = 'watchdog';

function minutesAgo(now, ms) {
  return Math.max(0, Math.floor((now - ms) / 60000));
}

function firstLine(text) {
  return String(text || '').split(/\r?\n/)[0];
}

function watchdog(options = {}) {
  const { positional, flags } = cmd.parseArgs(options.rest || []);
  cmd.validateFlags(flags, WATCHDOG_FLAGS);
  const sub = positional.length ? positional[0] : null;
  if (sub !== null && !SUBCOMMANDS.includes(sub)) cmd.fail(cmd.USAGE.watchdog);
  if (sub !== 'hold' && positional.length > 1) cmd.fail(cmd.USAGE.watchdog);
  if (flags.pick !== undefined && flags.pick !== true) {
    cmd.fail(`--pick은 값을 받지 않는다: ${String(flags.pick)} — ${cmd.USAGE.watchdog}`);
  }
  if (sub !== null && flags.pick !== undefined) {
    cmd.fail(`하위 명령(${sub})과 --pick은 같이 쓰지 않는다 — ${cmd.USAGE.watchdog}`);
  }
  const explicitDir = typeof flags.dir === 'string' && flags.dir.trim() ? flags.dir : null;

  if (sub === 'hold') return hold(explicitDir, positional.slice(1).join(' ').trim() || null, options.json);
  if (sub === 'release') return release(explicitDir, options.json);
  if (sub === 'register') return register(explicitDir, options.json);
  return verdict({ explicitDir, pick: flags.pick !== undefined, json: options.json });
}

// ── hold / release — 제어 파일 쓰기 ───────────────────────────────────────
// 출력도 `exit …`으로 시작한다 — 이 명령의 출력을 읽는 쪽(발사 프롬프트 포함)은 첫 줄의
// exit/work만 보고 움직이므로, 어떤 호출이든 work가 아니면 멈추게 된다.

// hold·release의 대상 폴더 — 명시 > 환경변수 > <레포 루트>/.zcode/overnight (없으면 만든다).
function targetDir(explicitDir) {
  const docRoot = findDocRoot();
  return overnight.controlDir({ explicit: explicitDir, docRoot })
    || path.join(path.dirname(path.resolve(docRoot)), overnight.CONTROL_REL);
}

// 쓰기 실패는 스택 트레이스가 아니라 한 줄로 말한다 — 이 명령의 출력을 읽는 쪽은 모델이다.
function writeOrFail(dir, status) {
  try {
    return overnight.writeControl(dir, status);
  } catch (e) {
    cmd.fail(`제어 파일을 쓸 수 없다: ${path.join(dir, overnight.TASK_FILE)} — ${firstLine(e && e.message)}`);
  }
}

function hold(explicitDir, reason, json) {
  const ctl = writeOrFail(targetDir(explicitDir), { status: 'hold', reason });
  emit(`exit hold — 설정했다${reason ? `(사유: ${reason})` : ''}: ${ctl.file} — 워치독은 이 워크스페이스에서 판정 exit hold만 내고 종료한다. 풀려면 llm-wiki watchdog release`,
    { verdict: 'hold', status: 'hold', reason, control: ctl.file }, json);
}

function release(explicitDir, json) {
  const dir = targetDir(explicitDir);
  const before = overnight.readControl(dir);
  const ctl = writeOrFail(dir, { status: 'idle' });
  emit(`exit idle — hold를 풀었다${before.status === 'hold' ? '' : '(걸려 있지 않았다)'}: ${ctl.file} — 살아 있는 세션이 없고 집을 카드가 있으면 워치독이 루프를 돈다`,
    { verdict: 'release', status: 'idle', control: ctl.file }, json);
}

// ── register — 등록본(자동화)에 넣을 완성형 값 ────────────────────────────
// 등록본은 등록 시점 템플릿의 복사본이라 계약이 바뀌면 다시 등록해야 한다. 모델이 스킬 산문에서
// 베끼면 요약·누락·옛 버전이 섞인다 — 여기서 완성형을 출력하고 그대로 붙여넣게 한다.
function register(explicitDir, json) {
  const ws = process.cwd();
  const dir = overnight.controlDir({ explicit: explicitDir }) || path.join(ws, overnight.CONTROL_REL);
  try {
    fs.mkdirSync(dir, { recursive: true });
    const ctl = overnight.readControl(dir); // 옛 본문이면 여기서 새 계약으로 바뀐다(원본 보존)
    if (!fs.existsSync(ctl.file)) overnight.writeControl(dir, { status: 'idle' });
  } catch (e) {
    cmd.fail(`제어 폴더를 만들 수 없다: ${dir} — ${firstLine(e && e.message)}`);
  }
  const taskFile = path.join(dir, overnight.TASK_FILE);
  const payload = overnight.launchPayload(ws, dir);
  if (json) {
    console.log(JSON.stringify({ schemaVersion: 1, kind: 'kanban-watchdog-register', controlDir: dir, taskFile, ...payload }, null, 2));
    return;
  }
  console.log(`title: ${payload.title}`);
  console.log(`cron: ${payload.cron}`);
  console.log(`recurring: ${payload.recurring}`);
  console.log(`제어 파일: ${dir}`);
  console.log('prompt(이 아래 전체를 프롬프트에 그대로 붙여넣는다 — 요약·수정 금지):');
  console.log(payload.prompt);
}

// ── 판정 ──────────────────────────────────────────────────────────────────

function verdict({ explicitDir, pick, json }) {
  const docRoot = findDocRoot();
  const dir = overnight.controlDir({ explicit: explicitDir, docRoot });
  const paths = kanban.kanbanPaths(docRoot);
  // 보드가 없으면 종전 fail의 "init을 실행하라"를 내지 않는다 — 밤에 모르는 폴더에서 init은
  // 스캐폴드를 흩뿌리는 부작용이다. 멈추는 판정으로 말한다.
  if (!fs.existsSync(paths.kanbanDir)) {
    const out = { verdict: 'error', picked: null, line: `exit error — 이 디렉터리에는 보드가 없다(${path.dirname(docRoot)}${process.env.LLM_WIKI_ROOT ? ` — LLM_WIKI_ROOT=${process.env.LLM_WIKI_ROOT}` : ''}) — 워치독은 보드가 있는 워크스페이스용이다. init을 실행하지 말고 그만둔다` };
    return emit(out.line, { ...out, control: null, board: null }, json);
  }
  const config = kanban.loadConfig(paths);
  const ctl = overnight.readControl(dir);
  const presence = gatherPresence(docRoot);
  const now = Date.now();
  const root = path.dirname(path.resolve(docRoot));
  let out;
  try {
    out = kanban.withLock(paths, kanban.BOARD_LOCK_NAME, () => decide({ paths, config, ctl, presence, now, pick, root }));
  } catch (e) {
    const message = firstLine(e && e.message);
    out = /락 획득 실패/.test(message)
      ? { verdict: 'alive', picked: null, line: `exit alive — 보드 쓰기 락이 잡혀 있다(다른 세션이 명령 실행 중) — 다른 세션이 작업 중이다. 손대지 마라` }
      : { verdict: 'error', picked: null, line: `exit error — 판정 중 오류: ${message}` };
  }
  overnight.appendLog(dir, out.line);
  return emit(out.line, { ...out, control: ctl.file || null, board: root }, json, config);
}

// emit — 첫 줄은 언제나 판정 한 줄. --pick으로 집었으면 그 아래 pick과 같은 카드 출력.
function emit(line, data, json, config) {
  if (json) {
    const { picked } = data;
    console.log(JSON.stringify({ schemaVersion: 1, kind: 'kanban-watchdog', ...data, picked: picked || null }, null, 2));
    return;
  }
  console.log(line);
  if (data.picked) cmd.printPicked(config, data.picked);
}

// 생존 신호 중 보드 밖에서 오는 것 — 보드 활동·등록부·git. 어느 하나를 못 읽어도 null일 뿐이다.
function gatherPresence(docRoot) {
  const events = kanban.readActivity(kanban.kanbanPaths(docRoot));
  let lastActivity = null;
  for (let i = events.length - 1; i >= 0 && !lastActivity; i--) {
    const ms = Date.parse(String(events[i].ts || ''));
    if (!Number.isNaN(ms)) lastActivity = { ms, action: events[i].action, title: events[i].title };
  }
  const root = path.dirname(path.resolve(docRoot));
  return {
    lastActivity,
    lastSeenMs: projectLastSeen(root),
    trackedEdit: newestTrackedEdit(kanban.kanbanPaths(docRoot).kanbanDir),
  };
}

// 최근 수정된 추적 파일 — 카드 없이 작업 중인 사람·세션을 잡는 신호. 커밋 안 된 추적 변경
// (수정·스테이징)의 mtime 중 가장 최근 것. untracked는 보지 않는다(빌드 산출물이 거의 그쪽이다).
// git이 없거나 저장소가 아니면 null — 신호가 없을 뿐 판정은 계속된다.
function newestTrackedEdit(excludeDir) {
  const top = gitText(['rev-parse', '--show-toplevel']);
  if (!top) return null;
  const out = gitText(['status', '--porcelain=v1', '-z', '--untracked-files=no'], { raw: true });
  if (out === null) return null;
  const changed = [];
  const parts = out.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (!entry) continue;
    const files = [entry.slice(3)];
    if (/[RC]/.test(entry.slice(0, 2)) && parts[i + 1]) files.push(parts[++i]); // 이름 변경·복사는 경로가 둘
    for (const f of files) {
      const abs = path.resolve(top, f);
      const rel = path.relative(excludeDir, abs);
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) continue; // 보드 폴더 — 보드 활동 신호의 영역
      let m;
      try { m = fs.statSync(abs).mtimeMs; } catch { continue; } // 삭제된 파일
      changed.push({ file: f, m });
    }
  }
  if (!changed.length) return null;
  const newest = Math.max(...changed.map(c => c.m));
  return { ms: newest, changed };
}

// git 호출 — 실패(미설치·저장소 아님·타임아웃)는 null. raw면 NUL 구분 출력을 그대로 돌려준다.
function gitText(args, { raw = false } = {}) {
  try {
    const r = spawnSync('git', args, { cwd: process.cwd(), encoding: 'utf8', timeout: 5000 });
    if (r.error || r.status !== 0 || typeof r.stdout !== 'string') return null;
    return raw ? r.stdout : r.stdout.trim() || null;
  } catch {
    return null;
  }
}

function describeBlocked(detail) {
  if (!Array.isArray(detail)) return String(detail || '');
  const parts = detail.map(b => b.notBefore ? `${b.title}(시작 예정)` : b.unmet && b.unmet.length ? `${b.title}(의존 미충족)` : b.claimedBy ? `${b.title}(클레임 중: ${b.claimedBy})` : b.isMilestone ? `${b.title}(마일스톤)` : b.title);
  return parts.length > 4 ? `${parts.slice(0, 4).join(' · ')} 외 ${parts.length - 4}건` : parts.join(' · ');
}

// decide — 락 안에서 도는 판정 본체. 반환 { verdict, line, picked }.
function decide({ paths, config, ctl, presence, now, pick, root }) {
  const suffix = ` · 보드 ${path.basename(root)}`;
  const exit = (kind, text) => ({ verdict: kind, line: `exit ${kind} — ${text}${suffix}`, picked: null });
  const alive = text => exit('alive', `${text} — 다른 세션이 작업 중이다. 손대지 마라`);

  if (ctl.status === 'hold') {
    return exit('hold', `TASK.md status: hold${ctl.reason ? `(${ctl.reason})` : ''}${ctl.file ? ` — ${ctl.file}` : ''} — 이 워크스페이스의 밤샘 자율 작업이 걸려 있다. 풀려면 llm-wiki watchdog release`);
  }

  const active = kanban.listCardsInDir(paths.cardsDir)
    .filter(c => kanban.ACTIVE_STATUSES.includes(c.meta.status));
  const doing = active.filter(c => c.meta.status === 'doing');

  const live = doing.find(c => c.meta.claimed_by && !kanban.isClaimExpired(c, config, now));
  if (live) {
    const claimedMs = Date.parse(String(live.meta.claimed_at));
    const leftMin = Number.isNaN(claimedMs) ? 0 : Math.max(0, Math.ceil((claimedMs + config.claimTimeoutMinutes * 60000 - now) / 60000));
    return alive(`doing '${live.meta.title}' 클레임 살아 있음(${live.meta.claimed_by}, ${leftMin}분 남음)`);
  }

  const act = presence.lastActivity;
  if (act && now - act.ms < overnight.PRESENCE_MS) {
    return alive(`보드 활동 ${minutesAgo(now, act.ms)}분 전(${act.action}${act.title ? ` '${act.title}'` : ''})`);
  }
  if (presence.lastSeenMs && now - presence.lastSeenMs < overnight.PRESENCE_MS) {
    return alive(`${minutesAgo(now, presence.lastSeenMs)}분 전에 이 프로젝트에서 llm-wiki 명령이 실행됐다 — 사람·세션이 이 레포에서 작업 중이다`);
  }
  const edit = presence.trackedEdit;
  if (edit && now - edit.ms < overnight.PRESENCE_MS) {
    const recent = edit.changed.filter(c => now - c.m < overnight.PRESENCE_MS);
    const names = recent.slice(0, 3).map(c => c.file).join(', ');
    return alive(`${minutesAgo(now, edit.ms)}분 안에 수정된 추적 파일 ${recent.length}건(진행 중인 작업): ${names}${recent.length > 3 ? ' …' : ''}`);
  }

  // 아무도 살아 있지 않다 — 보드가 정한다. 집기 규칙은 pick과 같은 함수(selectPickCandidate):
  // 워치독이 "집을 수 있다"고 볼 때 보드가 "없다"고 말하면 밤은 그 틈으로 새는데, 이번엔
  // 세션이 죽은 탓이 아니라 판정 둘이 어긋난 탓이다.
  const resolvedTitles = new Set([
    ...kanban.listCardsInDir(paths.doneDir).map(c => c.meta.title),
    ...kanban.listCardsInDir(paths.supersededDir).map(c => c.meta.title),
  ]);
  const wipLimit = config.wipLimits.doing !== undefined ? config.wipLimits.doing : Infinity;
  const probe = wantTitle => cmd.selectPickCandidate({
    active, resolvedTitles, config, wantTitle, doing, wipLimit,
    today: localToday(), findTarget: title => kanban.findCard(paths, title),
  });
  const byOrdinal = (a, b) => (Number(a.meta.ordinal) || 0) - (Number(b.meta.ordinal) || 0);
  const orphans = doing.filter(c => c.meta.kind !== 'milestone').sort(byOrdinal);
  for (const card of orphans) {
    if (probe(card.meta.title).chosen) return take(card, true);
  }
  const next = probe(null);
  if (next.chosen) return take(next.chosen, false);
  return exit('idle', `집을 카드 없음(${next.reason === 'wip-limit' ? `wip-limit: ${next.detail}` : next.reason === 'empty' ? 'empty' : `${next.reason}: ${describeBlocked(next.detail)}`})`);

  function take(card, isReclaim) {
    const prev = card.meta.claimed_by;
    const prevMs = prev ? Date.parse(String(card.meta.claimed_at || '')) : NaN;
    const expiredMin = Number.isNaN(prevMs)
      ? null
      : Math.max(0, Math.floor((now - prevMs) / 60000) - config.claimTimeoutMinutes);
    const what = isReclaim
      ? `"${card.meta.title}" ${pick ? '재집기 완료' : '재집기 가능'}(${prev ? `이전 클레임 ${prev}${expiredMin !== null ? `·만료 ${expiredMin}분` : ''}` : '미클레임 doing'})`
      : `"${card.meta.title}" ${pick ? '집기 완료' : '집기 가능'}`;
    const tail = pick ? ' — 집은 카드부터 work-loop 규칙대로 루프를 돈다' : ' — 판정만 했다. 집기는 llm-wiki watchdog --pick';
    // 작업 트리에 커밋 안 한 추적 변경이 있으면 집은 순간에 알려준다 — 누군가의 진행 중 작업일
    // 수 있다(카드 없이 일하던 사람). 시작은 막지 않되(밤을 잃는다) 한 카드=한 커밋의 폭을 지킨다.
    const dirt = pick && presence.trackedEdit
      ? ` · 주의: 커밋 안 한 추적 파일 ${presence.trackedEdit.changed.length}건(${presence.trackedEdit.changed.slice(0, 2).map(c => c.file).join(', ')}${presence.trackedEdit.changed.length > 2 ? ' …' : ''}) — 집은 카드의 변경만 커밋한다(staging은 파일 단위로)`
      : '';
    const picked = pick ? cmd.applyClaim(paths, config, card, CLAIM_NAME) : null;
    return { verdict: 'work', line: `work — ${what}${tail}${dirt}${suffix}`, picked };
  }
}

module.exports = {
  watchdog,
  newestTrackedEdit,
  describeBlocked,
};
