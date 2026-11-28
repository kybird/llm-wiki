// 워치독 판정 명령(llm-wiki watchdog) 종단간 테스트 — 2026-11-28 v16 "밤은 보드가 정한다".
// 사고의 회귀: 시작 세션이 pick 뒤에야 TASK.md를 running으로 바꾸다 죽으면 워치독이 밤새
// "할 일 없음"으로 종료했다. 판정이 산문(모델의 독해)에 있어서다 — 이제 명령이 내린다.
// 임시 보드(LLM_WIKI_ROOT)·임시 등록부(LLM_WIKI_STATE_DIR)·임시 제어 폴더로 밀폐하고, cwd는
// 항상 임시 폴더다: 추적 파일 신호가 cwd에서 git status를 읽으므로 실제 레포를 cwd로 두면
// 작업 트리의 미커밋 변경이 '살아 있는 세션'으로 읽힌다.
// 실행: npm test (node --test)
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const kanban = require('../lib/kanban');
const overnight = require('../lib/overnight');

const CLI = path.join(__dirname, '..', 'bin', 'llm-wiki.js');

function pad(n) { return String(n).padStart(2, '0'); }

function localStamp(d) {
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const abs = Math.abs(off);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

function isoAgo(minutes) {
  return new Date(Date.now() - minutes * 60000).toISOString();
}

function makeBoard() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-watchdog-'));
  const docRoot = path.join(tmp, 'docs');
  kanban.scaffold(docRoot);
  // 기본 해석 경로(<레포 루트>/.zcode/overnight)를 쓰게 한다 — 환경변수·--dir 없이.
  const ctl = path.join(tmp, '.zcode', 'overnight');
  fs.mkdirSync(ctl, { recursive: true });
  const env = { ...process.env, LLM_WIKI_ROOT: docRoot, LLM_WIKI_STATE_DIR: path.join(tmp, 'state'), LLM_WIKI_NO_AUTO_UPDATE: '1' };
  delete env.LLM_WIKI_OVERNIGHT_DIR;
  const cardsDir = path.join(docRoot, 'kanban', 'cards');
  const activityPath = path.join(docRoot, 'kanban', 'activity.jsonl');
  return {
    tmp, docRoot, ctl, env,
    cardsDir,
    activityPath,
    taskFile: path.join(ctl, 'TASK.md'),
    run: (args, opts = {}) => spawnSync('node', [CLI, ...args], { cwd: tmp, env, encoding: 'utf8', ...opts }),
    firstLine: r => r.stdout.split(/\r?\n/)[0],
    newCard: (title, extra = []) => spawnSync('node', [CLI, 'card', 'new', title, '--ac', 'AC1', ...extra], { cwd: tmp, env, encoding: 'utf8' }),
    // 보드 활동을 과거로 보낸다 — 방금 만든 카드가 '살아 있는 세션'으로 읽히지 않는다.
    ageActivity: minutes => fs.writeFileSync(
      activityPath,
      fs.readFileSync(activityPath, 'utf8').replace(/"ts":"[^"]+"/g, `"ts":"${isoAgo(minutes)}"`)
    ),
    // 클레임을 3시간 전으로 되돌려 만료시킨다(상한 기본 60분 → 만료 120분).
    expireClaim: file => fs.writeFileSync(
      path.join(cardsDir, file),
      fs.readFileSync(path.join(cardsDir, file), 'utf8')
        .replace(/^claimed_at:.*$/m, `claimed_at: ${localStamp(new Date(Date.now() - 3 * 3600 * 1000))}`)
    ),
    card: file => kanban.parseFrontmatter(fs.readFileSync(path.join(cardsDir, file), 'utf8')),
    cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }),
  };
}

// ── 판정 계약 — 첫 줄 하나 ─────────────────────────────────────────────────

test('빈 보드 — exit idle 한 줄뿐이고 종료 코드 0, 보드를 바꾸지 않는다', () => {
  const b = makeBoard();
  try {
    const r = b.run(['watchdog']);
    assert.equal(r.status, 0, '판정은 언제나 종료 코드 0 — 0이 아닌 종료는 모델을 진단으로 몰다');
    assert.equal(r.stdout, `exit idle — 집을 카드 없음(empty) · 보드 ${path.basename(b.tmp)}\n`, 'stdout은 그 한 줄뿐');
    assert.equal(r.stderr, '', 'stderr도 비어 있다(첫 줄 계약을 흐리는 배너 없음)');
    assert.equal(fs.readFileSync(b.activityPath, 'utf8'), '', 'activity 불변');
  } finally { b.cleanup(); }
});

test('집을 카드가 있고 아무도 없다 — 읽기 전용은 work(판정만), 카드를 건드리지 않는다', () => {
  const b = makeBoard();
  try {
    b.newCard('첫째');
    b.ageActivity(30);
    const r = b.run(['watchdog']);
    assert.equal(r.status, 0);
    assert.ok(b.firstLine(r).startsWith('work — "첫째" 집기 가능'), `첫 줄:\n${r.stdout}`);
    assert.ok(b.firstLine(r).includes('판정만 했다. 집기는 llm-wiki watchdog --pick'), '읽기 전용임을 말한다');
    assert.equal(r.stdout.trim().split(/\r?\n/).length, 1, '읽기 전용 판정은 첫 줄이 곧 전체 출력');
    assert.equal(b.card('첫째.md').status, 'todo', '카드를 집지 않는다');
  } finally { b.cleanup(); }
});

test('watchdog --pick — 판정과 집기가 한 명령: 첫 줄 work, 둘째 줄 PICKED, 클레임은 watchdog', () => {
  const b = makeBoard();
  try {
    b.newCard('첫째');
    b.newCard('둘째');
    b.ageActivity(30);
    const r = b.run(['watchdog', '--pick']);
    const lines = r.stdout.split(/\r?\n/);
    assert.equal(r.status, 0);
    assert.ok(lines[0].startsWith('work — "첫째" 집기 완료 — 집은 카드부터 work-loop 규칙대로 루프를 돈다'), `첫 줄:\n${lines[0]}`);
    assert.ok(lines[1].startsWith('PICKED: ') && lines[1].endsWith('첫째.md'), `둘째 줄이 pick과 같다:\n${lines[1]}`);
    assert.ok(lines[2].startsWith('클레임 만료: '), '셋째 줄은 pick의 만료 안내');
    assert.equal(lines[3], '---', '그 아래는 집은 카드 본문');
    assert.equal(b.card('첫째.md').claimed_by, 'watchdog');
    assert.equal(b.card('첫째.md').status, 'doing');
    assert.equal(b.card('둘째.md').status, 'todo', '한 발사는 한 장만 집는다');

    // 남은 분수는 분 경계를 넘으면 1 줄어든다(claimed_at은 분 단위) — 59·60 둘 다 옳다
    const again = b.run(['watchdog', '--pick']);
    assert.match(b.firstLine(again), /^exit alive — doing '첫째' 클레임 살아 있음\(watchdog, (59|60)분 남음\)/, `두 번째 발사는 물러난다:\n${again.stdout}`);
    assert.equal(b.card('둘째.md').status, 'todo', '겹친 발사가 두 번째 카드를 집지 않는다');
  } finally { b.cleanup(); }
});

test('고아 재집기 — ordinal 순으로, 이전 클레임과 만료 시간을 말하고 흔적은 pick과 같다', () => {
  const b = makeBoard();
  try {
    for (const t of ['고아A', '고아B']) {
      b.newCard(t);
      assert.equal(b.run(['pick', '--card', t, '--claim', 'dead-session']).status, 0);
      b.expireClaim(`${t}.md`);
    }
    b.ageActivity(30);
    // 만료 분수는 분 경계를 넘으면 1 늘어난다(claimed_at은 분 단위) — 120·121 둘 다 옳다
    const ro = b.run(['watchdog']);
    assert.match(b.firstLine(ro), /^work — "고아A" 재집기 가능\(이전 클레임 dead-session·만료 (120|121)분\)/, `첫 줄:\n${ro.stdout}`);
    const r = b.run(['watchdog', '--pick']);
    assert.match(b.firstLine(r), /^work — "고아A" 재집기 완료\(이전 클레임 dead-session·만료 (120|121)분\)/, `첫 줄:\n${r.stdout}`);
    assert.equal(b.card('고아A.md').claimed_by, 'watchdog');
    assert.equal(b.card('고아B.md').claimed_by, 'dead-session', '나머지 고아는 그대로');
    const body = fs.readFileSync(path.join(b.cardsDir, '고아A.md'), 'utf8');
    assert.ok(body.includes("RECLAIMED: 'dead-session'의 만료 클레임") && body.includes("'watchdog'이 재집기"), `Notes에 흔적:\n${body}`);
    const events = kanban.readActivity({ activityPath: b.activityPath });
    assert.ok(events.some(e => e.action === 'claimed' && e.actor === 'watchdog' && String(e.detail).includes('재집기')), '활동 로그에 사유');
  } finally { b.cleanup(); }
});

test('살아 있는 클레임이 고아보다 앞선다 — 고아가 있어도 클레임 하나가 살아 있으면 alive', () => {
  const b = makeBoard();
  try {
    b.newCard('살아');
    b.newCard('고아');
    assert.equal(b.run(['pick', '--card', '살아', '--claim', 'x']).status, 0);
    assert.equal(b.run(['pick', '--card', '고아', '--claim', 'dead']).status, 0);
    b.expireClaim('고아.md');
    b.ageActivity(30);
    const r = b.run(['watchdog', '--pick']);
    assert.match(b.firstLine(r), /^exit alive — doing '살아' 클레임 살아 있음\(x, (59|60)분 남음\)/, `첫 줄:\n${r.stdout}`);
    assert.equal(b.card('고아.md').claimed_by, 'dead', '고아를 건드리지 않는다');
  } finally { b.cleanup(); }
});

test('최근 보드 활동 — 20분 안이면 alive, 지나면 보드가 정한다', () => {
  const b = makeBoard();
  try {
    b.newCard('첫째');
    const fresh = b.run(['watchdog', '--pick']);
    assert.match(b.firstLine(fresh), /^exit alive — 보드 활동 (0|1)분 전\(created '첫째'\)/, `첫 줄:\n${fresh.stdout}`);
    assert.equal(b.card('첫째.md').status, 'todo', '집지 않는다');
    b.ageActivity(19);
    const nineteen = b.run(['watchdog']);
    assert.ok(b.firstLine(nineteen).startsWith('exit alive — 보드 활동 19분 전'), `19분은 살아 있다:\n${nineteen.stdout}`);
    b.ageActivity(21);
    const twentyOne = b.run(['watchdog']);
    assert.ok(b.firstLine(twentyOne).startsWith('work — "첫째" 집기 가능'), `21분이면 아무도 없다:\n${twentyOne.stdout}`);
  } finally { b.cleanup(); }
});

test('최근 llm-wiki 명령(등록부 lastSeen) — alive. 워치독 자체는 등록부를 갱신하지 않는다', () => {
  const b = makeBoard();
  try {
    b.newCard('첫째');
    b.ageActivity(30);
    const registry = path.join(b.env.LLM_WIKI_STATE_DIR, 'projects.json');
    fs.mkdirSync(b.env.LLM_WIKI_STATE_DIR, { recursive: true });
    const seen = isoAgo(5);
    fs.writeFileSync(registry, JSON.stringify({ [b.tmp]: { name: 'x', docRoot: b.docRoot, lastSeen: seen } }, null, 2));
    const r = b.run(['watchdog', '--pick']);
    assert.ok(b.firstLine(r).startsWith('exit alive — 5분 전에 이 프로젝트에서 llm-wiki 명령이 실행됐다'), `첫 줄:\n${r.stdout}`);
    assert.equal(b.card('첫째.md').status, 'todo', '집지 않는다');
    assert.equal(JSON.parse(fs.readFileSync(registry, 'utf8'))[b.tmp].lastSeen, seen, '판정이 lastSeen을 갱신하지 않는다(자기 자신을 살아 있다고 표시하는 일 방지)');
    // 20분이 지나면 신호는 끊긴다
    fs.writeFileSync(registry, JSON.stringify({ [b.tmp]: { name: 'x', docRoot: b.docRoot, lastSeen: isoAgo(25) } }));
    assert.ok(b.firstLine(b.run(['watchdog'])).startsWith('work — "첫째" 집기 가능'));
  } finally { b.cleanup(); }
});

test('최근 수정된 추적 파일 — alive. 보드 폴더와 untracked는 세지 않는다', () => {
  const b = makeBoard();
  try {
    const git = args => spawnSync('git', args, { cwd: b.tmp, encoding: 'utf8' });
    b.newCard('첫째');
    fs.writeFileSync(path.join(b.tmp, 'a.txt'), 'v1\n');
    fs.writeFileSync(path.join(b.tmp, '.gitignore'), '.zcode/\n');
    assert.equal(git(['init', '-q']).status, 0, '사전 조건 — git 저장소');
    assert.equal(git(['add', '-A']).status, 0);
    assert.equal(git(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init']).status, 0);
    b.ageActivity(30); // activity.jsonl은 추적 파일이지만 보드 폴더 — 신호에서 빠진다

    const quiet = b.run(['watchdog']);
    assert.ok(b.firstLine(quiet).startsWith('work — "첫째" 집기 가능'), `보드 폴더 변경은 세지 않는다:\n${quiet.stdout}`);

    fs.writeFileSync(path.join(b.tmp, 'a.txt'), 'v1\nv2\n');
    fs.writeFileSync(path.join(b.tmp, 'untracked.txt'), 'x'); // untracked — 빌드 산출물이 거의 이쪽이다
    const busy = b.run(['watchdog', '--pick']);
    assert.ok(b.firstLine(busy).startsWith('exit alive — 0분 안에 수정된 추적 파일 1건(진행 중인 작업): a.txt'), `첫 줄:\n${busy.stdout}`);
    assert.equal(b.card('첫째.md').status, 'todo', '집지 않는다');

    const old = new Date(Date.now() - 30 * 60000);
    fs.utimesSync(path.join(b.tmp, 'a.txt'), old, old);
    assert.ok(b.firstLine(b.run(['watchdog'])).startsWith('work — "첫째" 집기 가능'), '20분이 지나면 신호는 끊긴다');
    // 오래된 미커밋 변경은 시작을 막지 않되, 집는 순간에 커밋 폭을 지키라고 알려준다
    const taken = b.run(['watchdog', '--pick']);
    assert.ok(b.firstLine(taken).includes('주의: 커밋 안 한 추적 파일 1건(a.txt) — 집은 카드의 변경만 커밋한다'), `첫 줄:\n${taken.stdout}`);
    assert.equal(b.card('첫째.md').claimed_by, 'watchdog', '집는다');
  } finally { b.cleanup(); }
});

test('보드 쓰기 락이 잡혀 있으면 alive — 누군가 명령 실행 중이다', () => {
  const b = makeBoard();
  try {
    b.newCard('첫째');
    b.ageActivity(30);
    const lock = path.join(b.docRoot, 'kanban', '.lock', 'write');
    fs.mkdirSync(lock, { recursive: true });
    fs.writeFileSync(path.join(lock, 'lock.json'), JSON.stringify({ pid: 0, at: Date.now() }));
    const r = b.run(['watchdog', '--pick']);
    assert.ok(b.firstLine(r).startsWith('exit alive — 보드 쓰기 락이 잡혀 있다'), `첫 줄:\n${r.stdout}`);
    assert.equal(b.card('첫째.md').status, 'todo');
  } finally { b.cleanup(); }
});

test('idle 사유 — pick과 같은 말을 싣는다(시작 예정·의존 미충족·비어 있음)', () => {
  const b = makeBoard();
  try {
    b.newCard('예약', ['--not-before', '2099-01-01']);
    b.newCard('후행', ['--depends', '예약']); // 예약이 종결돼야 집을 수 있다
    b.ageActivity(30);
    const line = b.firstLine(b.run(['watchdog']));
    assert.ok(line.startsWith('exit idle — 집을 카드 없음(blocked-or-claimed: '), `첫 줄:\n${line}`);
    assert.ok(line.includes('예약(시작 예정)') && line.includes('후행(의존 미충족)'), `막힌 이유를 말한다:\n${line}`);
  } finally { b.cleanup(); }
});

// ── hold / release — CLI가 쓰는 제어 파일 ──────────────────────────────────

test('hold — 무엇보다 앞선다(집을 카드가 있고 활동이 최근이어도). release로 풀린다', () => {
  const b = makeBoard();
  try {
    b.newCard('첫째');
    const set = b.run(['watchdog', 'hold', 'GPU 학습 중']);
    assert.equal(set.status, 0);
    assert.ok(b.firstLine(set).startsWith('exit hold — 설정했다(사유: GPU 학습 중)'), `출력도 exit으로 시작:\n${set.stdout}`);
    const task = fs.readFileSync(b.taskFile, 'utf8');
    assert.ok(task.includes(overnight.MARKER) && task.includes('status: hold') && task.includes('hold_reason: "GPU 학습 중"'), `제어 파일:\n${task}`);

    const r = b.run(['watchdog', '--pick']);
    assert.ok(b.firstLine(r).startsWith('exit hold — TASK.md status: hold(GPU 학습 중)'), `첫 줄:\n${r.stdout}`);
    assert.equal(b.card('첫째.md').status, 'todo', '집지 않는다');

    const board = b.run(['board']).stdout;
    assert.ok(board.includes('⚠ 밤샘 워치독: hold (GPU 학습 중)'), `board에 보인다 — 잊힌 hold는 조용한 밤이 된다:\n${board}`);

    const rel = b.run(['watchdog', 'release']);
    assert.ok(b.firstLine(rel).startsWith('exit idle — hold를 풀었다'), `첫 줄:\n${rel.stdout}`);
    assert.ok(fs.readFileSync(b.taskFile, 'utf8').includes('status: idle'), '풀렸다');
    assert.ok(!b.run(['board']).stdout.includes('⚠ 밤샘 워치독: hold'), 'board에서 hold 알림이 사라진다');
  } finally { b.cleanup(); }
});

test('옛 TASK.md(무장 스위치 계약) — 뜻만 옮기고 본문을 새 계약으로, 원본은 TASK.prev.md', () => {
  const legacy = [
    '# 밤샘 작업 제어 파일 (쿼터 워치독이 읽음)',
    '',
    'status: inactive',
    '<!-- inactive = 감시 대상 없음 / running = 밤샘 작업 진행 중 / done = 완료 -->',
    '',
    '## resume 지침',
    '- 사람이 적어 둔 메모',
    '',
    '## 사용 규칙',
    '3. status가 inactive/done이면 무조건 대기.',
    '',
  ].join('\n');
  for (const [legacyStatus, expected] of [['inactive', 'idle'], ['running', 'idle'], ['done', 'idle'], ['hold', 'hold'], ['paused', 'hold']]) {
    const b = makeBoard();
    try {
      b.newCard('첫째');
      b.ageActivity(30);
      fs.writeFileSync(b.taskFile, legacy.replace('status: inactive', `status: ${legacyStatus}`));
      const r = b.run(['watchdog']);
      assert.equal(b.firstLine(r).split(' — ')[0], expected === 'hold' ? 'exit hold' : 'work', `${legacyStatus} → ${expected}:\n${r.stdout}`);
      const task = fs.readFileSync(b.taskFile, 'utf8');
      assert.ok(task.includes(overnight.MARKER) && task.includes(`status: ${expected}`), `새 본문:\n${task}`);
      assert.ok(!task.includes('무조건 대기'), '옛 산문(사고의 대본)은 사라진다');
      const prev = fs.readFileSync(path.join(b.ctl, 'TASK.prev.md'), 'utf8');
      assert.ok(prev.includes('사람이 적어 둔 메모') && prev.includes(`status: ${legacyStatus}`), `원본은 보존:\n${prev}`);
      if (legacyStatus === 'paused') {
        assert.ok(b.firstLine(r).includes("옛 status 값 'paused'을(를) 모른다 — hold로 취급"), `모르는 값은 hold:\n${r.stdout}`);
      }
    } finally { b.cleanup(); }
  }
});

test('손편집한 모르는 status — hold로 취급한다(잘못 도는 밤이 더 비싸다)', () => {
  const b = makeBoard();
  try {
    b.newCard('첫째');
    b.ageActivity(30);
    assert.equal(b.run(['watchdog', 'release']).status, 0); // 제어 파일을 만든다(판정은 만들지 않는다)
    fs.writeFileSync(b.taskFile, fs.readFileSync(b.taskFile, 'utf8').replace(/^status: .*$/m, 'status: weird'));
    const r = b.run(['watchdog', '--pick']);
    assert.ok(b.firstLine(r).startsWith("exit hold — TASK.md status: hold(status 값 'weird'을(를) 모른다 — hold로 취급)"), `첫 줄:\n${r.stdout}`);
    assert.equal(b.card('첫째.md').status, 'todo');
  } finally { b.cleanup(); }
});

test('제어 폴더가 없으면 — 제약·로그 없이 판정만 하고 아무 파일도 만들지 않는다', () => {
  const b = makeBoard();
  try {
    fs.rmSync(b.ctl, { recursive: true, force: true });
    b.newCard('첫째');
    b.ageActivity(30);
    const r = b.run(['watchdog', '--pick']);
    assert.ok(b.firstLine(r).startsWith('work — "첫째" 집기 완료'), `첫 줄:\n${r.stdout}`);
    assert.equal(fs.existsSync(b.ctl), false, '제어 폴더를 스스로 만들지 않는다');
  } finally { b.cleanup(); }
});

test('--dir·환경변수 — 그 폴더의 TASK.md만 본다(워크스페이스가 레포 루트가 아닌 경우)', () => {
  const b = makeBoard();
  try {
    b.newCard('첫째');
    b.ageActivity(30);
    const other = path.join(b.tmp, 'ws-a', '.zcode', 'overnight');
    assert.equal(b.run(['watchdog', 'hold', '다른 워크스페이스', '--dir', other]).status, 0);
    const flagged = b.run(['watchdog', '--pick', '--dir', other]);
    assert.ok(b.firstLine(flagged).startsWith('exit hold — TASK.md status: hold(다른 워크스페이스)'), `첫 줄:\n${flagged.stdout}`);
    assert.ok(b.firstLine(b.run(['watchdog'])).startsWith('work — "첫째" 집기 가능'), '기본 해석은 다른 폴더를 보지 않는다');
    assert.ok(b.firstLine(b.run(['watchdog', '--pick'], { env: { ...b.env, LLM_WIKI_OVERNIGHT_DIR: other } })).startsWith('exit hold'), '환경변수로도 지정된다');
  } finally { b.cleanup(); }
});

// ── register — 등록본에 넣을 완성형 값 ─────────────────────────────────────

test('watchdog register — 완성형 title·cron·prompt를 출력하고 제어 파일을 만든다', () => {
  const b = makeBoard();
  try {
    fs.rmSync(b.ctl, { recursive: true, force: true });
    const r = b.run(['watchdog', 'register']);
    assert.equal(r.status, 0);
    const ctlFwd = b.ctl.replace(/\\/g, '/');
    const tmpFwd = b.tmp.replace(/\\/g, '/');
    assert.ok(r.stdout.includes(`title: ${overnight.AUTOMATION_TITLE}`), `제목(계약 버전을 품어 부트스트랩이 오래된 등록본을 알아본다):\n${r.stdout}`);
    assert.ok(r.stdout.includes('cron: */15 21-23,0-8 * * *') && r.stdout.includes('recurring: true'));
    assert.ok(r.stdout.includes(`llm-wiki watchdog --pick --dir "${ctlFwd}"`), `경로가 치환돼 있다(슬래시):\n${r.stdout}`);
    assert.ok(r.stdout.includes(`cd "${tmpFwd}"`), '작업 디렉터리도 치환돼 있다');
    assert.ok(r.stdout.includes('(계약 v16)') && r.stdout.includes('출력의 첫 줄만 본다'), '프롬프트는 첫 줄만 보는 계약');
    assert.ok(r.stdout.includes('work-loop 스킬을 로드하고') && r.stdout.includes('다시 pick하지 말고 집은 카드부터'), '집은 뒤의 행동');
    assert.ok(r.stdout.includes('Unknown command') && r.stdout.includes('npm update -g @kybird/llm-wiki'), 'CLI 구버전 분기');
    assert.ok(r.stdout.includes('그 밖의 출력이면'), '그 밖의 출력에 대한 답(빠짐 없이 멈춘다)');
    assert.ok(!r.stdout.includes('<WS>'), '치환 안 된 자리표시자가 없다');
    assert.ok(fs.existsSync(b.taskFile) && fs.readFileSync(b.taskFile, 'utf8').includes('status: idle'), '제어 파일이 생긴다');

    const j = JSON.parse(b.run(['watchdog', 'register', '--json']).stdout);
    assert.equal(j.kind, 'kanban-watchdog-register');
    assert.equal(j.title, overnight.AUTOMATION_TITLE);
    assert.equal(j.cron, overnight.AUTOMATION_CRON);
    assert.equal(j.recurring, true);
    assert.ok(j.prompt.startsWith('(계약 v16)'));
  } finally { b.cleanup(); }
});

// ── 계약 가드 ──────────────────────────────────────────────────────────────

test('보드가 없는 폴더 — init을 권하지 않는 exit error(밤에 init은 스캐폴드를 흩뿌린다)', () => {
  const b = makeBoard();
  try {
    const empty = path.join(b.tmp, 'empty');
    fs.mkdirSync(empty);
    const r = b.run(['watchdog', '--pick'], { env: { ...b.env, LLM_WIKI_ROOT: path.join(empty, 'docs') } });
    assert.equal(r.status, 0, '멈추는 판정도 종료 코드 0');
    assert.ok(b.firstLine(r).startsWith('exit error — 이 디렉터리에는 보드가 없다'), `첫 줄:\n${r.stdout}`);
    assert.equal(r.stdout.trim().split(/\r?\n/).length, 1, '사용법 94줄을 뒤집지 않는다');
    assert.ok(!r.stdout.includes('llm-wiki init`을 실행'), 'init을 시키지 않는다');
    assert.equal(fs.readdirSync(empty).length, 0, '아무것도 만들지 않는다');
  } finally { b.cleanup(); }
});

test('엄격 계약 — 모르는 플래그·위치인자·값 있는 --pick·하위명령+--pick 은 실패. --help는 사용법만', () => {
  const b = makeBoard();
  try {
    b.newCard('첫째');
    b.ageActivity(30);
    const before = fs.readFileSync(b.activityPath, 'utf8');
    const cases = [
      ['watchdog', '--foo'],
      ['watchdog', 'bogus'],
      ['watchdog', 'hold', 'a', 'b', 'c', '--pick'],
      ['watchdog', '--pick=x'],
      ['watchdog', '--dir'],
      ['watchdog', 'register', '--pick'],
    ];
    for (const argv of cases) {
      const r = b.run(argv);
      assert.notEqual(r.status, 0, `실패해야 한다: ${argv.join(' ')}`);
      assert.ok(r.stdout.trim() === '', `실패 경로는 판정줄을 내지 않는다: ${argv.join(' ')}`);
    }
    const help = b.run(['watchdog', '--help']);
    assert.equal(help.status, 0);
    assert.equal(help.stdout.trim(), require('../lib/kanban-cmd').USAGE.watchdog);
    assert.equal(fs.readFileSync(b.activityPath, 'utf8'), before, 'activity 불변');
    assert.equal(b.card('첫째.md').status, 'todo', '카드 불변');
    assert.equal(fs.existsSync(b.taskFile), false, '제어 파일도 만들지 않는다');
  } finally { b.cleanup(); }
});

test('--json 봉투 — kind·verdict·line·picked. 집으면 picked가 실린다', () => {
  const b = makeBoard();
  try {
    b.newCard('첫째');
    b.ageActivity(30);
    const j = JSON.parse(b.run(['watchdog', '--json']).stdout);
    assert.equal(j.schemaVersion, 1);
    assert.equal(j.kind, 'kanban-watchdog');
    assert.equal(j.verdict, 'work');
    assert.equal(j.picked, null, '읽기 전용은 집지 않는다');
    assert.ok(j.line.startsWith('work — "첫째" 집기 가능'));
    const k = JSON.parse(b.run(['watchdog', '--pick', '--json']).stdout);
    assert.equal(k.verdict, 'work');
    assert.equal(k.picked.title, '첫째');
    assert.equal(k.picked.reclaimed, false);
  } finally { b.cleanup(); }
});

test('판정 로그 — 매 판정 한 줄이 watchdog.log에 쌓이고 board가 마지막 판정을 보여준다', () => {
  const b = makeBoard();
  try {
    b.run(['watchdog']);
    b.newCard('첫째');
    b.ageActivity(30);
    b.run(['watchdog']);
    const log = fs.readFileSync(path.join(b.ctl, 'watchdog.log'), 'utf8').trim().split(/\r?\n/);
    assert.equal(log.length, 2, '판정마다 한 줄');
    assert.match(log[0], /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} exit idle — /);
    assert.ok(log[1].endsWith('work — "첫째" 집기 가능 — 판정만 했다. 집기는 llm-wiki watchdog --pick · 보드 ' + path.basename(b.tmp)));
    assert.ok(b.run(['board']).stdout.includes('밤샘 워치독 마지막 판정('), 'board에 마지막 판정');
  } finally { b.cleanup(); }
});
