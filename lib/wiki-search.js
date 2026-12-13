// wiki-search — grep 정확 매칭 + QMD 시맨틱 검색을 항상 병합해 출력한다.
// 원본: TTSTextViewer/.agents/skills/wiki-search/scripts/search.js
// 변경점:
//   - __dirname '../../../../' 4단 종속 제거 → findDocRoot(), findQmd() 사용.
//   - 2026-08-29 (개선계획 0-1): "QMD 성공 시 grep 건너뛰기" 분기 제거. QMD가 유사도로
//     뭐라도 물어오면 정확 문자열 매칭이 묻히는 구조라 색인이 싱싱할수록 재현율이
//     떨어졌다(plan.md 5.1(1)). 시맨틱은 대체재가 아니라 보완재 — 둘 다 항상 돌린다.
//     grep 결과를 먼저 출력한다. 실무 검색어는 에러 메시지 붙여넣기가 대부분이라
//     정확 매칭이 첫 화면에 와야 한다.
//   - 2026-08-29 (개선계획 0-2): grep에 순위를 부여했다. 키워드마다 Set에 합치던 것을
//     파일별 "매칭 키워드 수"로 집계해 내림차순 정렬하고, 파일명만 보여주던 것을
//     매칭된 줄 스니펫과 함께 출력한다 (plan.md 5.1(2)).
//   - 2026-08-29 (개선계획 1-6): 수집(collect)과 렌더(render)를 분리. --json이면
//     {schemaVersion: 1, kind: 'search-results', ...} 봉투로 출력 — 스킬 프롬프트가
//     사람용 출력 문자열에 깨지지 않게 하는 계약.
//   - 2026-09-09 (개선계획 5-1-1): qmd 호출을 execFileSync 인자 배열로 — 검색어의
//     메타문자가 셸로 새는 것을 원천 차단.
//   - 2026-09-09 (개선계획 5-1-6): findstr/grep 외부 호출을 제거하고 프로세스 안
//     라인 스캐너로. findstr은 ACP 의존이라 CP949 머신에서 한국어 검색어가 0건.
//   - 2026-09-22: execFileSync import 누락 수습(214e8c2 도입 당시부터 시맨틱층 전면
//     사망 — ReferenceError가 catch에 삼켜져 "No semantic results."로 위장). 아울러
//     catch가 에러를 먹지 않고 봉투의 semantic.errors에 실어 렌더에 드러낸다 —
//     빈 결과(정상 한계)와 고장을 못 가리면 죽은 층이 성공으로 위장한다.
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');
const { findDocRoot, loadConfig } = require('./find-doc-root');
const { findQmd } = require('./find-qmd');
// CUDA 크래시를 보면 수리 빌드 패치를 건다(flushQmdRerankerPatch). 순환 없음:
// auto-update → init·find-qmd·find-doc-root뿐이고 wiki-search를 요구하는 쪽이 없다.
const { flushQmdRerankerPatch, isQmdPatchPending, qmdPackageRoot } = require('./auto-update');

const MAX_SNIPPETS_PER_FILE = 3;
const MAX_SNIPPET_LENGTH = 200;

// 질의 로깅(2026-10-15 설계 §3) — "에이전트가 뭘 치는 경향"을 추측에서 측정으로.
// 모든 질의와 결과 수를 docs/raw/search-queries.jsonl에 append한다(10k줄 상한 —
// activity.jsonl과 같은 규율). compile list가 0결과 질의를 단서·alias 후보로
// 환급한다. .md 스캔(compile·lint)과 간섭하지 않는다(확장자 필터 실측).
const QUERY_LOG_LIMIT = 10000;
function logQuery(docRoot, query, result) {
  try {
    const rawPath = path.join(docRoot, 'raw');
    if (!fs.existsSync(rawPath)) return;
    const logPath = path.join(rawPath, 'search-queries.jsonl');
    const entry = {
      ts: new Date().toISOString(),
      query,
      grep: result.grep && Array.isArray(result.grep.files) ? result.grep.files.length : 0,
      semantic: result.semantic && Array.isArray(result.semantic.collections) ? result.semantic.collections.length : 0,
    };
    let lines = fs.existsSync(logPath)
      ? fs.readFileSync(logPath, 'utf8').split(/\r?\n/).filter(Boolean)
      : [];
    lines.push(JSON.stringify(entry));
    if (lines.length > QUERY_LOG_LIMIT) lines = lines.slice(lines.length - QUERY_LOG_LIMIT);
    fs.writeFileSync(logPath, lines.join('\n') + '\n');
  } catch {
    // 로깅이 검색을 죽이지 않는다 — 회수는 본체, 측정은 부산물이다.
  }
}

function search(query, options = {}) {
  if (!query) {
    console.error('Usage: llm-wiki search "<search keywords>"');
    process.exit(1);
  }

  const docRoot = findDocRoot();
  const wikiPath = path.join(docRoot, 'wiki');
  const rawPath = path.join(docRoot, 'raw');
  const config = loadConfig(docRoot);

  const result = {
    schemaVersion: 1,
    kind: 'search-results',
    query,
    // grep이 정확 매칭의 본체. QMD 여부와 무관하게 항상 채워진다.
    grep: collectGrepResults(query, wikiPath, rawPath),
    semantic: collectQmdResults(query, config),
  };
  logQuery(docRoot, query, result);

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return result;
  }
  renderSearchText(result);
  return result;
}

function collectGrepResults(query, wikiPath, rawPath) {
  // 따옴표는 문서 본문에 잘 안 나오는 캐럭터라 키워드에서 제외(회수율).
  const keywords = query.split(/\s+/)
    .map(k => k.replace(/"/g, ''))
    .filter(k => k.length > 1);
  // 전부 1글자뿐인 극단 쿼리는 원문 하나를 통짜 키워드로.
  if (keywords.length === 0 && query.trim()) keywords.push(query.trim());

  const found = new Map(); // absPath → { keywords: Set, snippets: Map<lineText, true> }
  const searchDirs = [wikiPath, rawPath];

  // 외부 grep/findstr을 쓰지 않는다 — findstr은 코드페이지(ACP) 의존이라 한국어
  // Windows(CP949)에서 UTF-8 문서의 한국어 검색어가 비트 불일치로 조용히 0건이었다
  // (2026-09-09 리뷰 5-1-6). 프로세스 안 라인 스캐너는 인코딩·플랫폼 무관하고
  // 메타문자가 셸로 새는 경로도 원천히 없다. 코퍼스는 docs/ 규모라 속도 문제 없다.
  for (const dir of searchDirs) {
    if (!fs.existsSync(dir)) continue;
    for (const filePath of listMarkdownFiles(dir)) {
      let lines;
      try {
        lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
      } catch { continue; }
      for (const line of lines) {
        if (!line.trim()) continue;
        const lower = line.toLowerCase();
        for (const kw of keywords) {
          if (lower.includes(kw.toLowerCase())) {
            if (!found.has(filePath)) found.set(filePath, { keywords: new Set(), snippets: new Map() });
            const entry = found.get(filePath);
            entry.keywords.add(kw);
            const snippet = line.trim();
            if (!entry.snippets.has(snippet)) entry.snippets.set(snippet, true);
          }
        }
      }
    }
  }

  // 정렬: 매칭 키워드 수 내림차순 → 스니펫 수 내림차순(밀도) → 경로명(안정화).
  const files = [...found.entries()]
    .map(([file, v]) => ({
      file: file,
      relativePath: path.relative(process.cwd(), file) || file,
      title: path.basename(file, '.md'),
      matchedKeywords: v.keywords.size,
      totalKeywords: keywords.length,
      snippets: [...v.snippets.keys()],
    }))
    .sort((a, b) =>
      b.matchedKeywords - a.matchedKeywords ||
      b.snippets.length - a.snippets.length ||
      a.file.localeCompare(b.file));

  return { keywords, files };
}

// .md 재귀 수집 — grep -r / findstr /S 대응.
function listMarkdownFiles(dir) {
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    const abs = path.join(dir, name);
    let stat;
    try { stat = fs.statSync(abs); } catch { continue; }
    if (stat.isDirectory()) out.push(...listMarkdownFiles(abs));
    else if (name.toLowerCase().endsWith('.md')) out.push(abs);
  }
  return out;
}

// qmd가 query 명령을 지원하는가 — 도움말 판별로 기능 탐지한다(2026-09-22 카드 AC#2).
// 구버전에서 search(BM25)로 폴백하는 건 고장이 아니라 정상 경로다 — 에러 catch로
// 판별하면 진짜 고장과 기능 부재가 같은 소리를 내게 된다.
function qmdSupportsQuery(qmdPath) {
  try {
    const help = execFileSync(process.execPath, [qmdPath, '--help'], { encoding: 'utf8', timeout: 10000 });
    return /^\s*qmd query\s/m.test(help);
  } catch {
    return false;
  }
}

// win32 CUDA에서 리랭커 rankAll이 여유 VRAM이 충분해도 가짜 OOM으로 프로세스째
// 죽는다 — 트리거는 임베드 '컨텍스트' 상주(2026-10-13 격리 재현: 리랭커 단독 6/6
// 성공·임베딩 상주 11/13 크래시. 2026-11-21 소거 행렬 scripts/qmd-cuda-repro로
// 확정 — 컨텍스트만 폐기하면 0/5, 웨이트 상주는 무관). 결함의 본체는 qmd 2.9.0이
// 고정한 node-llama-cpp 3.22.3 프리빌트이고 수리는 3.22.4(2026-12-06 — "qmd 2.9.0에서
// 수리"였던 2026-11-21 판정은 측정 오염으로 철회됐다).
// 패치가 대기 중이면(③) 먼저 vulkan으로 돈다. CUDA 크래시가 보이면 두 일을 한다: ① 같은 수집을
// vulkan으로 1회 강하해 회수한다(강하 재시도가
// CUDA 캐시·패치 상태에 기대지 않는 안전망). ② 수집이 끝난 뒤 수리 빌드 패치를 건다
// (lib/auto-update flushQmdRerankerPatch) — 패치는 기계 로컬·--no-save라 npm install·
// qmd 재설치로 되돌려지는데, 크래시가 되돌려진 순간을 알려주는 신호다.
// ③ 패치 설치는 이 검색의 qmd가 전부 끝난 뒤에야 시작된다. 패스(자동 갱신)가 미뤄두고
// 수집이 끝나면 여기서 건다 — 설치가 패키지를 갈아끼우는 동안 qmd가 뜨면 크래시가 아니라
// "모듈 없음·빌드 실패"로 죽는다(2026-12-13 실측: 시맨틱 결과 0, 반응형 트리거도 안 켜짐).
const CUDA_CRASH_MARKER = 'CUDA error';

function runQmd(qmdPath, subcommand, query, coll, timeoutMs, extraEnv) {
  return execFileSync(process.execPath, [qmdPath, subcommand, query, '-c', coll],
    { encoding: 'utf8', timeout: timeoutMs, env: { ...process.env, ...extraEnv } });
}

function collectQmdResults(query, config) {
  const qmdPath = findQmd();
  if (!qmdPath) return { available: false, collections: [], errors: [] };

  // qmd query(2.8.3+) — 하이브리드 + 질의 자동 확장 + 재순위. 교차언어·설명투 질의를
  // 엔진 차원에서 흡수한다(2026-10-11 실측 벤치: BM25 search는 '패키지를 공개했는데
  // 찾을 수 없음' → No results, query는 npm-scoped-publishing 1위 76% — 2026-09-22
  // Case 2의 실패 사례). query는 확장·임베딩·재순위까지 돌아 소요가 커진다(콜드
  // 모델 적재 ~30초·웜 ~7초) — 타임아웃도 그만큼 여유를 둔다.
  const subcommand = qmdSupportsQuery(qmdPath) ? 'query' : 'search';
  const timeoutMs = subcommand === 'query' ? 120000 : 30000;

  // 두 컬렉션 순회: 컴파일된 wiki + raw 로그.
  const collections = [config.collections.wiki, config.collections.raw];
  const results = [];
  const errors = [];
  let cudaCrash = false;
  // 이 명령의 패스가 패치를 미뤄뒀다면(= 지금이 알고 있는 결함 빌드다) 처음부터 vulkan으로
  // 돈다 — 곧 수리될 결함의 크래시 추적을 검색 출력에 보일 이유가 없다.
  let avoidCuda = isQmdPatchPending();
  let repair = null;
  try {
    for (const coll of collections) {
      try {
        // 검색어를 셸 문자열에 끼워 넣지 않는다 — 인자 배열은 메타문자를 데이터로만
        // 전달한다(따옴표·$()·백틱 포함 질의가 에러 메시지 붙여넣기의 일상이다).
        let output;
        try {
          output = runQmd(qmdPath, subcommand, query, coll, timeoutMs, avoidCuda ? { QMD_LLAMA_GPU: 'vulkan' } : undefined);
        } catch (error) {
          const stderr = String((error && error.stderr) || '');
          if (!stderr.includes(CUDA_CRASH_MARKER)) {
            // vulkan을 쓸 수 없는 기기 — 평소 경로(CUDA 시도)로 돌아간다.
            if (!avoidCuda) throw error;
            avoidCuda = false;
            output = runQmd(qmdPath, subcommand, query, coll, timeoutMs);
          } else {
            cudaCrash = true;
            output = runQmd(qmdPath, subcommand, query, coll, timeoutMs, { QMD_LLAMA_GPU: 'vulkan' });
          }
        }
        if (!isQmdEmpty(output)) results.push({ collection: coll, output: output.trim() });
      } catch (error) {
        // 삼키면 안 된다 — 빈 결과(정상 한계)와 고장이 같은 출력이 되면 죽은 시맨틱층이
        // "No semantic results."로 위장한다(2026-09-22, 214e8c2 이후 12일의 실측).
        errors.push({
          collection: coll,
          message: String((error && error.message) || error).slice(0, 200),
        });
      }
    }
  } finally {
    // 수집이 끝난 뒤에 건다 — 설치가 수집 중인 패키지 파일을 덮어쓰면 안 된다. finally인 이유는
    // 수집이 어떻게 끝나든 미뤄둔 패치가 길을 잡는 것(스탬프는 이미 찍혔다).
    // 결과는 한 줄(시작·수동 안내·시도 중 안내)로 봉투에 실고, 패치 완료는 다음 명령의 패스가 보고한다.
    repair = flushQmdRerankerPatch({ qmdDir: (qmdPackageRoot(qmdPath) || {}).dir, crashed: cudaCrash });
  }
  return {
    available: true, mode: subcommand, collections: results, errors,
    ...(repair ? { repair: repair.trim() } : {}),
  };
}

function renderSearchText(result) {
  const { query, grep, semantic } = result;
  console.log(`Keyword search (grep) for: "${query}"`);

  if (grep.files.length === 0) {
    console.log('No direct matches found.');
  } else {
    console.log(`\nDirect matches (${grep.files.length} file(s), ranked by matched keywords):`);
    for (const f of grep.files) {
      console.log(`- [[${f.title}]] (${f.relativePath}) — matched ${f.matchedKeywords}/${f.totalKeywords} keywords`);
      const shown = f.snippets.slice(0, MAX_SNIPPETS_PER_FILE);
      for (const snippet of shown) {
        console.log(`    │ ${snippet.length > MAX_SNIPPET_LENGTH ? snippet.slice(0, MAX_SNIPPET_LENGTH) + '…' : snippet}`);
      }
      if (f.snippets.length > shown.length) {
        console.log(`    … (${f.snippets.length - shown.length} more matching line(s))`);
      }
    }
  }

  if (!semantic.available) {
    console.log('\n(QMD not found — semantic search skipped. Install @tobilu/qmd to enable.)');
    return;
  }

  console.log(`\nSemantic search via QMD (${semantic.mode || 'search'}): ${query}`);
  const errors = semantic.errors || [];
  if (semantic.collections.length === 0 && errors.length === 0) {
    console.log('No semantic results.');
    return;
  }
  for (const { collection, output } of semantic.collections) {
    console.log(`\n--- Collection: ${collection} ---`);
    console.log(output);
  }
  // 고장은 결과 부재와 다른 줄로 나간다 — "No semantic results."가 정상 한계인지
  // 죽은 층인지 사람이 한눈에 구분하게.
  for (const e of errors) {
    console.log(`(QMD error on ${e.collection}: ${e.message.replace(/\s+/g, ' ')})`);
  }
  // 크래시 뒤 패치를 걸었다면 그 한 줄 — 강하로 결과는 냈지만 원인 수리는 아직 안 끝난 상태다.
  if (semantic.repair) console.log(semantic.repair);
}

// QMD가 빈 결과를 반환하는지 확인 (에러가 아닌 "No results found." 케이스 감지)
function isQmdEmpty(output) {
  if (!output || !output.trim()) return true;
  return /^no\s+results\s+found\.\s*$/i.test(output.trim());
}

module.exports = { search };
