// 종결 카드 status·폴더 이중 진실원천 불일치 회귀 (2026-12-12 버그 리포트).
// 규약: 종결은 폴더가 말한다(kanban.js 헤더·2026-08-29) — status는 파생이고
// 불일치(구버전 CLI가 파일만 옮긴 흔적)는 수리 대상이다.
//   Bug A: done 폴더+status todo 카드에 done을 치면 "제목을 바꿔 재생성하라"로 거부 —
//          히스토리를 쪼개는 잘못된 처방. 수리(status 정정+Result append)로 끝나야 한다.
//   Bug B: abandon이 cards/가 아니라 done/ 아카이브를 abandoned/로 옮겨 종결 기록을
//          파손. 종결 폴더는 폐기 대상이 아니다 — 거부하고 보존해야 한다.
// 실행: npm test (node --test)
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CLI = path.join(__dirname, '..', 'bin', 'llm-wiki.js');

function makeBoard() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-term-'));
  const docRoot = path.join(tmp, 'doc');
  require('../lib/kanban').scaffold(docRoot);
  const env = { ...process.env, LLM_WIKI_ROOT: docRoot, LLM_WIKI_STATE_DIR: path.join(tmp, 'state') };
  const run = (args) => spawnSync('node', [CLI, ...args], { env, encoding: 'utf8' });
  return {
    tmp, docRoot, env, run,
    cardsDir: path.join(docRoot, 'kanban', 'cards'),
    doneDir: path.join(docRoot, 'kanban', 'done'),
    abandonedDir: path.join(docRoot, 'kanban', 'abandoned'),
    cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }),
  };
}

// 구버전 CLI 흉내 — 파일은 종결 폴더에 그대로 두고 frontmatter status만 어긋나게 한다.
function corruptStatus(filePath, from, to) {
  const content = fs.readFileSync(filePath, 'utf8');
  assert.ok(
    new RegExp(`^status: ${from}$`, 'm').test(content),
    `픽스처 전제 실패: ${filePath} 에 status: ${from} 가 없다`
  );
  fs.writeFileSync(filePath, content.replace(new RegExp(`^status: ${from}$`, 'm'), `status: ${to}`));
}

// 정상 종결 → status만 망가뜨린 카드(재현 절차 1)를 만든다.
function makeCorruptDoneCard(b, title) {
  assert.equal(b.run(['card', 'new', title, '--goal', 'g', '--ac', 'AC1']).status, 0);
  assert.equal(b.run(['card', 'edit', title, '--check-ac', '1']).status, 0);
  assert.equal(b.run(['done', title, '--result', '원래 종결 기록']).status, 0);
  const donePath = path.join(b.doneDir, `${title}.md`);
  corruptStatus(donePath, 'done', 'todo');
  return donePath;
}

test('Bug A — done 폴더+status 불일치 카드를 done이 수리한다 (제목 변경 처방 금지)', () => {
  const b = makeBoard();
  try {
    const donePath = makeCorruptDoneCard(b, '파손카드');
    // 재현 절차 3: 예전에는 moveCardTo의 EEXIST 거부("제목을 바꿔 재생성하라")로 죽었다.
    const r = b.run(['done', '파손카드', '--result', '복구 종결']);
    assert.equal(r.status, 0, `수리 성공이어야 한다\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
    const content = fs.readFileSync(donePath, 'utf8');
    assert.match(content, /^status: done$/m, 'status가 폴더 진실(done)로 정정된다');
    assert.ok(content.includes('원래 종결 기록'), '기존 Result 아카이브는 보존된다');
    assert.ok(content.includes('복구 종결'), '이번 종결 기록이 Result에 반영된다');
    assert.ok(!fs.existsSync(path.join(b.abandonedDir, '파손카드.md')), '폐기 폴더로 새 카드가 생기지 않는다');
  } finally { b.cleanup(); }
});

test('Bug B — cards/에 활성 카드가 없는 제목의 abandon은 거부되고 done/이 보존된다', () => {
  const b = makeBoard();
  try {
    const donePath = makeCorruptDoneCard(b, '파손카드');
    const before = fs.readFileSync(donePath, 'utf8');
    // 재현 절차 4: 예전에는 done/ 파일이 abandoned/로 이동되어 종결 Result가 파손됐다.
    const r = b.run(['abandon', '파손카드', '--reason', '종결 기록을 지우려는 실수']);
    assert.notEqual(r.status, 0, '종결 폴더의 카드는 폐기 대상이 아니므로 거부된다');
    assert.ok(r.stderr.includes('종결'), '거부 사유가 종결 상태를 말한다');
    assert.ok(fs.existsSync(donePath), 'done/ 아카이브 파일이 보존된다');
    assert.strictEqual(fs.readFileSync(donePath, 'utf8'), before, '아카이브 본문이 바이트 단위로 불변이다');
    assert.ok(!fs.existsSync(path.join(b.abandonedDir, '파손카드.md')), 'abandoned/로 이동이 일어나지 않는다');
  } finally { b.cleanup(); }
});

test('lint — 종결 폴더 전수 status 불일치 스캔(정방향·역방향)', () => {
  const b = makeBoard();
  try {
    // 정방향: done/에 있는데 status: todo
    makeCorruptDoneCard(b, '정방향불일치');
    // 역방향: cards/에 있는데 status: done
    assert.equal(b.run(['card', 'new', '역방향불일치', '--goal', 'g', '--ac', 'AC1']).status, 0);
    corruptStatus(path.join(b.cardsDir, '역방향불일치.md'), 'todo', 'done');
    // lint는 docs/wiki를 요구한다 — 빈 위키로 충분하다.
    fs.mkdirSync(path.join(b.docRoot, 'wiki'), { recursive: true });
    const r = b.run(['lint']);
    assert.equal(r.status, 0, 'lint는 보고 명령이다');
    assert.ok(r.stdout.includes('정방향불일치'), 'done 폴더 불일치 카드가 지목된다');
    assert.ok(r.stdout.includes('역방향불일치'), 'cards 폴더 역방향 불일치 카드가 지목된다');
    assert.ok(r.stdout.includes('폴더가 진실') || r.stdout.includes('불일치'), '불일치 안내 문구가 있다');
  } finally { b.cleanup(); }
});

test('보드 집계 — done 폴더 멤버는 status 불일치여도 종결로 센다 (마일스톤 완결·판정 경로)', () => {
  const b = makeBoard();
  try {
    assert.equal(b.run(['card', 'new', '불일치 마일스톤', '--kind', 'milestone', '--goal', 'g', '--ac', 'AC1']).status, 0);
    assert.equal(b.run(['card', 'new', '멤버', '--goal', 'g', '--ac', 'AC1', '--milestone', '불일치 마일스톤']).status, 0);
    assert.equal(b.run(['card', 'edit', '멤버', '--check-ac', '1']).status, 0);
    assert.equal(b.run(['done', '멤버', '--result', '완료']).status, 0);
    corruptStatus(path.join(b.doneDir, '멤버.md'), 'done', 'todo');

    const { view } = require('../lib/kanban-cmd').collectBoardAt(b.docRoot);
    const ms = view.milestones.find(m => m.title === '불일치 마일스톤');
    assert.ok(ms, '마일스톤이 보인다');
    assert.equal(ms.counts.done, 1, 'done 폴더 멤버는 done으로 집계된다');
    assert.equal(ms.counts.active, 0, 'status: todo 불일치가 활성으로 새지 않는다');

    // 판정 경로 — verdict도 폴더 진실을 본다(활성으로 오독해 거부하지 않는다).
    const v = b.run(['verdict', '멤버', '--outcome', 'adopted', '--why', '검증 완료']);
    assert.equal(v.status, 0, `종결 카드에 판정이 붙는다\nstdout: ${v.stdout}\nstderr: ${v.stderr}`);
  } finally { b.cleanup(); }
});
