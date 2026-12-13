// npm 업데이트 자동 반영 (README "Updating").
// 설치된 패키지 버전과 이 레포가 마지막으로 동기화한 버전이 다르면, init과 같은
// 마커 인식 동기화(syncCopies)를 자동으로 돈다 — 사본(skills/·scripts/·githooks)은
// 버전이 바뀐 뒤 다음 어떤 명령에서든 따라온다. 글로벌 설치본 자신도 레지스트리가
// 앞서면 스스로 끌어올린다(자기 갱신 — 파일 아래쪽 selfUpdate).
//
// 버전 스탬프는 사용자 홈(~/.llm-wiki/auto-update/<레포경로해시>.version)에 둔다 —
// 소비 리포의 커밋 트리를 오염시키지 않고, git 없는 디렉터리에서도 동작한다.
// LLM_WIKI_STATE_DIR로 위치를 바꿀 수 있다(테스트 밀폐용).
// 어떤 실패든 조용히 넘어간다 — 갱신 실패가 명령 자체를 막으면 안 된다.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execSync, spawn, spawnSync } = require('child_process');
const { findDocRoot, loadConfig } = require('./find-doc-root');
const { syncCopies } = require('./init');
const { findQmd } = require('./find-qmd');
// compareVersions는 lib/version-cmp.js로 추출(2026-11-23) — find-qmd와 공유.
// 아래 module.exports에서 그대로 재수출한다(기존 require 경로 호환).
const { compareVersions } = require('./version-cmp');
const { name: PKG_NAME, version: PKG_VERSION } = require('../package.json');

function stateDir() {
  return process.env.LLM_WIKI_STATE_DIR || path.join(os.homedir(), '.llm-wiki');
}

function stampPath(repoRoot) {
  // resolve로 정규화해 해시 — 슬래시/백슬래시 모양 차이가 키를 갈라놓지 않게.
  const key = crypto.createHash('md5').update(path.resolve(repoRoot)).digest('hex').slice(0, 16);
  return path.join(stateDir(), 'auto-update', `${key}.version`);
}

function readStamp(p) {
  try {
    return fs.readFileSync(p, 'utf8').trim();
  } catch {
    return null;
  }
}

// 명령 디스패치 직전에 부른다. docRoot를 (있다면) findDocRoot로 스스로 정한다.
// deps.selfUpdate·deps.reportSelfUpdate — 테스트 주입점(네트워크·설치 없이 배선을
// 검증한다). 생략하면 진짜 경로.
function maybeAutoUpdate(deps = {}) {
  try {
    const docRoot = findDocRoot();
    const root = path.dirname(path.resolve(docRoot));

    // init된 흔적이 없는 디렉터리에서는 아무것도 쓰지 않는다 — 모르는 리포 오염 금지.
    // (findDocRoot의 cwd/docs 폴백이 낯선 디렉터리를 돌려줄 수 있다.)
    // docs/가 정본, doc/은 레거시(마이그레이션 전·옵트아웃) — 양쪽 다 흔적으로 인정.
    const initMark =
      fs.existsSync(path.join(root, 'docs', 'kanban')) ||
      fs.existsSync(path.join(root, 'docs', 'wiki')) ||
      fs.existsSync(path.join(root, 'doc', 'kanban')) ||
      fs.existsSync(path.join(root, 'doc', 'wiki'));
    if (!initMark) return;

    const cfg = loadConfig(docRoot); // 설정 파일은 레포 루트 — 레이아웃 무관
    if (cfg.autoUpdate === false) return; // 옵트아웃 — init 재실행으로만 갱신
    if (process.env.LLM_WIKI_NO_AUTO_UPDATE === '1') return; // 일회성 끄기

    // 기계의 프로젝트 등록부 — monitor --all(플릿)이 이 머신의 보드들을 아는
    // 길이다. 버전 동기화와 무관하게 매번 갱신한다(마지막 본 시각 포함).
    recordProject(docRoot, cfg);

    // 자기 갱신(기계 단위·하루 1회) — 레포 스탬프 조기 반환보다 앞에 둔다: 스큐가 있는
    // 정상 상태(스탬프 == 실행 버전)가 정작 갱신이 필요한 상태다.
    // 먼저 저번 갱신의 결과를 한 번 보고하고(떨어진 프로세스가 파일로 남긴다), 이번 갱신을
    // 시작한다. 둘 다 비대상·실패는 조용히 지나간다.
    const reported = (deps.reportSelfUpdate || reportSelfUpdate)();
    if (reported) console.log(reported);
    const su = (deps.selfUpdate || selfUpdate)();
    if (su && su.to) {
      if (su.started) {
        console.log(`  · llm-wiki v${su.from} → v${su.to} 자동 갱신 시작(백그라운드 — 다음 명령부터 새 버전)`);
      } else if (su.manual) {
        console.log(
          `  ⚠ llm-wiki 스큐 — 실행 v${su.from}, npm 최신 v${su.to}. 자동 갱신을 시작하지 못했다` +
          `(${su.error}). 수동: npm update -g ${PKG_NAME}`
        );
      }
    }

    // 떨어진 qmd 리랭커 패치의 결과 보고 — 설치가 백그라운드라 끝난 뒤의 첫 명령이 말한다.
    // 스탬프 조기 반환 앞: 이미 동기화된 레포에서 끝나는 일이 보고 없이 묻히면 안 된다.
    const nlcReported = (deps.reportQmdPatch || reportQmdPatch)();
    if (nlcReported) console.log(nlcReported);

    const sp = stampPath(root);
    if (readStamp(sp) === PKG_VERSION) return; // 이 버전으로 이미 동기화됨

    const copies = syncCopies(root, { apply: true, config: cfg });
    const actions = [...copies.skills, ...copies.scripts, ...copies.hooks, ...copies.agents];
    const changed = actions.filter(a => a.status === 'updated' || a.status === 'copied' || a.status === 'injected');
    const userModified = actions.filter(a => a.status === 'user-modified').length;
    const diverged = actions.filter(a => a.status === 'diverged');

    fs.mkdirSync(path.dirname(sp), { recursive: true });
    fs.writeFileSync(sp, PKG_VERSION);

    // qmd 동반 갱신(기계 단위) — 미설치·최신·이번 버전 처리 완료면 조용히 지나간다.
    // 실패는 경고 한 줄로 끝내되 기계 스탬프를 찍지 않아 다음 레포·명령에서 재시도한다.
    const qmd = syncQmd();
    if (qmd && qmd.to) {
      console.log(`  · qmd ${qmd.from} → ${qmd.to} 갱신(npm i -g 동반 — win32 CUDA 리랭커 크래시 예방)`);
    }
    if (qmd && qmd.error) {
      console.log(`  ⚠ qmd 동반 갱신 실패(${qmd.error}) — 다음 기회 재시도. 수동: npm i -g @tobilu/qmd@latest`);
    }

    // qmd 리랭커 수리 빌드 패치(아래 nlc 절) — 기계마다 qmd에 손대는 경로가 이 패스 하나라
    // 여기서 건다. 동반 갱신 뒤: qmd를 막 재설치했다면 고정 빌드(결함)로 돌아간 참이다.
    // qmd를 쓰는 명령(search·compile index)은 시작을 미룬다 — 자기 설치와 경주하지 않는다.
    const nlc = (deps.qmdRerankerPatch || ensureQmdRerankerPatch)({ defer: !!deps.deferQmdPatch });
    if (nlc) console.log(nlc);

    // 조용한 no-op 금지(계약): 뭘 바꿨는지 한 줄로 말한다. 바뀐 게 없으면 침묵.
    if (changed.length > 0) {
      const updated = changed.filter(a => a.status === 'updated').length;
      const injected = changed.filter(a => a.status === 'injected').length;
      const copied = changed.length - updated - injected;
      const agentsNote = injected > 0 ? ` · AGENTS.md 섹션 주입 ${injected}` : '';
      const skipped = userModified > 0 ? ` · 사용자 수정본 건너뜀 ${userModified}` : '';
      const divergedNote = diverged.length > 0 ? ` · 버전 분기 건너뜀 ${diverged.length}` : '';
      console.log(
        `llm-wiki v${PKG_VERSION}: npm 업데이트 자동 반영 — 사본 갱신 updated ${updated} · copied ${copied}${agentsNote}${skipped}${divergedNote}` +
        ` (상세: llm-wiki init --check)`
      );
    }
    // 분기는 바꾼 게 없어도 침묵하면 안 된다 — 되돌림 사고의 후보 알림이다.
    if (diverged.length > 0) {
      const rels = [...new Set(diverged.map(a => a.rel))];
      console.log(
        `  ⚠ 버전 분기(같은 버전 번호·내용 상이, 로컬 진화 의심 — 덮지 않았음): ${rels.join(', ')} — llm-wiki init --check`
      );
    }
  } catch {
    // 자동 갱신은 부가 기능이다 — 어떤 실패든 명령을 막지 않는다.
  }
}

// ── 기계의 프로젝트 등록부 (monitor --all 플릿의 발견 소스) ─────────────────
// <stateDir>/projects.json — { "<리포 절대경로>": { name, docRoot, lastSeen } }.
// 능동 명령(maybeAutoUpdate)과 monitor 시작이 매번 갱신한다. 플릿은 파일이
// 정본인 보드들을 직접 읽으므로, 이 등록부는 "어떤 프로젝트가 이 머신에 사나"의
// 유일한 목록이다 — 스탬프 해시는 경로를 못 되돌려서 이 용도로 못 쓴다.
function registryPath() {
  return path.join(stateDir(), 'projects.json');
}

function recordProject(docRoot, cfg) {
  try {
    const root = path.dirname(path.resolve(docRoot));
    const name = (cfg && cfg.projectName) || path.basename(root);
    let data = {};
    try { data = JSON.parse(fs.readFileSync(registryPath(), 'utf8')); } catch { /* 없음 — 첫 등록 */ }
    data[root] = { name, docRoot: path.resolve(docRoot), lastSeen: new Date().toISOString() };
    fs.mkdirSync(stateDir(), { recursive: true });
    fs.writeFileSync(registryPath(), JSON.stringify(data, null, 2) + '\n');
  } catch {
    // 등록부는 부가 기능이다 — 실패가 명령을 막지 않는다(maybeAutoUpdate와 같은 규칙).
  }
}

function readProjects() {
  try {
    const data = JSON.parse(fs.readFileSync(registryPath(), 'utf8'));
    return Object.values(data)
      .filter(p => p && p.docRoot && fs.existsSync(path.join(p.docRoot, 'kanban')))
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  } catch {
    return [];
  }
}

// 프로젝트의 마지막 방문 시각(epoch ms) — 워치독의 생존 신호 하나(읽기 전용). 능동 명령과
// monitor 시작이 recordProject로 갱신한다: "누군가 최근에 이 프로젝트에서 llm-wiki를 썼다"는
// 카드 없이 작업 중인 사람·세션도 잡는다. 등록부가 없거나 항목이 없으면 null.
// 키는 recordProject와 같다(<docRoot의 부모> 절대경로). auto-update를 끈 레포에서는 갱신되지
// 않아 이 신호만 조용히 빠진다 — 판정의 나머지 신호로 서로를 덮는다.
function projectLastSeen(repoRoot) {
  try {
    const data = JSON.parse(fs.readFileSync(registryPath(), 'utf8'));
    const hit = data[path.resolve(repoRoot)];
    const ms = hit && hit.lastSeen ? Date.parse(hit.lastSeen) : NaN;
    return Number.isNaN(ms) ? null : ms;
  } catch {
    return null;
  }
}

// ── qmd 동반 갱신 (2026-11-21, 사용자 결정 B안) ─────────────────────────────
// llm-wiki 업데이트의 자동 반영 패스가 설치된 qmd도 최신으로 끌어올린다. qmd의
// 상위 호환 업데이트가 win32 CUDA 리랭커 공존 크래시(2.9.0에서 수리) 같은 결함
// 수리를 실을 때, 각 머신이 수동 npm i -g를 기억해야 하는 전파 구멍을 닫는다.
//   - 미설치면 설치하지 않는다(선택 의존성 계약 유지).
//   - 기계 단위 스탬프(<stateDir>/auto-update/qmd.version)로 이 llm-wiki 버전에서
//     이미 처리했으면 스킵 — 첫 명령을 친 레포 하나만 npm을 돌린다.
//   - 실패(npm 부재·네트워크·권한)는 경고만 하고 스탬프를 찍지 않는다 → 재시도.
//   - LLM_WIKI_STATE_DIR 격리(테스트 밀폐) 중엔 기계 전역 부작용도 격리된다.
function qmdStampPath() {
  return path.join(stateDir(), 'auto-update', 'qmd.version');
}

// qmd CLI 진입점 경로에서 @tobilu/qmd 패키지 루트를 찾는다(package.json 이름 확인).
function qmdPackageRoot(qmdPath) {
  let dir = path.resolve(path.dirname(qmdPath));
  for (let i = 0; i < 6; i++) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
      if (pkg.name === '@tobilu/qmd') return { dir, version: String(pkg.version || '0') };
    } catch { /* 상향 계속 */ }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

// 순수 로직(주입 테스트 대상): {qmdPkg, latestFn, installFn, stampRead, stampWrite}
function syncQmdCore(o) {
  if (o.stampRead() === PKG_VERSION) return null; // 이 llm-wiki 버전에서 이미 처리
  if (!o.qmdPkg) return null; // 미설치 — 설치하지 않는다
  let latest;
  try {
    latest = String(o.latestFn()).trim().split(/\r?\n/).filter(Boolean).pop();
  } catch (e) {
    return { error: `npm view 실패: ${String(e && e.message || e).slice(0, 80)}` };
  }
  if (!/^\d+\.\d+/.test(latest || '')) {
    return { error: `레지스트리 응답 해석 불가: ${String(latest).slice(0, 40)}` };
  }
  if (compareVersions(o.qmdPkg.version, latest) >= 0) {
    o.stampWrite(PKG_VERSION); // 최신 확인도 처리 완료 — 이번 버전은 다시 묻지 않는다
    return null;
  }
  const from = o.qmdPkg.version;
  o.installFn(latest); // throw 시 아래 catch — 스탬프 미기입으로 재시도 보장
  o.stampWrite(PKG_VERSION);
  return { from, to: latest };
}

// 실제 결합부 — npm 호출과 기계 스탬프. maybeAutoUpdate의 버전 불일치 패스에서만
// 불리므로(레포당 llm-wiki 버전당 1회) 네트워크 비용이 매 명령에 붙지 않는다.
function syncQmd() {
  if (process.env.LLM_WIKI_STATE_DIR) return null; // 테스트 밀폐 = 전역 부작용 밀폐
  try {
    return syncQmdCore({
      qmdPkg: qmdPackageRoot(findQmd() || ''),
      latestFn: () => execSync('npm view @tobilu/qmd version', {
        encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'], timeout: 20000,
      }),
      installFn: (latest) => execSync(`npm i -g @tobilu/qmd@${latest}`, {
        stdio: 'ignore', timeout: 300000,
      }),
      stampRead: () => readStamp(qmdStampPath()),
      stampWrite: (v) => {
        fs.mkdirSync(path.dirname(qmdStampPath()), { recursive: true });
        fs.writeFileSync(qmdStampPath(), v);
      },
    });
  } catch (e) {
    return { error: String(e && e.message || e).slice(0, 80) };
  }
}

// ── 자기 갱신 (2026-11-23) ─────────────────────────────────────────────
// 자동 반영 패스는 사본과 qmd를 끌어올리지만 llm-wiki 명령 자신은 못 바꾼다 — 한 기계가
// 다른 기계가 출시한 수리를 모른 채 낡은 CLI로 계속 일한다(낡은 CLI는 실패하지 않고
// 자기 이전 계약을 조용히 건너뛴다). 그래서 실행 버전과 npm 최신을 비교해 최신이
// 앞서면 글로벌 설치본까지 끌어올린다 — qmd 동반 갱신(B안)과 같은 방식. 사용자 판정
// 2026-11-23: 자동 갱신은 설치까지가 기본기능(안내만 하던 선행 구현은 superseded).
//   - 레포 스탬프 조기 반환 앞에서 돈다: 스큐가 있는 정상 상태(스탬프 == 실행 버전)이
//     정작 갱신이 필요한 상태라, 패스 안에 두면 그때 조용해진다.
//   - 주기는 기계 단위 시간 스탬프(<stateDir>/auto-update/self-update.checked) — 하루 1회.
//   - 스탬프를 네트워크 호출 앞에 찍는다(qmd와 반대): 실패에 스탬프를 안 찍으면 오프라인
//     머신이 매 명령 타임아웃을 기다린다. 갱신은 하루 늦어도 된다.
//   - 대상은 글로벌 npm root의 실제 디렉터리 설치뿐이다(installKind). 그 외는 조용히 지나간다.
//   - 설치는 떨어진 프로세스가 한다(startInstall) — 이유는 그 함수 주석.
//   - 확인 자체의 실패는 조용히 — 갱신 확인의 실패를 경고하면 그게 소음이 된다.
//   - 못 잡는 것: 정본 레포가 출시보다 앞선 스큐 — 레지스트리도 같은 버전이라 비교가
//     조용하다(2026-11-07 전역 0.6.0 사고, 2026-11-23 lint 거짓 무사).
const SELF_UPDATE_INTERVAL_MS = 24 * 60 * 60 * 1000;
// 버전 문자열은 셸 명령(npm i -g <name>@<version>)에 그대로 들어간다 — 엄격한 semver만.
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

function selfUpdateStampPath() {
  return path.join(stateDir(), 'auto-update', 'self-update.checked');
}

// 떨어진 갱신 프로세스가 결과를 남기는 파일 — 다음 명령이 한 번 보고하고 지운다.
function selfUpdateResultPath() {
  return path.join(stateDir(), 'auto-update', 'self-update.result');
}

// 순수 로직(주입 테스트 대상):
//   {pkgVersion, latestFn, stampRead, stampWrite, nowFn, intervalMs, installKind, startInstall}
// 반환: null(스큐 없음·주기 안) | {from,to,started} | {from,to,skipped} | {from,to,manual,error} | {error}
function selfUpdateCore(o) {
  const last = Number(o.stampRead());
  const now = o.nowFn();
  // 시계가 거꾸로 간 스탬프(음수)는 못 믿는다 — 이번에 다시 본다.
  if (Number.isFinite(last) && now - last >= 0 && now - last < o.intervalMs) return null;
  o.stampWrite(String(now)); // throw 시 그 예외가 올라가 네트워크 호출을 막는다
  let latest;
  try {
    latest = String(o.latestFn()).trim().split(/\r?\n/).filter(Boolean).pop();
  } catch (e) {
    return { error: `npm view 실패: ${String(e && e.message || e).slice(0, 80)}` };
  }
  if (!SEMVER_RE.test(latest || '')) {
    return { error: `레지스트리 응답 해석 불가: ${String(latest).slice(0, 40)}` };
  }
  if (compareVersions(o.pkgVersion, latest) >= 0) return null;
  const kind = o.installKind();
  if (kind !== 'global') return { from: o.pkgVersion, to: latest, skipped: kind };
  try {
    o.startInstall(latest);
  } catch (e) {
    // 설치를 시작조차 못 했다 — 이때만 수동 안내로 간다.
    return { from: o.pkgVersion, to: latest, manual: true, error: String(e && e.message || e).slice(0, 80) };
  }
  return { from: o.pkgVersion, to: latest, started: true };
}

// 실행 중인 이 패키지의 설치 형태.
//   global — 글로벌 npm root의 실제 디렉터리. 자기 갱신의 유일한 대상.
//   link   — npm link: 글로벌 항목이 작업 트리를 가리키는 링크. npm i -g는 링크를
//            출시본으로 덮어써 개발 설정을 파괴한다.
//   other  — 소스 체크아웃(node bin/llm-wiki.js)·npx 캐시·레포 로컬 설치·미설치.
//            그곳의 갱신은 git pull·npx @latest·레포의 의존성 변경이지 npm i -g가 아니다.
function installKind() {
  try {
    const globalRoot = execSync('npm root -g', {
      encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'], timeout: 10000,
    }).trim();
    const entry = path.join(globalRoot, ...PKG_NAME.split('/'));
    if (fs.lstatSync(entry).isSymbolicLink()) return 'link';
    const norm = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
    return norm(fs.realpathSync(path.resolve(__dirname, '..'))) === norm(fs.realpathSync(entry))
      ? 'global'
      : 'other';
  } catch {
    return 'other'; // npm 부재·글로벌 미설치 등
  }
}

// 갱신은 떨어진(detached) 프로세스에 맡기고 이 프로세스는 바로 끝난다.
//   - 패스 안에서 동기 설치하면, 살아 있는 이 프로세스가 절반쯤 바뀐 패키지 위에서
//     뒤늦은 require로 새 코드를 읽는다 — 한 프로세스 안에 구버전과 신버전이 섞인다.
//   - 명령 끝까지 붙잡고 동기 설치하면(선택 의존성 qmd 때문에 수 분 걸릴 수 있다)
//     에이전트의 타임아웃이 npm을 죽일 수 있고, 죽는 지점에 따라 설치가 깨진다.
//   - 갱신 중에는 이 패키지의 파일이 사라지므로 갱신 스크립트를 패키지 안에 둘 수
//     없다 — 인라인 스크립트(node -e)로 띄우고 사양·결과 경로는 환경변수로 넘긴다.
// 떨어진 프로세스가 실행할 인라인 스크립트 — 사양·결과 경로는 환경변수로 받는다(위 주석).
// 문자열로 조립하므로 따옴표·괄호 하나가 끝내면 stdio가 무시돼 아무도 모르게 죽는다 —
// 테스트가 조립본을 구문 검사한다(test/auto-update-qmd-nlc.test.js).
function selfUpdateScript() {
  return [
    "const cp=require('child_process'),fs=require('fs');",
    "let r;try{cp.execSync('npm i -g '+process.env.LLM_WIKI_SELF_UPDATE_SPEC," +
      "{stdio:'ignore',windowsHide:true,timeout:600000});" +
      "r={ok:true,to:process.env.LLM_WIKI_SELF_UPDATE_VERSION}}",
    "catch(e){r={ok:false,error:String(e&&e.message||e).replace(/\\s+/g,' ').slice(0,120)}}",
    "try{fs.writeFileSync(process.env.LLM_WIKI_SELF_UPDATE_OUT,JSON.stringify(r))}catch(e){}",
  ].join('');
}

function startInstall(version) {
  const out = selfUpdateResultPath();
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const child = spawn(process.execPath, ['-e', selfUpdateScript()], {
    detached: true, stdio: 'ignore', windowsHide: true,
    env: {
      ...process.env,
      LLM_WIKI_SELF_UPDATE_SPEC: `${PKG_NAME}@${version}`,
      LLM_WIKI_SELF_UPDATE_VERSION: version,
      LLM_WIKI_SELF_UPDATE_OUT: out,
    },
  });
  // detached·unref 뒤의 비동기 spawn 실패는 'error' 이벤트로 온다 — 듣지 않으면
  // 잡히지 않은 예외로 명령이 죽는다. 시작 줄은 이미 인쇄된 뒤라 여기선 조용히 둔다.
  child.on('error', () => {});
  child.unref();
}

// 순수 로직(주입 테스트 대상) — 결과 객체를 보고 한 줄로. 모양이 아니면 null.
function selfUpdateResultLine(r) {
  if (!r || typeof r !== 'object') return null;
  if (r.ok === true) return `  · llm-wiki 자동 갱신 완료 → v${r.to} (이 명령부터 새 버전)`;
  if (r.ok !== false) return null;
  return `  ⚠ llm-wiki 자동 갱신 실패(${String(r.error || '사유 불명').slice(0, 120)}) — 수동: npm update -g ${PKG_NAME}`;
}

// 떨어진 갱신 프로세스가 남긴 결과를 한 번만 보고한다(읽으면 지운다). 격리 중엔 안 읽는다.
function reportSelfUpdate() {
  if (process.env.LLM_WIKI_STATE_DIR) return null;
  try {
    const p = selfUpdateResultPath();
    if (!fs.existsSync(p)) return null;
    const r = JSON.parse(fs.readFileSync(p, 'utf8'));
    fs.rmSync(p, { force: true });
    return selfUpdateResultLine(r);
  } catch {
    return null;
  }
}

// 실제 결합부 — npm 호출과 기계 스탬프. 실패는 전부 null(조용).
function selfUpdate() {
  if (process.env.LLM_WIKI_STATE_DIR) return null; // 테스트 밀폐 = 네트워크·설치 부작용 밀폐
  try {
    return selfUpdateCore({
      pkgVersion: PKG_VERSION,
      latestFn: () => execSync(`npm view ${PKG_NAME} version`, {
        encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'], timeout: 10000,
      }),
      stampRead: () => readStamp(selfUpdateStampPath()),
      stampWrite: (v) => {
        fs.mkdirSync(path.dirname(selfUpdateStampPath()), { recursive: true });
        fs.writeFileSync(selfUpdateStampPath(), v);
      },
      nowFn: Date.now,
      intervalMs: SELF_UPDATE_INTERVAL_MS,
      installKind,
      startInstall,
    });
  } catch {
    // 스탬프를 못 쓰면(읽기 전용 홈 등) 네트워크도 부르지 않는다 — 매 명령 호출 방지.
    return null;
  }
}

// ── qmd 리랭커 수리 빌드 패치 (2026-12-13) ───────────────────────────────
// qmd 2.9.0은 node-llama-cpp(n-l-c)를 "3.22.3"으로 정확 고정하고, 그 프리빌트의 win32 CUDA
// 가상메모리 풀이 리랭크를 `CUDA error: out of memory`로 프로세스째 죽인다 — 여유 VRAM·기기
// 무관(위키 qmd-reranker-fake-oom, 하네스 scripts/qmd-cuda-repro). 수리 빌드 3.22.4는 npm에
// 있지만 qmd 릴리스 간격(80~93일) 때문에 정상 경로로 못 들어온다.
// 2026-12-06에 한 기계에 손으로 패치했는데(--no-save) 다른 기기로 전혀 전달되지 않았다:
// 그 패치는 어느 매니페스트에도 없고(레포 npm install·qmd 재설치로 되돌려짐), git도 npm도
// 실을 게 없어 남은 것은 README의 수동 레시피였다. 기계 로컬 수리는 채널이 아니고 기록이다.
// 전달은 이미 qmd를 기계마다 끌어올리는 이 패스의 몫 — 두 트리거가 같은 패치를 건다.
//   - 예방: 버전이 바뀐 뒤 도는 자동 반영 패스(maybeAutoUpdate) — 기계의 레포가 각자 한 번.
//   - 재발: llm-wiki search가 CUDA 크래시를 보는 순간(lib/wiki-search.js) — 되돌려진 패치.
//   - 대상은 llm-wiki가 실제로 실행하는 qmd 사본 하나(findQmd가 고른 것). 표에 없는 버전,
//     고르지 않는 사본은 손대지 않는다. qmd가 수리 빌드를 싣면 패치는 자연 소멸한다.
//   - 설치는 떨어진 프로세스(startInstall과 같은 이유). 성공하면 버전 검사가 다시는 켜지지
//     않고, 실패는 주기(기계 스탬프) 뒤에 다시 시도한다.
//   - qmd를 쓰는 명령(search·compile index)은 패치 설치를 자기 작업 뒤로 미룬다(defer →
//     flushQmdRerankerPatch). 패스 안에서 바로 걸면 같은 명령의 qmd가 설치와 경주한다 —
//     2026-12-13 실측(패치 안 된 기기, 갱신 뒤 첫 명령이 search): npm이 패키지를 갈아끼우는
//     1초를 qmd가 정통으로 쳐서 `Cannot find module …@node-llama-cpp/win-x64-cuda`·
//     `Failed to build llama.cpp` 스택 30여 줄과 시맨틱 결과 0으로 끝났다. CUDA 시그니처가
//     아니라서 반응형 트리거도 안 켜지고 설명 줄도 없었다.
const NLC_PATCHES = { '3.22.3': '3.22.4' };
const NLC_RETRY_MS = 60 * 60 * 1000;

function nlcStampPath() {
  return path.join(stateDir(), 'auto-update', 'qmd-nlc-patch.attempted');
}

// 떨어진 패치 프로세스가 결과를 남기는 파일 — 다음 명령이 한 번 보고하고 지운다.
function nlcResultPath() {
  return path.join(stateDir(), 'auto-update', 'qmd-nlc-patch.result');
}

// qmd 사본이 지금 해석하는 n-l-c 버전 — 사본 안에서 위로 올라가며 찾는다. 중첩 사본은
// qmd/node_modules 바로 아래, 글로벌 llm-wiki 동봉 사본처럼 형제 위치으로 hoist된 경우는
// 한 층 위의 node_modules에 있다(Node의 해석과 같은 순서). 없으면 null.
function nlcVersionOf(qmdDir) {
  for (let dir = path.resolve(qmdDir), i = 0; i < 6; i++) {
    try {
      const v = JSON.parse(fs.readFileSync(path.join(dir, 'node_modules', 'node-llama-cpp', 'package.json'), 'utf8')).version;
      if (v) return String(v);
    } catch { /* 이 층엔 없다 — 한 층 위 */ }
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}

// 패치 대상 판정 — qmd 사본이 지금 해석하는 n-l-c가 표의 결함 빌드일 때만 {dir, from, to}.
// 그 밖(미설치·표 밖 버전·이미 수리본)은 null: 손대지 않는다.
function qmdRerankerPatchPlan(qmdDir) {
  if (!qmdDir) return null;
  const from = nlcVersionOf(qmdDir);
  const to = from && NLC_PATCHES[from];
  return to ? { dir: path.resolve(qmdDir), from, to } : null;
}

// 순수 로직(주입 테스트 대상): {dir, from, patches, stampRead, stampWrite, nowFn, intervalMs, startInstall}
// 반환: null(대상 없음) | {dir,from,to,started} | {dir,from,to,manual,error} | {dir,from,to,throttled,agoMs}
function nlcPatchCore(o) {
  const to = o.patches[o.from];
  if (!to) return null;
  const last = Number(o.stampRead());
  const now = o.nowFn();
  // 시계가 거꾸로 간 스탬프(음수)는 못 믿는다 — 이번에 다시 본다.
  // 주기 안(설치가 진행 중이거나 방금 실패했다)은 설치하지 않되 '조용한 대상 없음'과는
  // 다른 사실이다 — 크래시를 본 호출자가 이 사실을 말할 수 있어야 한다.
  if (Number.isFinite(last) && now - last >= 0 && now - last < o.intervalMs) {
    return { dir: o.dir, from: o.from, to, throttled: true, agoMs: now - last };
  }
  o.stampWrite(String(now)); // throw 시 그 예외가 올라가 설치를 막는다
  try {
    o.startInstall(to, o.dir);
  } catch (e) {
    // 설치를 시작조차 못 했다 — 이때만 수동 안내로 간다.
    return { dir: o.dir, from: o.from, to, manual: true, error: String(e && e.message || e).slice(0, 80) };
  }
  return { dir: o.dir, from: o.from, to, started: true };
}

// 떨어진 패치 프로세스의 인라인 스크립트(selfUpdateScript와 같은 골격·같은 결과 계약).
// 명령·대상 디렉터리는 환경변수로 받는다 — 반드시 qmd 디렉터리가 cwd여야 한다: 상위에서
// top-level로 심으면 npm이 qmd의 고정 사양을 지키려 qmd 밑에 3.22.3을 새로 중첩시키고
// 해석도 그쪽이 된다(2026-12-06 실측).
// 실패는 종료 코드와 npm의 stderr 꼬리를 함께 남긴다 — "Command failed" 한 줄로는 EPERM인지
// 네트워크인지 읽을 수 없고, 이 실패 줄은 사용자가 수동 명령을 결정하는 유일한 단서다.
function nlcPatchScript() {
  return [
    "const cp=require('child_process'),fs=require('fs');",
    "let r;try{cp.execSync(process.env.LLM_WIKI_NLC_CMD," +
      "{cwd:process.env.LLM_WIKI_NLC_DIR,stdio:['ignore','ignore','pipe'],windowsHide:true,timeout:1800000});" +
      "r={ok:true,to:process.env.LLM_WIKI_NLC_VERSION,dir:process.env.LLM_WIKI_NLC_DIR}}",
    "catch(e){r={ok:false,error:('exit '+e.status+': '+String(e.stderr||e.message||e)).replace(/\\s+/g,' ').slice(0,200),dir:process.env.LLM_WIKI_NLC_DIR}}",
    "try{fs.writeFileSync(process.env.LLM_WIKI_NLC_OUT,JSON.stringify(r))}catch(e){}",
  ].join('');
}

// 설치 시작 — 떨어진 프로세스에 맡기고 이 프로세스는 바로 끝난다(startInstall 참조).
// 700MB 가까운 바이너리를 내려받을 수 있어 시간 제한은 30분.
function startNlcPatch(version, qmdDir) {
  if (!SEMVER_RE.test(version)) throw new Error(`semver가 아닌 버전: ${version}`);
  const out = nlcResultPath();
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const child = spawn(process.execPath, ['-e', nlcPatchScript()], {
    detached: true, stdio: 'ignore', windowsHide: true,
    env: {
      ...process.env,
      LLM_WIKI_NLC_CMD: `npm i node-llama-cpp@${version} --no-save --no-audit --no-fund`,
      LLM_WIKI_NLC_DIR: path.resolve(qmdDir),
      LLM_WIKI_NLC_VERSION: version,
      LLM_WIKI_NLC_OUT: out,
    },
  });
  // detached·unref 뒤의 비동기 spawn 실패는 'error' 이벤트로 온다 — 시작 줄은 이미 인쇄된 뒤다.
  child.on('error', () => {});
  child.unref();
}

// 순수 로직(주입 테스트 대상) — 시작 결과를 보고 한 줄로. 모양이 아니면 null.
function nlcPatchStartLine(r) {
  if (!r || typeof r !== 'object' || !SEMVER_RE.test(String(r.to))) return null;
  const manual = `수동: cd "${r.dir}" && npm i node-llama-cpp@${r.to} --no-save`;
  if (r.started) return `  · qmd 리랭커 수리 빌드 패치 시작 — node-llama-cpp ${r.from} → ${r.to} (${r.dir}, 백그라운드 — 끝난 뒤 첫 명령이 결과를 보고한다)`;
  if (r.manual) return `  ⚠ qmd 리랭커 수리 빌드 패치를 시작하지 못했다(${String(r.error || '사유 불명').slice(0, 80)}) — ${manual}`;
  return null;
}

// 순수 로직(주입 테스트 대상) — 크래시를 봤는데 시도한 지 주기 안일 때의 한 줄. 설치가
// 진행 중이거나 방금 실패했다는 뜻인데, 조용하면 "크래시인데 아무 말 없음"이 되어
// 해결 안 된 결함으로 읽힌다(패치 시작 직후의 검색이 정확히 이 상태다).
function nlcPatchThrottleLine(r) {
  if (!r || typeof r !== 'object' || !SEMVER_RE.test(String(r.to)) || !Number.isFinite(r.agoMs)) return null;
  // 내림: 59분 59초 전을 "60분 전"이라고 하면 재시도가 됐는데 안 됐다는 뜻이 된다.
  const ago = r.agoMs < 60000 ? '방금' : `${Math.floor(r.agoMs / 60000)}분 전`;
  return `  · qmd 리랭커 CUDA 크래시 — 수리 빌드 패치는 ${ago} 시도됐다(설치가 진행 중이거나 방금 실패했다). 결과는 다음 명령이 보고하고, 실패였다면 ${Math.round(NLC_RETRY_MS / 60000)}분 뒤 재시도한다`;
}

// 순수 로직(주입 테스트 대상) — 떨어진 설치의 결과를 보고 한 줄로. '성공'은 npm의 말이 아니라
// 해석 버전으로 확인한다: 끝났는데 그대로면(우회된 설치 등) 성공으로 보고하지 않는다.
function nlcPatchResultLine(r, versionNow) {
  if (!r || typeof r !== 'object' || !SEMVER_RE.test(String(r.to))) return null;
  const manual = `수동: cd "${r.dir}" && npm i node-llama-cpp@${r.to} --no-save`;
  if (r.ok === true) {
    if (versionNow !== r.to) {
      return `  ⚠ qmd 리랭커 수리 빌드 패치가 끝났는데 node-llama-cpp는 ${versionNow || '없음'} 그대로다 — ${manual}`;
    }
    return `  · qmd 리랭커 수리 빌드 패치 완료 — node-llama-cpp ${r.to} (CUDA 리랭크 크래시 수리, 다음 검색부터 적용)`;
  }
  if (r.ok !== false) return null;
  return `  ⚠ qmd 리랭커 수리 빌드 패치 실패(${String(r.error || '사유 불명').slice(0, 120)}) — ${Math.round(NLC_RETRY_MS / 60000)}분 뒤 재시도. ${manual}`;
}

// 떨어진 패치 프로세스가 남긴 결과를 한 번만 보고한다(읽으면 지운다). 격리 중엔 안 읽는다.
function reportQmdPatch() {
  if (process.env.LLM_WIKI_STATE_DIR) return null;
  try {
    const p = nlcResultPath();
    if (!fs.existsSync(p)) return null;
    const r = JSON.parse(fs.readFileSync(p, 'utf8'));
    fs.rmSync(p, { force: true });
    return nlcPatchResultLine(r, r && typeof r.dir === 'string' ? nlcVersionOf(r.dir) : null);
  } catch {
    return null;
  }
}

// NVIDIA GPU 유무 — nvidia-smi가 응답하면 있다. CUDA가 없는 기기는 이 결함을 만나지 않으니
// 예방 패치를 위해 700MB를 내려받을 이유가 없다(크래시를 본 트리거는 묻지 않는다).
function hasNvidiaGpu() {
  const r = spawnSync('nvidia-smi', ['-L'], { encoding: 'utf8', timeout: 5000, windowsHide: true });
  return !r.error && r.status === 0;
}

// 패스가 미뤄둔 예방 패치 — qmd를 쓰는 명령(search·compile index)의 작업이 끝난 뒤
// flushQmdRerankerPatch가 실제로 건다. 프로세스 하나의 상태다(패스와 디스패치는 같은 프로세스).
let deferredNlc = null;

// 패치 대기 중인가 — 검색이 알고 있는 결함 빌드를 CUDA로 돌리지 않게 하는 신호.
function isQmdPatchPending() {
  return deferredNlc !== null;
}

// 실제 결합부 — 패치를 건다. 조용한 반환(null)이 전부 "손댈 것이 없다":
//   격리·옵트아웃·비 win32·대상 없음(미설치·표 밖 버전)·CUDA 없는 기기·주기 안(크래시 아님).
// qmdDir을 생략하면 findQmd가 고른 사본(검색·컴파일이 실제로 실행하는 것)이다.
//   crashed — CUDA 크래시를 봤다: GPU 확인을 건너뛰고, 주기 안이면 그 사실을 말한다.
//   defer   — 시작을 미룬다(패스가 qmd를 쓰는 명령 앞에서 호출할 때). 스탬프는 여기서 찍혀
//             이중 시도를 막고, 설치는 flushQmdRerankerPatch가 수집 뒤에 건다.
function ensureQmdRerankerPatch({ qmdDir, crashed = false, defer = false, hasGpu = hasNvidiaGpu } = {}) {
  // 테스트 밀폐 = 전역 부작용 밀폐. 옵트아웃은 자동 갱신과 같다(검색 경로는 bin의 게이트 밖이다).
  if (process.env.LLM_WIKI_STATE_DIR || process.env.LLM_WIKI_NO_AUTO_UPDATE === '1' || process.platform !== 'win32') {
    deferredNlc = null; // 결함 좌표는 win32 CUDA 프리빌트 — 미뤄둔 것도 없어야 한다
    return null;
  }
  try {
    const plan = qmdRerankerPatchPlan(qmdDir || (qmdPackageRoot(findQmd() || '') || {}).dir);
    if (!plan) return null;
    if (!crashed && !hasGpu()) return null;
    const hold = defer && !crashed; // 크래시를 본 호출은 미루지 않는다 — 지금 건다
    const r = nlcPatchCore({
      ...plan,
      patches: NLC_PATCHES,
      stampRead: () => readStamp(nlcStampPath()),
      stampWrite: (v) => {
        fs.mkdirSync(path.dirname(nlcStampPath()), { recursive: true });
        fs.writeFileSync(nlcStampPath(), v);
      },
      nowFn: Date.now,
      intervalMs: NLC_RETRY_MS,
      startInstall: hold ? (to, dir) => { deferredNlc = { dir, from: plan.from, to }; } : startNlcPatch,
    });
    if (hold && r && r.started) return null; // 수집이 끝난 뒤 flushQmdRerankerPatch가 건다
    if (!crashed) return nlcPatchStartLine(r);
    return nlcPatchStartLine(r) || nlcPatchThrottleLine(r);
  } catch {
    return null; // 패치는 부가 기능이다 — 어떤 실패든 명령을 막지 않는다
  }
}

// 미뤄둔 패치를 건다 — qmd를 쓰는 명령의 작업이 전부 끝난 뒤. 미뤄둔 것이 없으면(이미
// 동기화된 레포 등) 여기서 상태를 본다: 크래시를 봤으면 반응형 트리거, 아니면 예방 조건 아래서.
function flushQmdRerankerPatch({ qmdDir, crashed = false, hasGpu = hasNvidiaGpu } = {}) {
  const d = deferredNlc;
  deferredNlc = null;
  if (!d) return ensureQmdRerankerPatch({ qmdDir, crashed, hasGpu });
  try {
    startNlcPatch(d.to, d.dir);
    return nlcPatchStartLine({ ...d, started: true });
  } catch (e) {
    return nlcPatchStartLine({ ...d, manual: true, error: String(e && e.message || e).slice(0, 80) });
  }
}

module.exports = {
  maybeAutoUpdate, stampPath, recordProject, readProjects, projectLastSeen,
  syncQmdCore, compareVersions, qmdPackageRoot, qmdStampPath,
  selfUpdateCore, selfUpdate, selfUpdateScript, reportSelfUpdate, selfUpdateResultLine,
  selfUpdateStampPath, selfUpdateResultPath, SELF_UPDATE_INTERVAL_MS,
  NLC_PATCHES, NLC_RETRY_MS,
  nlcVersionOf, qmdRerankerPatchPlan, nlcPatchCore, nlcPatchScript,
  nlcPatchStartLine, nlcPatchThrottleLine, nlcPatchResultLine,
  ensureQmdRerankerPatch, flushQmdRerankerPatch, isQmdPatchPending, reportQmdPatch,
  nlcStampPath, nlcResultPath,
};
