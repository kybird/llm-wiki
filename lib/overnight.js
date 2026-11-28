// 밤샘 워치독의 제어 파일·발사 프롬프트 정본 — kanban-watchdog(판정 명령)과 board 뷰가 공유한다.
//
// 제어 파일은 <WS>/.zcode/overnight/TASK.md 하나다. 위치만 호스트(ZCode) 관례고 내용은 이 모듈이
// 쓴다 — 뜻이 있는 줄은 status 하나다(idle = 밤은 보드가 정한다, hold = 이 워크스페이스의 밤샘
// 자율 작업을 건다). 손편집으로 알 수 없는 값이 들어가면 hold로 취급한다: 잘못 쉬는 밤은 조용한
// 하룻밤이지만 잘못 도는 밤은 무인 커밋이다.
//
// 2026-11-28 v16 — 무장 스위치 폐지. 종전 계약(TASK.md status를 running으로 바꾸는 수동 단계 +
// heartbeat.txt + CLAIM 10분 대기 + resume 지침)은 세 가지가 겹쳐 밤을 통째로 잃었다:
//   ① 시작 세션이 pick 뒤에야 running으로 바꾸다 죽으면 워치독은 "inactive = 할 일 없음"으로 종료
//   ② 발사 프롬프트는 등록 시점 템플릿의 복사본이라 스킬을 고쳐도 등록본은 안 바뀐다
//   ③ 판정이 산문 분기표라 모델마다 다르게 읽힌다(heartbeat 시각 산술·CLAIM 절차 포함)
// v16: 판정·집기는 `llm-wiki watchdog --pick` 한 명령(락 안), 발사 프롬프트는 `watchdog register`가
// 완성형으로 출력하고, 생존 신호는 보드 활동·클레임·llm-wiki 명령·추적 파일 수정이다.
const fs = require('fs');
const path = require('path');

const CONTRACT_VERSION = 16;
const MARKER = `<!-- llm-wiki-watchdog: ${CONTRACT_VERSION} -->`;
const CONTROL_REL = path.join('.zcode', 'overnight');
const TASK_FILE = 'TASK.md';
const PREV_FILE = 'TASK.prev.md';
const LOG_FILE = 'watchdog.log';
// 판정 로그 상한(줄) — 넘으면 오래된 절반을 버린다. 매 발사 1줄이라 15분 주기로 하룻밤 44줄.
const LOG_KEEP = 200;
// 살아 있음의 유효 기간 — 발사 주기(15분)보다 길어야 같은 밤의 다음 발사가 살아 있는 세션을
// 죽은 것으로 보지 않는다.
const PRESENCE_MS = 20 * 60 * 1000;
const AUTOMATION_TITLE = `쿼터 워치독 v${CONTRACT_VERSION} (21시~09시, 15분 주기)`;
const AUTOMATION_CRON = '*/15 21-23,0-8 * * *';

function pad(n) { return String(n).padStart(2, '0'); }

function stamp(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

// 제어 폴더 해석. 명시(--dir) > 환경변수 > <레포 루트>/.zcode/overnight (있을 때만).
// cwd 위로 올라가며 찾지 않는다 — 상속된 cwd로 실행된 명령이 실제 워크스페이스의 파일을
// 건드리는 일을 원천에서 막는다(LLM_WIKI_ROOT로 격리한 테스트도 그래서 밀폐된다).
function controlDir({ explicit = null, docRoot = null } = {}) {
  if (explicit) return path.resolve(explicit);
  if (process.env.LLM_WIKI_OVERNIGHT_DIR) return path.resolve(process.env.LLM_WIKI_OVERNIGHT_DIR);
  if (docRoot) {
    const dir = path.join(path.dirname(path.resolve(docRoot)), CONTROL_REL);
    if (fs.existsSync(dir)) return dir;
  }
  return null;
}

function taskFile(dir) { return path.join(dir, TASK_FILE); }

function parseStatus(text) {
  const m = String(text || '').match(/^[ \t]*status:[ \t]*([^\s#]+)/im);
  return m ? m[1].toLowerCase() : null;
}

function parseReason(text) {
  const m = String(text || '').match(/^[ \t]*hold_reason:[ \t]*(.+)$/im);
  if (!m) return null;
  const raw = m[1].trim();
  try {
    const v = JSON.parse(raw);
    return typeof v === 'string' ? v : raw;
  } catch {
    return raw.replace(/^["']|["']$/g, '');
  }
}

function taskBody(status, reason) {
  return [
    MARKER,
    '# 밤샘 작업 제어 파일 — llm-wiki watchdog이 쓴다(손으로 편집하지 말 것)',
    '',
    `status: ${status}`,
    ...(reason ? [`hold_reason: ${JSON.stringify(String(reason))}`] : []),
    '<!-- idle = 밤은 보드가 정한다 · hold = 이 워크스페이스의 밤샘 자율 작업을 건다 -->',
    '',
    '## 규칙 (요약 — 정본은 `llm-wiki watchdog --help`와 work-loop 스킬)',
    '1. 살아 있는 세션이 없고 집을 카드가 있으면 워치독(21시~09시, 15분 발사)이 루프를 돈다.',
    '   살아 있는 세션 = 살아 있는 클레임, 또는 최근 20분 안의 보드 활동·llm-wiki 명령·추적 파일 수정.',
    '2. 판정은 `llm-wiki watchdog --pick`의 첫 줄 하나다 — `exit …`이면 멈춤, `work …`이면 루프.',
    '3. 밤에 막으려면 `llm-wiki watchdog hold "사유"`, 풀려면 `llm-wiki watchdog release`.',
    `4. 매 발사의 판정은 같은 폴더의 ${LOG_FILE}에 쌓인다 — 밤에 왜 안 돌았는지는 이 로그와`,
    '   `llm-wiki board`(hold·마지막 판정 표시)로 본다.',
    '',
  ].join('\n');
}

// status 한 줄의 뜻 — 마커 있는 파일이 기준이다. 모르는 값은 hold(무인 커밋 쪽 오류를 피한다).
function interpretStatus(raw) {
  if (raw === 'hold') return { status: 'hold' };
  if (raw === null || raw === 'idle') return { status: 'idle' };
  return { status: 'hold', unknown: raw };
}

// 읽기(전용) — 보드 뷰가 쓴다. 파일을 바꾸지 않는다: 마커 없는 옛 파일은 제약 없음으로 본다.
function peekControl(dir) {
  if (!dir) return { dir: null, file: null, status: 'idle', reason: null };
  const file = taskFile(dir);
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return { dir, file, status: 'idle', reason: null }; }
  if (!text.includes(MARKER)) return { dir, file, status: 'idle', reason: null };
  const it = interpretStatus(parseStatus(text));
  return { dir, file, status: it.status, reason: it.unknown ? `status 값 '${it.unknown}'을(를) 모른다 — hold로 취급` : parseReason(text) };
}

// 읽기(+필요하면 이전) — 판정·하위 명령이 쓴다. 마커 없는 옛 파일은 뜻(status 값)만 옮기고
// 본문을 통째로 바꾼다. 옛 산문("inactive/done이면 무조건 대기")은 사고의 대본이었고, v16 밤에도
// 읽는 사람·모델을 반대로 이끈다. 원본은 TASK.prev.md로 남긴다(사람이 적어 둔 메모의 손실 방지).
function readControl(dir) {
  if (!dir) return { dir: null, file: null, status: 'idle', reason: null, migrated: false };
  const file = taskFile(dir);
  let cur;
  try {
    cur = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return { dir, file, status: 'idle', reason: null, migrated: false };
    // 파일이 있는데 못 읽는다(권한·잠금) — hold가 숨어 있을 수 있으므로 손대지 않는 쪽으로.
    return { dir, file, status: 'hold', reason: `TASK.md를 읽을 수 없다(${e.code || e.message}) — hold로 취급`, migrated: false };
  }
  if (cur.includes(MARKER)) return { ...peekControl(dir), migrated: false };
  const raw = parseStatus(cur);
  let next;
  let reason = null;
  if (raw === 'hold') next = 'hold';
  else if (raw === null || ['inactive', 'running', 'done', 'idle'].includes(raw)) next = 'idle';
  else { next = 'hold'; reason = `옛 status 값 '${raw}'을(를) 모른다 — hold로 취급`; }
  let migrated = true;
  try {
    preserveLegacy(dir, cur);
    fs.writeFileSync(file, taskBody(next, reason));
  } catch {
    migrated = false; // 쓰기 실패(읽기 전용 폴더) — 이번 판정은 옮긴 값으로 하고 다음 호출에 다시 시도한다
  }
  return { dir, file, status: next, reason, migrated };
}

function safeRead(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}

function preserveLegacy(dir, text) {
  try { fs.writeFileSync(path.join(dir, PREV_FILE), text); } catch { /* 보존 실패는 교체를 막지 않는다 */ }
}

// 쓰기 — 폴더가 없으면 만든다(hold·register는 부트스트랩 전에도 쓸 수 있어야 한다).
// 마커 없는 옛 파일이 있으면 readControl과 같은 규칙으로 옛 본문을 보존한 뒤 덮어쓴다.
function writeControl(dir, { status, reason = null }) {
  fs.mkdirSync(dir, { recursive: true });
  const existing = safeRead(taskFile(dir));
  if (existing !== null && !existing.includes(MARKER)) preserveLegacy(dir, existing);
  fs.writeFileSync(taskFile(dir), taskBody(status, reason));
  return { dir, file: taskFile(dir), status, reason };
}

// 판정 로그 — 폴더가 있을 때만 쓴다(명시되지 않은 폴더는 만들지 않는다). 어느 실패도 판정을 막지 않는다.
function appendLog(dir, line) {
  if (!dir || !fs.existsSync(dir)) return;
  try {
    const p = path.join(dir, LOG_FILE);
    const lines = (safeRead(p) || '').split(/\r?\n/).filter(l => l.trim());
    lines.push(`${stamp()} ${line}`);
    fs.writeFileSync(p, `${lines.slice(-LOG_KEEP).join('\n')}\n`);
  } catch { /* 로그는 부가 기능이다 */ }
}

function lastLog(dir) {
  if (!dir) return null;
  const lines = (safeRead(path.join(dir, LOG_FILE)) || '').split(/\r?\n/).filter(l => l.trim());
  const last = lines[lines.length - 1];
  if (!last) return null;
  const m = last.match(/^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}) (.*)$/);
  return m ? { at: m[1], line: m[2] } : { at: null, line: last };
}

function shellPath(p) { return String(p).replace(/\\/g, '/'); }

// 등록본(자동화)에 들어갈 완성형 값 — 모델이 스킬 산문에서 베끼지 않고 이 출력을 붙여넣는다.
// 경로 치환도 여기서 끝난다(슬래시는 어느 셸에서도 그대로 문자로 남는다).
function launchPayload(ws, dir) {
  const wsPath = shellPath(ws);
  const ctl = shellPath(dir);
  const prompt = [
    `(계약 v${CONTRACT_VERSION}) 밤샘 작업 쿼터 워치독 실행이다. 판정은 명령이 내린다 — TASK.md·보드·활동 로그를 직접 읽거나 스스로 판단하지 마라. npm 설치·init·그 밖의 명령도 치지 않는다.`,
    `1. \`${wsPath}\`에서 \`llm-wiki watchdog --pick --dir "${ctl}"\`을 실행한다(작업 디렉터리가 다르면 먼저 cd "${wsPath}").`,
    '2. 출력의 첫 줄만 본다.',
    '   - `exit`로 시작하면: 그 줄만 출력하고 응답을 끝낸다 — 그 뒤 도구 호출 없음. 카드를 열거나 집지 않는다(`exit alive`는 도울 일이 없다는 뜻이다).',
    '   - `work`로 시작하면: 이미 첫 카드를 집은 상태다(첫 줄 아래가 그 카드다). work-loop 스킬을 로드하고 그 규칙대로 루프를 돈다 — 다시 pick하지 말고 집은 카드부터 시작한다.',
    '   - `Unknown command`나 명령이 없다는 말이면: "워치독: CLI 구버전 — npm update -g @kybird/llm-wiki 필요"만 출력하고 응답을 끝낸다.',
    '   - 그 밖의 출력이면: "워치독: 판정 불가 — <첫 줄>"만 출력하고 응답을 끝낸다.',
  ].join('\n');
  return { title: AUTOMATION_TITLE, cron: AUTOMATION_CRON, recurring: true, prompt };
}

module.exports = {
  CONTRACT_VERSION,
  MARKER,
  CONTROL_REL,
  TASK_FILE,
  PREV_FILE,
  LOG_FILE,
  PRESENCE_MS,
  AUTOMATION_TITLE,
  AUTOMATION_CRON,
  controlDir,
  peekControl,
  readControl,
  writeControl,
  appendLog,
  lastLog,
  launchPayload,
};
