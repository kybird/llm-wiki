// qmd 리랭커 수리 빌드 패치 회귀 (2026-12-13) — qmd 2.9.0이 고정한 node-llama-cpp 3.22.3의
// win32 CUDA 가상메모리 풀이 리랭크를 `CUDA error: out of memory`로 죽인다. 2026-12-06에 한
// 기계에 손으로 넣은 --no-save 패치는 어느 동기화 채널에도 없어 다른 기기로 전달되지 않았다.
// 전달은 자동 갱신 패스의 몫: 순수 로직(nlcPatchCore·plan·보고 줄)은 주입으로, 결합부는
// 자식 프로세스에서 spawn을 막고 홈을 임시로 옮겨 게이트한다 — 테스트가 진짜 npm i를 쏘는
// 일은 어떤 실수로도 일어나서는 안 된다. 실행: npm test (node --test)
// 2026-12-13 추가: qmd를 쓰는 명령(search·compile index)은 패치 설치를 자기 작업 뒤로 미룬다
// (defer → flush) — 패스가 즉시 띄운 설치와 같은 명령의 qmd가 경주하는 것이 실측됐다.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const {
  maybeAutoUpdate, stampPath, qmdStampPath, selfUpdateStampPath,
  nlcPatchCore, nlcVersionOf, qmdRerankerPatchPlan,
  nlcPatchScript, selfUpdateScript, nlcPatchStartLine, nlcPatchThrottleLine, nlcPatchResultLine,
  NLC_PATCHES, NLC_RETRY_MS, nlcStampPath, nlcResultPath,
} = require('../lib/auto-update');
const { version: PKG_VERSION } = require('../package.json');

const PKG_ROOT = path.join(__dirname, '..');
const WIN32_ONLY = { skip: process.platform !== 'win32' && '결함 좌표는 win32 CUDA 프리빌트 — 패치는 win32에서만 켜진다' };

// 이 파일이 만든 임시 디렉터리의 대장 — 테스트가 전부 끝나면 치운다. 둔 채로 두면 실행마다
// 홈·레포 골격이 OS 임시 폴더에 쌓인다(2026-12-13 실측: 13회 실행에 199개).
const CREATED = [];

function tmpdir(prefix) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  CREATED.push(d);
  return d;
}

test.after(() => {
  for (const d of CREATED) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* 잠긴 파일은 받아쓰기로 — 다음 실행에 사라진다 */ }
  }
});

// ── 순수 로직(nlcPatchCore) — 스탬프는 메모리, 시계·설치는 직접 돌린다 ──────────────

function core(opts = {}) {
  let stamp = opts.stamp === undefined ? null : opts.stamp;
  let now = opts.now === undefined ? 1_700_000_000_000 : opts.now;
  const calls = { installs: [], writes: [] };
  const o = {
    dir: opts.dir || 'C:\\npm\\@tobilu\\qmd',
    from: opts.from === undefined ? '3.22.3' : opts.from,
    patches: NLC_PATCHES,
    intervalMs: NLC_RETRY_MS,
    nowFn: () => now,
    stampRead: () => stamp,
    stampWrite: (v) => {
      if (opts.writeThrows) throw new Error('EACCES');
      stamp = v;
      calls.writes.push(v);
    },
    startInstall: (to, dir) => {
      if (opts.installThrows) throw new Error('spawn EACCES');
      calls.installs.push([to, dir]);
    },
  };
  return { o, calls, advance: (ms) => { now += ms; }, stampNow: () => stamp };
}

test('결함 빌드(3.22.3) → 수리 빌드(3.22.4) 설치 시작 {started} · 스탬프 기입', () => {
  const h = core();
  assert.deepEqual(nlcPatchCore(h.o), { dir: h.o.dir, from: '3.22.3', to: '3.22.4', started: true });
  assert.deepEqual(h.calls.installs, [['3.22.4', 'C:\\npm\\@tobilu\\qmd']], 'qmd 디렉터리 그대로 설치에 넘어간다');
  assert.deepEqual(h.calls.writes, [String(h.o.nowFn())]);
});

test('표에 없는 버전은 불가침 — 이미 수리본·다른 빌드·모름 전부 null, 설치·스탬프 없음', () => {
  for (const from of ['3.22.4', '3.20.0', '3.22.1', null]) {
    const h = core({ from });
    assert.equal(nlcPatchCore(h.o), null, `from=${from}`);
    assert.deepEqual(h.calls.installs, [], `from=${from}`);
    assert.equal(h.stampNow(), null, `from=${from}에 스탬프를 찍으면 안 된다`);
  }
});

test('주기 안의 재호출은 {throttled} — 설치·스탬프 없음. 예방 경로는 조용, 크래시 경로만 그 사실을 말한다', () => {
  const h = core();
  nlcPatchCore(h.o);
  h.advance(NLC_RETRY_MS - 1);
  const t = nlcPatchCore(h.o);
  assert.deepEqual(t, { dir: h.o.dir, from: '3.22.3', to: '3.22.4', throttled: true, agoMs: NLC_RETRY_MS - 1 });
  assert.equal(nlcPatchStartLine(t), null, '패스의 예방 트리거는 "대상 없음"과 같은 조용함이다');
  assert.match(nlcPatchThrottleLine(t), /59분 전 시도됐다/, '크래시를 본 호출자는 "설치 진행 중·방금 실패"를 말할 수 있다');
  assert.equal(h.calls.installs.length, 1, '주기 안에 두 번 설치하지 않는다');
  assert.equal(h.calls.writes.length, 1, '스탬프도 다시 찍지 않는다 — 주기가 밀리지 않게');
  // 주기가 지나고 여전히 결함 빌드면(실패·되돌림) 다시 시도한다
  h.advance(1);
  assert.equal(nlcPatchCore(h.o).started, true);
  assert.equal(h.calls.installs.length, 2);
});

test('시계가 거꾸로 간 스탬프(미래 시각)는 못 믿는다 — 다시 본다', () => {
  const now = 1_700_000_000_000;
  const h = core({ stamp: String(now + NLC_RETRY_MS), now });
  assert.equal(nlcPatchCore(h.o).started, true);
});

test('시작조차 못 하면 수동 안내로 {manual: true} — 스탬프는 찍혀 주기 뒤 재시도', () => {
  const h = core({ installThrows: true });
  const r = nlcPatchCore(h.o);
  assert.equal(r.manual, true);
  assert.equal(r.started, undefined);
  assert.match(r.error, /spawn EACCES/);
  assert.equal(h.stampNow(), String(h.o.nowFn()));
});

test('스탬프를 못 쓰면 설치하지 않는다 — 예외가 그대로 올라간다', () => {
  const h = core({ writeThrows: true });
  assert.throws(() => nlcPatchCore(h.o), /EACCES/);
  assert.deepEqual(h.calls.installs, []);
});

// ── 대상 판정(nlcVersionOf·qmdRerankerPatchPlan) — 임시 qmd 사본 ────────────────────

// 가짜 qmd 사본 골격: <root>/@tobilu/qmd. nlc='nested'면 qmd/node_modules 바로 아래,
// 'sibling'이면 글로벌 llm-wiki 동봉 사본처럼 <root>/node_modules/node-llama-cpp에 hoist.
function fakeQmd(root, { nlc = 'nested', version = '3.22.3', qmdVersion = '2.9.0' } = {}) {
  const qmdDir = path.join(root, 'node_modules', '@tobilu', 'qmd');
  fs.mkdirSync(path.join(qmdDir, 'dist', 'cli'), { recursive: true });
  fs.writeFileSync(path.join(qmdDir, 'package.json'), JSON.stringify({ name: '@tobilu/qmd', version: qmdVersion, dependencies: { 'node-llama-cpp': '3.22.3' } }));
  const nlcDir = nlc === 'nested' ? path.join(qmdDir, 'node_modules', 'node-llama-cpp') : path.join(root, 'node_modules', 'node-llama-cpp');
  if (version) {
    fs.mkdirSync(nlcDir, { recursive: true });
    fs.writeFileSync(path.join(nlcDir, 'package.json'), JSON.stringify({ name: 'node-llama-cpp', version }));
  }
  return qmdDir;
}

test('nlcVersionOf — 중첩 사본·형제(hoist) 사본 전부 찾고, 없으면 null', () => {
  const nested = fakeQmd(tmpdir('kb-nlc-1-'));
  assert.equal(nlcVersionOf(nested), '3.22.3');
  const sibling = fakeQmd(tmpdir('kb-nlc-2-'), { nlc: 'sibling' });
  assert.equal(nlcVersionOf(sibling), '3.22.3', '형제 위치로 hoist된 n-l-c도 qmd가 해석하는 것이다');
  const none = fakeQmd(tmpdir('kb-nlc-3-'), { version: null });
  assert.equal(nlcVersionOf(none), null);
  assert.equal(nlcVersionOf(path.join(nested, 'dist', 'cli')), '3.22.3', '사본 안쪽에서 시작해도 위로 올라가 찾는다');
});

test('qmdRerankerPatchPlan — 결함 빌드만 {dir,from,to}, 가까운 중첩이 형제를 이긴다', () => {
  const root = tmpdir('kb-nlc-4-');
  const qmdDir = fakeQmd(root, { nlc: 'sibling', version: '3.22.3' });
  assert.deepEqual(qmdRerankerPatchPlan(qmdDir), { dir: path.resolve(qmdDir), from: '3.22.3', to: '3.22.4' });
  // qmd 바로 아래에 수리본이 중첩되면 그쪽이 해석된다(Node 규칙) — 패치할 것이 없다
  fs.mkdirSync(path.join(qmdDir, 'node_modules', 'node-llama-cpp'), { recursive: true });
  fs.writeFileSync(path.join(qmdDir, 'node_modules', 'node-llama-cpp', 'package.json'), JSON.stringify({ version: '3.22.4' }));
  assert.equal(qmdRerankerPatchPlan(qmdDir), null);
  assert.equal(qmdRerankerPatchPlan(fakeQmd(tmpdir('kb-nlc-5-'), { version: '3.20.0' })), null, '표 밖 빌드');
  assert.equal(qmdRerankerPatchPlan(null), null);
  // hoist된 n-l-c가 있는 트리의 자손은 그걸 해석한다(Node 규칙) — 부재는 아무것도 없는 별도 트리로 잰다
  assert.equal(qmdRerankerPatchPlan(path.join(tmpdir('kb-nlc-6-'), 'nope')), null);
});

// ── 보고 줄 ────────────────────────────────────────────────────────────────────

test('nlcPatchStartLine — 시작·수동 안내·쓰레기', () => {
  const started = nlcPatchStartLine({ dir: 'C:\\q', from: '3.22.3', to: '3.22.4', started: true });
  assert.match(started, /패치 시작.*3\.22\.3 → 3\.22\.4/);
  assert.match(started, /C:\\q/, '어느 사본인지 경로가 있어야 한다');
  assert.match(started, /끝난 뒤 첫 명령이 결과를 보고한다/, '설치가 끝나기 전의 명령은 아무것도 보고하지 않는다 — 문구가 그 약속을 정확히 말한다');
  const manual = nlcPatchStartLine({ dir: 'C:\\q', from: '3.22.3', to: '3.22.4', manual: true, error: 'spawn EACCES' });
  assert.match(manual, /시작하지 못했다\(spawn EACCES\)/);
  assert.match(manual, /cd "C:\\q" && npm i node-llama-cpp@3\.22\.4 --no-save/, '실패 줄에는 수동 명령이 있어야 한다');
  assert.equal(nlcPatchStartLine(null), null);
  assert.equal(nlcPatchStartLine({ dir: 'C:\\q', from: '3.22.3', to: '9.9.9; calc', started: true }), null, 'semver 아닌 to는 줄을 만들지 않는다');
});

test('nlcPatchThrottleLine — 방금·N분 전(내림)·쓰레기', () => {
  const base = { dir: 'C:\\q', from: '3.22.3', to: '3.22.4', throttled: true };
  assert.match(nlcPatchThrottleLine({ ...base, agoMs: 5_000 }), /CUDA 크래시 — 수리 빌드 패치는 방금 시도됐다/);
  const late = nlcPatchThrottleLine({ ...base, agoMs: NLC_RETRY_MS - 1 });
  assert.match(late, /59분 전 시도됐다/);
  assert.match(late, new RegExp(`${Math.round(NLC_RETRY_MS / 60000)}분 뒤 재시도`), '재시도 시각의 근거(전체 주기)도 함께 말한다');
  assert.equal(nlcPatchThrottleLine({ ...base, agoMs: NaN }), null);
  assert.equal(nlcPatchThrottleLine({ ...base, agoMs: undefined }), null);
  assert.equal(nlcPatchThrottleLine({ ...base, to: 'x; calc', agoMs: 1000 }), null, 'semver 아닌 to는 줄을 만들지 않는다');
  assert.equal(nlcPatchThrottleLine(null), null);
  assert.equal(nlcPatchThrottleLine({ dir: 'C:\\q', from: '3.22.3', to: '3.22.4', started: true }), null, '시작 결과에서는 나오지 않는다');
});

test('nlcPatchResultLine — 성공은 해석 버전으로 확인, 끝났는데 그대로면 성공이라고 하지 않는다', () => {
  const ok = { ok: true, to: '3.22.4', dir: 'C:\\q' };
  assert.match(nlcPatchResultLine(ok, '3.22.4'), /패치 완료.*node-llama-cpp 3\.22\.4/);
  const stale = nlcPatchResultLine(ok, '3.22.3');
  assert.match(stale, /끝났는데 node-llama-cpp는 3\.22\.3 그대로다/);
  assert.match(stale, /npm i node-llama-cpp@3\.22\.4 --no-save/, '우회된 설치에는 수동 명령이 있어야 한다');
  assert.match(nlcPatchResultLine(ok, null), /없음 그대로다/);
  const fail = nlcPatchResultLine({ ok: false, error: 'npm ERR! code EPERM', to: '3.22.4', dir: 'C:\\q' });
  assert.match(fail, /패치 실패\(npm ERR! code EPERM\)/);
  assert.match(fail, new RegExp(`${Math.round(NLC_RETRY_MS / 60000)}분 뒤 재시도`));
  assert.equal(nlcPatchResultLine(null, '3.22.4'), null);
  assert.equal(nlcPatchResultLine({ ok: 'yes' }, '3.22.4'), null);
  assert.equal(nlcPatchResultLine({ ok: true, to: 'x; calc', dir: 'C:\\q' }, 'x; calc'), null, '결과 파일의 to가 semver가 아니면 아무 말도 하지 않는다');
});

// ── 떨어진 스크립트 계약 — 조립본이 구문상 유효하고 결과 파일 계약을 지킨다 ─────────────
// stdio가 무시되는 떨어진 프로세스다: 조립 문자열의 따옴표·괄호 하나가 틀리면 아무도 모르게 죽는다.
test('떨어진 스크립트(자기 갱신·n-l-c 패치)는 구문이 유효하다', () => {
  assert.doesNotThrow(() => new vm.Script(selfUpdateScript()));
  assert.doesNotThrow(() => new vm.Script(nlcPatchScript()));
});

test('n-l-c 패치 스크립트 — cwd는 qmd 디렉터리, 결과 파일에 {ok,to,dir}/{ok:false,error}를 남긴다', () => {
  const home = tmpdir('kb-nlc-run-');
  const qmdDir = path.join(home, 'qmd');
  fs.mkdirSync(qmdDir);
  const out = path.join(home, 'patch.result');
  const env = {
    ...process.env,
    LLM_WIKI_NLC_VERSION: '3.22.4',
    LLM_WIKI_NLC_DIR: qmdDir,
    LLM_WIKI_NLC_OUT: out,
  };
  delete env.LLM_WIKI_STATE_DIR;
  // 성공: 설치 명령이 qmd 디렉터리를 cwd로 실행됐는지 파일로 증명한다(호출 쪽 cwd는 다른 곳).
  const ok = spawnSync(process.execPath, ['-e', nlcPatchScript()], {
    cwd: home, encoding: 'utf8',
    env: { ...env, LLM_WIKI_NLC_CMD: 'node -e "require(\'fs\').writeFileSync(\'probe.txt\', process.cwd())"' },
  });
  assert.equal(ok.status, 0, ok.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')), { ok: true, to: '3.22.4', dir: qmdDir });
  assert.equal(fs.readFileSync(path.join(qmdDir, 'probe.txt'), 'utf8'), qmdDir, 'npm은 qmd 디렉터리 안에서 돌아야 한다(상위면 3.22.3이 새로 중첩돼 우회된다)');
  // 실패: 종료 코드·메시지가 결과에 실린다 — 조용한 죽음이 아니라 보고할 실패다.
  const fail = spawnSync(process.execPath, ['-e', nlcPatchScript()], {
    cwd: home, encoding: 'utf8',
    env: { ...env, LLM_WIKI_NLC_CMD: 'node -e "process.exit(3)"' },
  });
  assert.equal(fail.status, 0, fail.stderr);
  const r = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.equal(r.ok, false);
  assert.equal(r.dir, qmdDir);
  assert.match(r.error, /exit 3/);
});

// ── 결합부(ensureQmdRerankerPatch) — 자식 프로세스에서 spawn을 막고 홈을 임시로 ──────────
// 진짜 spawn을 막는다(진짜 npm i 금지). USERPROFILE을 임시로 옮겨 스탬프·결과 파일이 진짜
// 홈에 남는 일을 원천 차단하고, 그 사실 자체를 단언한다.

// 자식에서 돌 runner — spawn을 가로채 기록만 하고, 호출 결과를 JSON으로 돌려준다.
const RUNNER = `
const cp = require('child_process');
global.__spawns = [];
cp.spawn = (cmd, args, opts) => { global.__spawns.push({ cmd, detached: opts.detached, env: opts.env }); return { on() {}, unref() {} }; };
const path = require('path'), fs = require('fs');
const au = require(path.join(process.env.PKG_ROOT, 'lib', 'auto-update'));
const home = require('os').homedir();
const out = { home, spawns: global.__spawns, calls: [] };
const mode = process.env.RUNNER_MODE;
const gpu = () => process.env.FAKE_GPU === '1'; // NVIDIA 게이트는 실행 환경에 기대지 않는다
if (mode === 'ensure') {
  for (const arg of JSON.parse(process.env.RUNNER_ARGS)) out.calls.push(au.ensureQmdRerankerPatch({ hasGpu: gpu, ...arg }));
} else if (mode === 'defer') {
  const qmdDir = process.env.QMD_DIR;
  out.defer = {};
  out.defer.pass = au.ensureQmdRerankerPatch({ qmdDir, defer: true, hasGpu: gpu }); // 패스: 미룬다
  out.defer.pending = au.isQmdPatchPending();
  out.defer.spawnsAfterPass = global.__spawns.length;
  out.defer.stampAfterPass = fs.existsSync(au.nlcStampPath());
  out.defer.afterCollect = au.flushQmdRerankerPatch({ qmdDir }); // 수집 뒤: 건다
  out.defer.spawnsAfterFlush = global.__spawns.length;
  out.defer.pendingAfterFlush = au.isQmdPatchPending();
  out.defer.again = au.flushQmdRerankerPatch({ qmdDir, crashed: true }); // 미뤄둔 것 없음 → 반응형(주기 안)
  out.defer.spawnsAgain = global.__spawns.length;
} else if (mode === 'defer-crash') {
  const qmdDir = process.env.QMD_DIR;
  out.defer = { call: au.ensureQmdRerankerPatch({ qmdDir, defer: true, crashed: true, hasGpu: gpu }), pending: au.isQmdPatchPending(), spawns: global.__spawns.length };
} else if (mode === 'flush') {
  const qmdDir = process.env.QMD_DIR;
  out.flush = {
    proactive: au.flushQmdRerankerPatch({ qmdDir, hasGpu: gpu }), // 미뤄둔 것 없음·크래시 아님·결함 빌드 → 예방 조건 아래서
    spawnsAfterProactive: global.__spawns.length,
    pending: au.isQmdPatchPending(),
  };
} else {
  const { search } = require(path.join(process.env.PKG_ROOT, 'lib', 'wiki-search'));
  const lines = [];
  const orig = console.log;
  console.log = (...a) => lines.push(a.join(' '));
  let r1, r2, cut;
  try { r1 = search('CUDA 크래시 패치 배선 1', {}); cut = lines.length; r2 = search('CUDA 크래시 패치 배선 2', {}); } finally { console.log = orig; }
  out.search = {
    first: { repair: r1.semantic.repair || null, collections: r1.semantic.collections.length, errors: r1.semantic.errors.length, lines: lines.slice(0, cut) },
    second: r2.semantic.repair || null, secondLines: lines.slice(cut),
  };
}
process.stdout.write(JSON.stringify(out));
`;

function runChild({ mode, home, env }) {
  const runner = path.join(home, 'runner.js');
  fs.writeFileSync(runner, RUNNER);
  const r = spawnSync(process.execPath, [runner], {
    cwd: home, encoding: 'utf8',
    env: { ...process.env, USERPROFILE: home, HOME: home, PKG_ROOT, RUNNER_MODE: mode, ...env },
  });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

test('ensureQmdRerankerPatch — 결함 빌드 사본에 패치 시작 줄·스탬프·떨어진 spawn(qmd 디렉터리 cwd)', WIN32_ONLY, () => {
  const home = tmpdir('kb-nlc-ensure-');
  const qmdDir = fakeQmd(home);
  const out = runChild({ mode: 'ensure', home, env: { RUNNER_ARGS: JSON.stringify([{ qmdDir, crashed: true }, { qmdDir, crashed: true }, { qmdDir }]) } });
  assert.equal(path.resolve(out.home), path.resolve(home), '자식의 홈이 임시여야 스탬프가 진짜 홈에 안 남는다');
  assert.match(out.calls[0], /패치 시작 — node-llama-cpp 3\.22\.3 → 3\.22\.4/);
  assert.match(out.calls[0], /백그라운드/);
  assert.match(out.calls[1], /CUDA 크래시 — 수리 빌드 패치는 방금 시도됐다/, '주기 안의 재발은 조용하지 않다 — 설치가 진행 중이라고 말한다');
  assert.equal(out.calls[2], null, '크래시가 없는 예방 경로는 주기 안에 조용하다(이 기기엔 NVIDIA가 없다)');
  assert.equal(out.spawns.length, 1, '말은 하지만 이중 설치는 하지 않는다');
  assert.equal(out.spawns[0].cmd, process.execPath);
  assert.equal(out.spawns[0].detached, true, '설치는 떨어진 프로세스다 — 동기면 명령이 몇 분 붙잡힌다');
  assert.equal(out.spawns[0].env.LLM_WIKI_NLC_CMD, 'npm i node-llama-cpp@3.22.4 --no-save --no-audit --no-fund', '매니페스트는 손상하지 않는다(--no-save)');
  assert.equal(out.spawns[0].env.LLM_WIKI_NLC_DIR, path.resolve(qmdDir));
  assert.equal(out.spawns[0].env.LLM_WIKI_NLC_VERSION, '3.22.4');
  assert.equal(out.spawns[0].env.LLM_WIKI_NLC_OUT, path.join(home, '.llm-wiki', 'auto-update', 'qmd-nlc-patch.result'));
  assert.ok(fs.existsSync(path.join(home, '.llm-wiki', 'auto-update', 'qmd-nlc-patch.attempted')), '시도 스탬프가 임시 홈에 찍혔다');
});

test('ensureQmdRerankerPatch — 불가침: 표 밖 빌드·이미 수리본·미설치는 아무것도 하지 않는다', WIN32_ONLY, () => {
  const home = tmpdir('kb-nlc-skip-');
  const fixed = fakeQmd(path.join(home, 'a'), { version: '3.22.4' });
  const other = fakeQmd(path.join(home, 'b'), { version: '3.20.0' });
  const none = fakeQmd(path.join(home, 'c'), { version: null });
  // qmdDir 없는 호출은 이 기계의 진짜 qmd를 보게 돼(실행 환경 의존) 여기 넣지 않는다.
  const out = runChild({ mode: 'ensure', home, env: { RUNNER_ARGS: JSON.stringify([{ qmdDir: fixed, crashed: true }, { qmdDir: other, crashed: true }, { qmdDir: none, crashed: true }]) } });
  assert.deepEqual(out.calls, [null, null, null]);
  assert.equal(out.spawns.length, 0);
  assert.ok(!fs.existsSync(path.join(home, '.llm-wiki')), '대상이 없으면 스탬프조차 쓰지 않는다');
});

test('불가침(예방 경로) — NVIDIA 없는 기기의 결함 빌드 사본은 크래시를 보기 전엔 손대지 않는다', WIN32_ONLY, () => {
  const home = tmpdir('kb-nlc-nogpu-');
  const qmdDir = fakeQmd(home);
  const out = runChild({ mode: 'ensure', home, env: { RUNNER_ARGS: JSON.stringify([{ qmdDir }, { qmdDir, defer: true }]) } });
  assert.deepEqual(out.calls, [null, null], '700MB를 내려받을 이유가 없다 — CUDA가 없는 기기는 이 결함을 만나지 않는다');
  assert.equal(out.spawns.length, 0);
  assert.ok(!fs.existsSync(path.join(home, '.llm-wiki', 'auto-update', 'qmd-nlc-patch.attempted')), '스탬프조차 찍지 않는다');
  // NVIDIA가 있으면 같은 호출이 예방 패치를 건다 — 결함 빌드를 해석하는 이상 크래시는 시간문제다
  const home2 = tmpdir('kb-nlc-gpu-');
  const qmdDir2 = fakeQmd(home2);
  const out2 = runChild({ mode: 'ensure', home: home2, env: { FAKE_GPU: '1', RUNNER_ARGS: JSON.stringify([{ qmdDir: qmdDir2 }]) } });
  assert.match(out2.calls[0], /패치 시작 — node-llama-cpp 3\.22\.3 → 3\.22\.4/);
  assert.equal(out2.spawns.length, 1);
});

test('ensureQmdRerankerPatch — 격리(LLM_WIKI_STATE_DIR)·옵트아웃(LLM_WIKI_NO_AUTO_UPDATE) 중엔 진짜 설치를 하지 않는다', WIN32_ONLY, () => {
  for (const gate of [{ LLM_WIKI_STATE_DIR: 'state-a' }, { LLM_WIKI_NO_AUTO_UPDATE: '1' }]) {
    const home = tmpdir('kb-nlc-gate-');
    const qmdDir = fakeQmd(home);
    const env = { ...gate, ...(gate.LLM_WIKI_STATE_DIR ? { LLM_WIKI_STATE_DIR: path.join(home, gate.LLM_WIKI_STATE_DIR) } : {}) };
    const out = runChild({ mode: 'ensure', home, env: { ...env, RUNNER_ARGS: JSON.stringify([{ qmdDir, crashed: true }]) } });
    assert.deepEqual(out.calls, [null], JSON.stringify(gate));
    assert.equal(out.spawns.length, 0, JSON.stringify(gate));
    assert.ok(!fs.existsSync(path.join(home, '.llm-wiki', 'auto-update', 'qmd-nlc-patch.attempted')), JSON.stringify(gate));
  }
});

test('배선(search) — CUDA 크래시를 본 검색이 패치를 걸고 결과 봉투·텍스트 끝에 한 줄을 싣는다', WIN32_ONLY, () => {
  const home = tmpdir('kb-nlc-search-');
  const qmdDir = fakeQmd(home);
  // findQmd가 이 사본을 고르게 한다 — CUDA로 죽고 vulkan으로만 살아나는 stub.
  fs.writeFileSync(path.join(qmdDir, 'dist', 'cli', 'qmd.js'), [
    'const args = process.argv.slice(2);',
    "if (args[0] === '--help') { console.log('qmd query <query>  - Hybrid search'); process.exit(0); }",
    "if (process.env.QMD_LLAMA_GPU !== 'vulkan') { console.error('ggml-cuda.cu:111: CUDA error: out of memory'); process.exit(127); }",
    "console.log('STUB-VULKAN-OK', args.join(' '));",
    '',
  ].join('\n'));
  const docRoot = path.join(home, 'docs');
  fs.mkdirSync(path.join(docRoot, 'raw'), { recursive: true });
  fs.mkdirSync(path.join(docRoot, 'wiki'), { recursive: true });
  const out = runChild({ mode: 'search', home, env: { QMD_CLI_PATH: path.join(qmdDir, 'dist', 'cli', 'qmd.js'), LLM_WIKI_ROOT: docRoot } });
  assert.equal(out.search.first.collections, 2, '강하 재시도는 그대로 결과를 회수한다');
  assert.equal(out.search.first.errors, 0);
  assert.match(out.search.first.repair, /패치 시작 — node-llama-cpp 3\.22\.3 → 3\.22\.4/);
  assert.match(out.search.second, /CUDA 크래시 — 수리 빌드 패치는 방금 시도됐다/, '패치 시작 직후의 재발은 조용하지 않다 — "설치 진행 중"이라고 말한다(아직 결함 빌드인 이유)');
  assert.equal(out.spawns.length, 1, '말은 하지만 이중 설치는 하지 않는다');
  assert.equal(out.spawns[0].env.LLM_WIKI_NLC_DIR, path.resolve(qmdDir), '패치 대상은 검색이 실제로 실행한 사본이다');
  const first = out.search.first.lines;
  assert.equal(first.filter(l => /패치 시작/.test(l)).length, 1, '텍스트 모드에서 패치 줄은 한 번만 찍힌다');
  assert.match(first[first.length - 1], /패치 시작/, '패치 줄은 검색 출력의 마지막 줄이다(결과 뒤에 온다)');
  assert.ok(out.search.first.lines.some(l => /STUB-VULKAN-OK/.test(l)), '강하로 회수한 결과가 먼저 찍힌다');
  assert.equal(out.search.secondLines.filter(l => /수리 빌드 패치는 방금 시도됐다/.test(l)).length, 1, '재발 검색에도 안내 줄은 한 번');
});

// ── 지연(defer → flush) — 2026-12-13 실측: 갱신 뒤 첫 명령이 search일 때 패스가 즉시 띄운 설치와
// 같은 명령의 qmd가 경주해 "모듈 없음·빌드 실패" 스택과 시맨틱 결과 0으로 끝났다(설명 줄도 없음).

test('지연 — 패스는 시작을 미루고(스탬프는 찍고) 수집 뒤 flush가 건다; 그 뒤의 크래시는 안내만', WIN32_ONLY, () => {
  const home = tmpdir('kb-nlc-defer-');
  const qmdDir = fakeQmd(home);
  const out = runChild({ mode: 'defer', home, env: { QMD_DIR: qmdDir, FAKE_GPU: '1' } });
  const d = out.defer;
  assert.equal(d.pass, null, '패스 안에서는 아무 말도 하지 않는다 — 시작 줄은 수집 뒤에 온다');
  assert.equal(d.pending, true, '검색이 "결함 빌드 위, 패치 대기 중"임을 알 수 있어야 한다');
  assert.equal(d.spawnsAfterPass, 0, '패스 안에서 설치를 띄우면 같은 명령의 qmd와 경주한다');
  assert.equal(d.stampAfterPass, true, '스탬프는 미루는 시점에 찍힌다 — 이중 시도 방지');
  assert.match(d.afterCollect, /패치 시작 — node-llama-cpp 3\.22\.3 → 3\.22\.4/);
  assert.equal(d.spawnsAfterFlush, 1);
  assert.equal(d.pendingAfterFlush, false);
  assert.match(d.again, /CUDA 크래시 — 수리 빌드 패치는 방금 시도됐다/, '미뤄둔 것이 없는 flush는 반응형 트리거다');
  assert.equal(d.spawnsAgain, 1);
  assert.equal(out.spawns[0].cmd, process.execPath);
  assert.equal(out.spawns[0].env.LLM_WIKI_NLC_DIR, path.resolve(qmdDir));
  assert.equal(out.spawns[0].env.LLM_WIKI_NLC_VERSION, '3.22.4');
});

test('지연 — 크래시를 본 호출은 미루지 않는다(지금 건다)', WIN32_ONLY, () => {
  const home = tmpdir('kb-nlc-defer-crash-');
  const qmdDir = fakeQmd(home);
  const out = runChild({ mode: 'defer-crash', home, env: { QMD_DIR: qmdDir } });
  assert.match(out.defer.call, /패치 시작/);
  assert.equal(out.defer.pending, false);
  assert.equal(out.defer.spawns, 1);
});

test('flush — 미뤄둔 것이 없으면: 결함 빌드 + NVIDIA면 예방 패치, 그 밖은 아무것도 안 한다', WIN32_ONLY, () => {
  const home = tmpdir('kb-nlc-flush-');
  const qmdDir = fakeQmd(path.join(home, 'a'));
  const out = runChild({ mode: 'flush', home, env: { QMD_DIR: qmdDir } });
  assert.deepEqual(out.flush, { proactive: null, spawnsAfterProactive: 0, pending: false }, 'NVIDIA 없는 기기');
  const home2 = tmpdir('kb-nlc-flush-gpu-');
  const fixed = fakeQmd(path.join(home2, 'a'), { version: '3.22.4' });
  const outFixed = runChild({ mode: 'flush', home: home2, env: { QMD_DIR: fixed, FAKE_GPU: '1' } });
  assert.equal(outFixed.flush.proactive, null, '이미 수리본');
  assert.equal(outFixed.spawns.length, 0);
  const home3 = tmpdir('kb-nlc-flush-gpu2-');
  const outGpu = runChild({ mode: 'flush', home: home3, env: { QMD_DIR: fakeQmd(path.join(home3, 'a')), FAKE_GPU: '1' } });
  assert.match(outGpu.flush.proactive, /패치 시작/, '되돌려진 사본(레포 npm install 뒤 등)은 다음 qmd 명령이 다시 건다 — 크래시를 기다리지 않는다');
  assert.equal(outGpu.spawns.length, 1);
});

// bin 끝단(패스 → 디스패치 → flush) — 설치가 qmd가 전부 끝난 뒤에 뜨고, 대기 중인 검색은
// 처음부터 vulkan이라 크래시 추적이 없다. preload가 spawn과 NVIDIA 질의만 가로채고 순서를 기록한다.
const PRELOAD = `
const cp = require('child_process'), fs = require('fs');
const log = process.env.TRACE;
cp.spawn = (cmd, args, opts) => { fs.appendFileSync(log, 'SPAWN ' + opts.env.LLM_WIKI_NLC_VERSION + '\\n'); return { on() {}, unref() {} }; };
const real = cp.spawnSync;
cp.spawnSync = (cmd, ...rest) => cmd === 'nvidia-smi' ? { status: 0, error: null } : real(cmd, ...rest);
`;
const STUB_QMD = [
  "const fs = require('fs');",
  'const args = process.argv.slice(2);',
  "if (args[0] === '--help') { console.log('qmd query <query>  - Hybrid search'); process.exit(0); }",
  "fs.appendFileSync(process.env.TRACE, 'QMD ' + (process.env.QMD_LLAMA_GPU || 'cuda') + '\\n');",
  "if (process.env.QMD_LLAMA_GPU !== 'vulkan') { console.error('ggml-cuda.cu:111: CUDA error: out of memory'); process.exit(127); }",
  "console.log('STUB-VULKAN-OK');",
  '',
].join('\n');

// 임시 레포 + 임시 홈(진짜 패스·진짜 스탬프 경로, 네트워크 호출은 스탬프로 막는다).
function freshDevice({ synced = false } = {}) {
  const home = tmpdir('kb-nlc-device-');
  const repo = path.join(home, 'repo');
  const docRoot = path.join(repo, 'docs');
  fs.mkdirSync(path.join(docRoot, 'raw'), { recursive: true });
  fs.mkdirSync(path.join(docRoot, 'wiki'), { recursive: true });
  require('../lib/kanban').scaffold(docRoot);
  const qmdDir = fakeQmd(home);
  fs.writeFileSync(path.join(qmdDir, 'dist', 'cli', 'qmd.js'), STUB_QMD);
  const trace = path.join(home, 'trace.txt');
  fs.writeFileSync(trace, '');
  const preload = path.join(home, 'preload.js');
  fs.writeFileSync(preload, PRELOAD);
  const auDir = path.join(home, '.llm-wiki');
  // 레지스트리 질의 없이 패스를 지나게 하는 스탬프들 — qmd 동반 갱신·자기 갱신은 "오늘 처리됨".
  withEnv({ LLM_WIKI_STATE_DIR: auDir }, () => {
    const au = require('../lib/auto-update');
    for (const [p, v] of [[qmdStampPath(), PKG_VERSION], [selfUpdateStampPath(), String(Date.now())], ...(synced ? [[stampPath(repo), PKG_VERSION]] : [])]) {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, v);
    }
  });
  const env = { ...process.env, USERPROFILE: home, HOME: home, TRACE: trace, QMD_CLI_PATH: path.join(qmdDir, 'dist', 'cli', 'qmd.js') };
  delete env.LLM_WIKI_STATE_DIR;
  delete env.LLM_WIKI_NO_AUTO_UPDATE;
  delete env.LLM_WIKI_ROOT;
  return { home, repo, trace, preload, env, qmdDir };
}

const readTrace = f => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean);

test('bin 끝단 — 갱신 뒤 첫 명령이 search: 설치는 qmd가 전부 끝난 뒤 뜨고 검색은 처음부터 vulkan', WIN32_ONLY, () => {
  const d = freshDevice();
  const r = spawnSync(process.execPath, ['-r', d.preload, path.join(PKG_ROOT, 'bin', 'llm-wiki.js'), 'search', '첫 검색 패치 대기'],
    { cwd: d.repo, env: d.env, encoding: 'utf8', timeout: 120000 });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(readTrace(d.trace), ['QMD vulkan', 'QMD vulkan', 'SPAWN 3.22.4'],
    '컬렉션 2개가 vulkan으로 끝난 뒤에야 설치가 뜬다 — CUDA 시도도, 설치 먼저도 없다');
  assert.ok(!/CUDA error/.test(r.stdout), `알고 있는 결함 빌드를 CUDA로 돌려 크래시 추적을 보이면 안 된다: ${r.stdout.slice(-400)}`);
  assert.ok(!/QMD error/.test(r.stdout), r.stdout.slice(-400));
  const lines = r.stdout.split('\n').filter(l => /패치 시작/.test(l));
  assert.equal(lines.length, 1, '시작 줄은 한 번 — 수집 뒤');
  assert.match(r.stdout.trimEnd().split('\n').pop(), /패치 시작 — node-llama-cpp 3\.22\.3 → 3\.22\.4/, '검색 출력의 마지막 줄이 시작 줄이다');
  assert.ok(/STUB-VULKAN-OK/.test(r.stdout), '결과는 회수된다');
});

test('bin 끝단 — compile index도 qmd를 쓴다: 미뤄둔 설치는 명령이 끝난 뒤에 뜬다', WIN32_ONLY, () => {
  const d = freshDevice();
  const r = spawnSync(process.execPath, ['-r', d.preload, path.join(PKG_ROOT, 'bin', 'llm-wiki.js'), 'compile', 'list'],
    { cwd: d.repo, env: d.env, encoding: 'utf8', timeout: 120000 });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(readTrace(d.trace), ['SPAWN 3.22.4']);
  assert.match(r.stdout.trimEnd().split('\n').pop(), /패치 시작 — node-llama-cpp 3\.22\.3 → 3\.22\.4/, '명령 출력 뒤, 마지막 줄');
});

// ── 배선(maybeAutoUpdate) — 임시 레포 + 격리 state, in-process (자기 갱신 테스트와 같은 골격) ──

function makeRepo() {
  const tmp = tmpdir('kb-nlc-wire-');
  const docRoot = path.join(tmp, 'docs');
  fs.mkdirSync(path.join(docRoot, 'wiki'), { recursive: true });
  require('../lib/kanban').scaffold(docRoot);
  return { tmp, docRoot, state: tmpdir('kb-nlc-wire-state-') };
}

function cleanup(...dirs) {
  for (const d of dirs) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* 정리 실패는 무시 */ }
  }
}

function withEnv(env, fn) {
  const prev = {};
  for (const k of Object.keys(env)) prev[k] = process.env[k];
  Object.assign(process.env, env);
  try { return fn(); } finally {
    for (const k of Object.keys(env)) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
  }
}

// 레포 스탬프를 실행 버전으로 맞춘다 — 자동 반영 패스가 도는 않는 "정상 상태".
function markSynced(b) {
  withEnv({ LLM_WIKI_STATE_DIR: b.state }, () => {
    const sp = stampPath(b.tmp);
    fs.mkdirSync(path.dirname(sp), { recursive: true });
    fs.writeFileSync(sp, PKG_VERSION);
  });
}

function runIsolated(b, { env = {}, deps } = {}) {
  const lines = [];
  const cwd = process.cwd();
  process.chdir(b.tmp);
  try {
    withEnv({ LLM_WIKI_ROOT: b.docRoot, LLM_WIKI_STATE_DIR: b.state, ...env }, () => {
      const orig = console.log;
      console.log = (...a) => lines.push(a.join(' '));
      try { maybeAutoUpdate(deps); } finally { console.log = orig; }
    });
  } finally { process.chdir(cwd); }
  return lines;
}

const STARTED = '  · qmd 리랭커 수리 빌드 패치 시작 — node-llama-cpp 3.22.3 → 3.22.4 (C:\\\\q, 백그라운드 — 끝난 뒤 첫 명령이 결과를 보고한다)';
const DONE = '  · qmd 리랭커 수리 빌드 패치 완료 — node-llama-cpp 3.22.4 (CUDA 리랭크 크래시 수리, 다음 검색부터 적용)';

test('배선 — qmd를 쓰는 명령(search·compile)만 defer:true로 부르고 그 밖은 defer:false', () => {
  const b = makeRepo();
  const b2 = makeRepo();
  try {
    const seen = [];
    const spy = (arg) => { seen.push(arg); return null; };
    runIsolated(b, { deps: { selfUpdate: () => null, qmdRerankerPatch: spy, deferQmdPatch: true } });
    runIsolated(b2, { deps: { selfUpdate: () => null, qmdRerankerPatch: spy } });
    assert.deepEqual(seen, [{ defer: true }, { defer: false }]);
  } finally { cleanup(b.tmp, b.state, b2.tmp, b2.state); }
});

test('배선 — 정상 상태(스탬프 == 버전, 패스 스킵)에서도 떨어진 패치의 결과 줄은 나온다', () => {
  const b = makeRepo();
  try {
    markSynced(b);
    const lines = runIsolated(b, { deps: { selfUpdate: () => null, reportQmdPatch: () => DONE } });
    assert.deepEqual(lines, [DONE], '패스는 조용히 지나가고 결과 줄만');
  } finally { cleanup(b.tmp, b.state); }
});

test('배선 — 패치 예방 트리거는 동반 갱신 뒤 패스 안에서, 결과 보고는 패스 앞에서', () => {
  const b = makeRepo();
  try {
    const lines = runIsolated(b, { deps: { selfUpdate: () => null, reportQmdPatch: () => DONE, qmdRerankerPatch: () => STARTED } });
    assert.equal(lines[0], DONE, '결과 줄이 먼저');
    assert.equal(lines.filter(l => l === STARTED).length, 1, '패치 시작 줄은 한 번');
    assert.ok(lines.indexOf(STARTED) < lines.findIndex(l => /자동 반영/.test(l)), '패치 시작 줄은 qmd 줄들과 붙어 패스 요약 줄 앞에 온다');
    // 패스가 도는 첫 명령(스탬프 없음)에서 시작 줄이 나온다
    const b2 = makeRepo();
    try {
      assert.ok(runIsolated(b2, { deps: { selfUpdate: () => null, qmdRerankerPatch: () => STARTED } }).includes(STARTED));
    } finally { cleanup(b2.tmp, b2.state); }
  } finally { cleanup(b.tmp, b.state); }
});

test('배선 — 대상 없음(null)은 아무 말도 하지 않는다', () => {
  const b = makeRepo();
  try {
    markSynced(b);
    assert.deepEqual(runIsolated(b, { deps: { selfUpdate: () => null, reportQmdPatch: () => null, qmdRerankerPatch: () => null } }), []);
  } finally { cleanup(b.tmp, b.state); }
});

test('옵트아웃 — autoUpdate:false·LLM_WIKI_NO_AUTO_UPDATE=1이면 패치 확인·결과 보고조차 부르지 않는다', () => {
  const b = makeRepo();
  try {
    fs.writeFileSync(path.join(b.tmp, 'llm-wiki.config.json'), JSON.stringify({ autoUpdate: false }));
    let called = 0;
    const deps = { reportQmdPatch: () => { called += 1; return DONE; }, qmdRerankerPatch: () => { called += 1; return STARTED; } };
    runIsolated(b, { deps });
    assert.equal(called, 0);
    fs.rmSync(path.join(b.tmp, 'llm-wiki.config.json'));
    runIsolated(b, { env: { LLM_WIKI_NO_AUTO_UPDATE: '1' }, deps });
    assert.equal(called, 0);
  } finally { cleanup(b.tmp, b.state); }
});

test('격리 — LLM_WIKI_STATE_DIR 중엔 진짜 패치 경로가 스탬프·결과 파일을 남기지 않는다', () => {
  const b = makeRepo();
  try {
    const lines = runIsolated(b, { deps: { selfUpdate: () => null } }); // 주입 없음 — 진짜 ensureQmdRerankerPatch·reportQmdPatch 경로
    assert.ok(!lines.some(l => /리랭커/.test(l)), `격리 중 패치 줄이 나오면 안 된다: ${JSON.stringify(lines)}`);
    withEnv({ LLM_WIKI_STATE_DIR: b.state }, () => {
      assert.ok(!fs.existsSync(nlcStampPath()), '격리 state에 패치 시도 스탬프가 있으면 안 된다');
      assert.ok(!fs.existsSync(nlcResultPath()));
    });
  } finally { cleanup(b.tmp, b.state); }
});

test('격리 — STATE_DIR 밀폐로 spawn되는 bin 명령은 패치 스탬프를 남기지 않는다', () => {
  const b = makeRepo();
  try {
    const r = spawnSync('node', [path.join(PKG_ROOT, 'bin', 'llm-wiki.js'), 'board'], {
      cwd: b.tmp, encoding: 'utf8',
      env: { ...process.env, LLM_WIKI_ROOT: b.docRoot, LLM_WIKI_STATE_DIR: b.state },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(!/리랭커/.test(r.stdout), `격리 중 패치 보고가 나오면 안 된다: ${r.stdout}`);
    withEnv({ LLM_WIKI_STATE_DIR: b.state }, () => {
      assert.ok(!fs.existsSync(nlcStampPath()));
    });
  } finally { cleanup(b.tmp, b.state); }
});
