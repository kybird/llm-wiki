// Fresh-device rehearsal for the qmd reranker repair patch (2026-12-13).
//
// Plays the consumer's first command right after `npm update`, on the INSTALLED packed
// artifact, with real state dir, real qmd and a real detached install — the path unit
// and wiring tests cannot reach. On a machine that is already patched the patch trigger
// never fires ("nothing to patch"), so the precondition has to be put back first:
//
//   1. pack + install into a throwaway prefix (or reuse the release smoke's prefix):
//        npm pack --pack-destination <dir>
//        npm install -g --prefix <prefix> --omit=optional <dir>/kybird-llm-wiki-<v>.tgz
//   2. put the defect back (global qmd copy, ~10s when the tarball is in the npm cache):
//        cd "$(npm root -g)/@tobilu/qmd" && npm i node-llama-cpp@3.22.3 --no-save
//   3. remove this repo's sync stamp so the pass runs like a first command, then:
//        node rehearsal-fresh-device.js <prefix>/llm-wiki.cmd <repo> <outDir> <label> [search|board]
//
// What it does to the machine: backdates the patch attempt stamp (~/.llm-wiki), runs one
// command through the packed CLI in <repo> (a search appends one line to
// docs/raw/search-queries.jsonl — restore it), then waits for the detached install's
// result and runs one more command to capture the completion report. The patched build
// leaves the global qmd copy on node-llama-cpp 3.22.4 again. While step 2 is in effect
// every search on this machine runs on the defective build.
//
// Read the result by the real crash signature (ggml-cuda.cu:<line>: CUDA error), not by
// the substring "CUDA error" — search results quote knowledge docs that contain it.
const { spawnSync, execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const [shim, repo, outDir, label, first = 'search'] = process.argv.slice(2);
if (!label) { console.error('usage: node rehearsal-fresh-device.js <shimCmd> <repo> <outDir> <label> [search|board]'); process.exit(1); }
const qmdDir = path.join(execSync('npm root -g', { encoding: 'utf8' }).trim(), '@tobilu', 'qmd');
const state = path.join(os.homedir(), '.llm-wiki', 'auto-update');
const nlcStamp = path.join(state, 'qmd-nlc-patch.attempted');
const nlcResult = path.join(state, 'qmd-nlc-patch.result');
const repoStamp = path.join(state, crypto.createHash('md5').update(path.resolve(repo)).digest('hex').slice(0, 16) + '.version');

const env = { ...process.env };
delete env.LLM_WIKI_STATE_DIR;
delete env.LLM_WIKI_NO_AUTO_UPDATE;
const quote = a => (/[\s"^&|<>()]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a);
const run = (args, timeout) => spawnSync([shim, ...args.map(quote)].join(' '), {
  cwd: repo, env, encoding: 'utf8', shell: true, timeout, maxBuffer: 64 * 1024 * 1024,
});

fs.mkdirSync(outDir, { recursive: true });
const logFile = path.join(outDir, label + '-log.txt');
const clock = () => new Date().toTimeString().slice(0, 8);
const log = (...a) => { const s = a.join(' '); console.log(s); fs.appendFileSync(logFile, s + '\n'); };
const read = p => { try { return fs.readFileSync(p, 'utf8').trim(); } catch { return 'none'; } };
const nlcVer = () => { try { return JSON.parse(fs.readFileSync(path.join(qmdDir, 'node_modules', 'node-llama-cpp', 'package.json'), 'utf8')).version; } catch { return 'MISSING'; } };
const cudaDll = () => fs.existsSync(path.join(qmdDir, 'node_modules', '@node-llama-cpp', 'win-x64-cuda', 'bins', 'win-x64-cuda', 'ggml-cuda.dll'));
// in-flux markers: npm retires the old dir under a dotted name before swapping the new one in
const flux = () => {
  const out = [];
  for (const d of ['node_modules', path.join('node_modules', '@node-llama-cpp')]) {
    try { for (const n of fs.readdirSync(path.join(qmdDir, d))) if (n.startsWith('.')) out.push(n.slice(0, 28)); } catch { /* gone mid-swap */ }
  }
  return out.join('|') || '-';
};
const PS = `Get-CimInstance Win32_Process -Filter "name='node.exe'" | Where-Object { $_.CommandLine -match 'qmd|npm|llm-wiki' } | ForEach-Object { "$($_.ProcessId):" + ($_.CommandLine -replace '\\s+',' ').Substring(0,[Math]::Min(70,$_.CommandLine.Length)) }`;
const procs = () => {
  const r = spawnSync('powershell', ['-NoProfile', '-Command', PS], { encoding: 'utf8', timeout: 20000 });
  return (r.stdout || '').split('\n').map(s => s.trim()).filter(Boolean);
};
const sampleFile = path.join(outDir, label + '-samples.txt');
const sample = tag => {
  const ps = procs();
  const line = `${clock()} ${tag} nlc=${nlcVer()} cudaDll=${cudaDll()} flux=${flux()} procs=${ps.length ? ps.join(' ¦ ') : '-'}`;
  fs.appendFileSync(sampleFile, line + '\n');
};

// ── phase 0: state before ──
log('[0]', clock(), `repo stamp=${read(repoStamp)} nlc stamp=${read(nlcStamp)} result=${read(nlcResult)} nlc=${nlcVer()}`);
fs.writeFileSync(nlcStamp, String(Date.now() - 2 * 3600 * 1000)); // lift the 60 min retry throttle
const query = `워치독 판정 첫 줄 계약 ${label} ${Date.now()}`; // unique — qmd caches rerank results per query

// ── phase 1: first command after the update ──
const t1 = Date.now();
if (first === 'search') {
  // run async so the in-flight state can be sampled while the command works
  // one command string — shell:true joins array args with spaces, and an unquoted
  // multi-word query would reach the CLI as separate arguments
  const cp = require('child_process').spawn(`"${shim}" search "${query}"`, { cwd: repo, env, shell: true });
  let out = '';
  cp.stdout.on('data', d => { out += d; });
  cp.stderr.on('data', d => { out += d; });
  const timer = setInterval(() => sample('during'), 3000);
  cp.on('close', code => {
    clearInterval(timer);
    const sec = ((Date.now() - t1) / 1000).toFixed(1);
    fs.writeFileSync(path.join(outDir, label + '-search.out'), out);
    log('[1] search exit', code, 'in', sec + 's', '| out lines', out.split('\n').length, '| result now=' + read(nlcResult), '| nlc stamp=' + read(nlcStamp), '| nlc=' + nlcVer());
    after();
  });
} else {
  const r = run(['board'], 600000);
  fs.writeFileSync(path.join(outDir, label + '-first.out'), (r.stdout || '') + '\n--- stderr ---\n' + (r.stderr || ''));
  log('[1]', first, 'exit', r.status, 'in', ((Date.now() - t1) / 1000).toFixed(1) + 's', '| result now=' + read(nlcResult), '| nlc stamp=' + read(nlcStamp), '| nlc=' + nlcVer());
  after();
}

function after() {
  // ── phase 2: wait for the detached install's result ──
  const t2 = Date.now();
  while (!fs.existsSync(nlcResult) && Date.now() - t2 < 1500000) {
    sample('wait');
    spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},3000)']);
  }
  log('[2] result after', ((Date.now() - t2) / 1000).toFixed(0) + 's', '=', read(nlcResult), '| nlc=' + nlcVer());
  // ── phase 3: next command reports ──
  const t3 = Date.now();
  const b = run(['board'], 300000);
  fs.writeFileSync(path.join(outDir, label + '-board.out'), (b.stdout || '') + '\n--- stderr ---\n' + (b.stderr || ''));
  log('[3] board exit', b.status, 'in', ((Date.now() - t3) / 1000).toFixed(1) + 's', '| patch lines:', (b.stdout || '').split('\n').filter(l => /패치/.test(l)).map(l => l.trim()).join(' / ') || '(none)');
  // ── phase 4: the command after that is silent ──
  const b2 = run(['board'], 300000);
  log('[4] board again patch lines =', (b2.stdout || '').split('\n').filter(l => /패치/.test(l)).length, '| result file =', read(nlcResult), '| nlc=' + nlcVer());
}
