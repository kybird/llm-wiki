// wiki-lint — 위키 무결성 검사 (broken links, missing metadata, staleness, status 집계,
// 근거 역매칭, 미컴파일 개념).
// 원본: TTSTextViewer/.agents/skills/wiki-lint/scripts/lint.js
// 변경점:
//   - __dirname '../../../../' → findDocRoot(). 나머지는 이미 범용.
//   - 2026-08-29 (개선계획 1-1): 근거 역매칭 검증 — karpathy-llm-wiki check_evidence.py 방식.
//     위키 페이지의 `hash:xxx`(7~40 hex)와 `### Error` 인용 줄을 docs/raw/ 전체에서
//     문자 그대로 찾지 못하면 위반으로 보고한다. 구조화 필드라 file:line 추적 없이 가능.
//     grounding 발행 비용을 늘리지 않는다(그들의 file:line 포기 교훈 존중).
//   - 2026-08-29 (개선계획 1-3): raw 로그의 [[링크]] 빈도를 세어 N회 이상 언급됐는데
//     위키 페이지가 없는 개념을 "Uncompiled knowledge"로 보고한다.
//   - 2026-08-29 (개선계획 1-6): 수집과 렌더를 분리. --json이면
//     {schemaVersion: 1, kind: 'lint-report', ...} 봉투로 출력.
const fs = require('fs');
const path = require('path');
const { findDocRoot } = require('./find-doc-root');

const VALID_STATUSES = new Set(['active', 'deprecated', 'draft', 'superseded', 'resolved']);
const SIX_MONTHS_MS = 180 * 24 * 60 * 60 * 1000;
// 이 횟수 이상 raw에서 언급됐는데 위키 페이지가 없으면 컴파일 대기 지식으로 본다.
const UNCOMPILED_THRESHOLD = 2;
// ### Error 인용 줄 중 이 길이 미만은 노이즈(헤더, 짧은 토큰)라 비교에서 제외.
const MIN_QUOTE_LENGTH = 8;

function lint(options = {}) {
  const docRoot = findDocRoot();
  const wikiRoot = path.join(docRoot, 'wiki');
  const rawRoot = path.join(docRoot, 'raw');

  if (!fs.existsSync(wikiRoot)) {
    console.error(`Wiki directory not found: ${wikiRoot}`);
    console.error('Run `llm-wiki init` first to scaffold docs/wiki/.');
    process.exit(1);
  }

  const report = collectLintReport(wikiRoot, rawRoot, docRoot);

  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
    return report;
  }
  renderLintReport(report);
  return report;
}

function collectLintReport(wikiRoot, rawRoot, docRoot) {
  const report = {
    schemaVersion: 1,
    kind: 'lint-report',
    generatedAt: new Date().toISOString(),
    brokenLinks: [],
    missingMetadata: [],
    staleness: [],
    evidenceViolations: [],
    uncompiledKnowledge: [],
    stats: { active: 0, deprecated: 0, draft: 0, superseded: 0, resolved: 0, unknown: 0, concepts: 0, patterns: 0, antipatterns: 0 }
  };

  // raw 로그 전체를 하나의 문자열로 — 근거 역매칭의 비교 대상 코퍼스.
  const rawFiles = fs.existsSync(rawRoot) ? getAllFiles(rawRoot).filter(f => f.endsWith('.md')) : [];
  const rawCorpus = rawFiles.map(f => fs.readFileSync(f, 'utf8')).join('\n');

  // 1. Scan Wiki
  const allFiles = getAllFiles(wikiRoot).filter(f => f.endsWith('.md') && !f.endsWith('index.md'));
  const fileMap = new Set(allFiles.map(f => normalizeLinkKey(path.basename(f, '.md'))));
  // Grounding의 [[YYYY-MM-DD]]는 원시 로그 참조다 — wiki-log 규약이 보장하는 정당한
  // 링크 대상(2026-10-02 접수). docs/raw/<날짜>.md가 있으면 유효, 없으면 날짜 오타로 깨짐.
  const rawDates = new Set(rawFiles.map(f => path.basename(f, '.md')));

  allFiles.forEach(file => {
    const content = fs.readFileSync(file, 'utf8');
    const relPath = path.relative(wikiRoot, file);
    const isConcept = relPath.includes('concepts');
    // antipatterns가 'patterns' 부분문자열에 걸리지 않도록 먼저 판정한다.
    const isPattern = !relPath.includes('antipatterns') && relPath.includes('patterns');
    const isAntipattern = relPath.includes('antipatterns');

    if (isConcept) report.stats.concepts++;
    if (isPattern) report.stats.patterns++;
    if (isAntipattern) report.stats.antipatterns++;

    // Check Metadata
    const yamlMatch = content.match(/^---\r?\n([\s\S]+?)\r?\n---/);
    if (yamlMatch) {
      const header = yamlMatch[1];
      const statusMatch = header.match(/status:\s*(\w+)/);
      const createdMatch = header.match(/created:\s*(\d{4}-\d{2}-\d{2})/);

      if (statusMatch) {
        const status = statusMatch[1];
        if (VALID_STATUSES.has(status)) {
          report.stats[status]++;
        } else {
          report.stats.unknown++;
          report.missingMetadata.push(`${relPath} (unknown status: ${status})`);
        }
      } else {
        report.missingMetadata.push(`${relPath} (missing status)`);
      }

      // Staleness (Time-based)
      if (createdMatch) {
        const createdDate = new Date(createdMatch[1]);
        if (new Date() - createdDate > SIX_MONTHS_MS) {
          report.staleness.push(`${relPath} (Created: ${createdMatch[1]}, > 180 days old)`);
        }
      }

    } else {
      report.missingMetadata.push(`${relPath} (missing YAML header)`);
    }

    // Check Links — handle Obsidian syntax: [[target]], [[target|display]], [[path/target#anchor|display]]
    // 링크-파일명 대응은 정규화 키로 비교한다 — 에이전트가 [[Title Case]]와
    // kebab-case 파일명을 섞어 쓰면 오탐이 나기 때문 (2026-08-29 실측).
    const links = content.match(/\[\[(.+?)\]\]/g);
    if (links) {
      links.forEach(link => {
        const raw = link.slice(2, -2);
        // Strip display text after pipe: [[target|display]] → target
        let target = raw.split('|')[0];
        // Strip anchor after #: [[target#section]] → target
        target = target.split('#')[0];
        // Strip path prefix: [[doc/learn/xxx]] → basename
        target = path.basename(target);

        const key = normalizeLinkKey(target);
        // 날짜 모양 링크는 raw 로그 파일로 해석한다 — 있으면 정당한 근거 참조,
        // 없으면 그대로 깨짐(2099-01-01 류 오타를 이 검사가 잡는다).
        const isRawDateRef = /^\d{4}-\d{2}-\d{2}$/.test(target) && rawDates.has(target);
        if (target && !fileMap.has(key) && key !== 'index' && !isRawDateRef) {
          report.brokenLinks.push(`${relPath} -> [[${raw}]]`);
        }
      });
    }

    // 근거 역매칭 (개선계획 1-1) — raw 코퍼스가 있을 때만 검사.
    if (rawCorpus) {
      checkEvidence(content, relPath, rawCorpus, report);
    }
  });

  // 미컴파일 개념 (개선계획 1-3) — raw [[링크]] 빈도 vs 위키 페이지 존재.
  report.uncompiledKnowledge = findUncompiledKnowledge(rawFiles, fileMap);

  // 보드 이슈(2026-10-15, plan.md 3.8) — docs/kanban도 docs다. 멤버 전원 종결인
  // 활성 마일스톤(사후 편입 조립 뒤 card done 망각)을 지적한다. 무소속
  // (conclusion: never)은 종결이 없으니 대상 아니다. 보드가 없는 프로젝트는 빈 배열.
  report.boardIssues = collectBoardIssues(docRoot);

  // 카드 status·폴더 이중 진실원천 불일치(2026-12-12) — 종결 3폴더 전수 스캔.
  // 정방향(종결 폴더 + 활성 status)은 abandon이 아카이브를 파손하던 Bug B의 전조,
  // 역방향(cards/ + 종결 status)은 종결 이동 누락이다. 폴더가 진실(kanban.js 규약).
  report.cardStatusMismatches = collectCardStatusMismatches(docRoot);

  // raw Case 골격 검사(2026-10-15 설계 §5) — 헤더 라인과 6개 고정 섹션은 기계
  // 계약이다(카파시 헤더 계약 + CoALA 승격 인터페이스). 컷오프 이전 날짜 파일은
  // 마이그레이션 대기 레거시 — 마이그레이션 카드가 전환 후 컷오프를 제거한다.
  report.rawSkeleton = collectRawSkeletonIssues(rawFiles);

  return report;
}

// 골격: '## [YYYY-MM-DD type] Case N: 제목' + Grounding/검색 단서/상황/가설/판정/조치.
const RAW_SKELETON_SECTIONS = ['Grounding', '검색 단서', '상황', '가설', '판정', '조치'];
const RAW_SKELETON_HEADER = /^## \[\d{4}-\d{2}-\d{2} (error|design|verification|discovery)\] Case \d+:/;
// 마이그레이션 전 레거시 보호 — 레거시 15개 전환 후 이 상수를 제거한다(마이그레이션 카드 AC).
const RAW_SKELETON_CUTOFF = '2026-10-16';

function collectRawSkeletonIssues(rawFiles) {
  const issues = [];
  for (const file of rawFiles) {
    const date = path.basename(file, '.md');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < RAW_SKELETON_CUTOFF) continue;
    const content = fs.readFileSync(file, 'utf8');
    // Case 블록: '## ' 헤더부터 다음 '## ' 전까지
    const blocks = content.split(/^(?=## )/m).filter(b => /^## /.test(b));
    let caseCount = 0;
    for (const block of blocks) {
      const heading = block.split(/\r?\n/)[0];
      if (!/Case \d+:/.test(heading)) continue;
      caseCount += 1;
      if (!RAW_SKELETON_HEADER.test(heading)) {
        issues.push(`${date} '${heading.replace(/^## /, '')}' — 헤더 라인 형식 위반: '## [YYYY-MM-DD type] Case N: 제목' (type: error|design|verification|discovery)`);
      }
      const missing = RAW_SKELETON_SECTIONS.filter(s => !new RegExp(`^### ${s}\\s*$`, 'm').test(block));
      if (missing.length) {
        issues.push(`${date} '${heading.replace(/^## /, '')}' — 고정 섹션 누락: ${missing.join(', ')}`);
      }
    }
    if (caseCount === 0) {
      issues.push(`${date} — Case가 하나도 없다(빈 에피소드 파일)`);
    }
  }
  return issues;
}

function collectBoardIssues(docRoot) {
  const kanbanRoot = path.join(docRoot, 'kanban');
  if (!fs.existsSync(kanbanRoot)) return [];
  const { listAllCards, ACTIVE_STATUSES } = require('./kanban');
  const paths = {
    cardsDir: path.join(kanbanRoot, 'cards'),
    doneDir: path.join(kanbanRoot, 'done'),
    supersededDir: path.join(kanbanRoot, 'superseded'),
    abandonedDir: path.join(kanbanRoot, 'abandoned'),
  };
  const all = listAllCards(paths);
  const issues = [];
  for (const ms of all.filter(c => c.meta.kind === 'milestone' && c.meta.conclusion !== 'never')) {
    if (!ACTIVE_STATUSES.includes(ms.meta.status)) continue; // 종결 이력은 이슈 아니다
    const members = all.filter(c => c.meta.milestone === ms.meta.title);
    if (members.length && members.every(c => !ACTIVE_STATUSES.includes(c.meta.status))) {
      issues.push(`'${ms.meta.title}' — 멤버 ${members.length}장 전원 종결인데 활성: card done "<제목>" 으로 완결하라(사후 편입 조립 잊음 방지)`);
    }
  }
  return issues;
}

// 카드 status·폴더 불일치 전수 스캔(2026-12-12) — listCardsInDir가 종결 폴더의
// meta.status를 폴더 값으로 정규화하므로, rawStatus(원본 frontmatter)와 비교해
// 정방향 불일치를 잡는다. 역방향(cards/ + 종결 status)은 이동 누락 — reopen이
// 제자리 unlink 가드로 안전하니 그 경로를 안내한다.
function collectCardStatusMismatches(docRoot) {
  const kanbanRoot = path.join(docRoot, 'kanban');
  if (!fs.existsSync(kanbanRoot)) return [];
  const { listAllCards, TERMINAL_FOLDERS } = require('./kanban');
  const paths = {
    cardsDir: path.join(kanbanRoot, 'cards'),
    doneDir: path.join(kanbanRoot, 'done'),
    supersededDir: path.join(kanbanRoot, 'superseded'),
    abandonedDir: path.join(kanbanRoot, 'abandoned'),
  };
  const issues = [];
  for (const c of listAllCards(paths)) {
    const rel = path.relative(docRoot, c.filePath).replace(/\\/g, '/');
    const folder = path.basename(c.dir);
    if (TERMINAL_FOLDERS.includes(folder)) {
      if (c.rawStatus !== c.meta.status) {
        const fix = folder === 'done'
          ? `done "${c.meta.title}" --result "…" 가 status를 정정한다`
          : `파일 status를 ${folder}로 정정하라(수작업) — CLI 수리 경로는 done 폴더만 있다`;
        issues.push(`${rel} — ${folder}/ 폴더에 있는데 status: ${c.rawStatus} (폴더가 진실): ${fix}`);
      }
    } else if (TERMINAL_FOLDERS.includes(String(c.rawStatus))) {
      issues.push(`${rel} — cards/ 폴더에 있는데 status: ${c.rawStatus} (종결 이동 누락): reopen "${c.meta.title}" --why "…" 로 되돌려 정리하거나 종결 이동을 완성하라`);
    }
  }
  return issues;
}

function renderLintReport(report) {
  console.log(`🩺 Wiki Health Report (${report.generatedAt.split('T')[0]})`);
  console.log('===========================================');
  console.log(`📊 Stats: Concepts=${report.stats.concepts}, Patterns=${report.stats.patterns}` +
    (report.stats.antipatterns > 0 ? `, Anti-Patterns=${report.stats.antipatterns}` : ''));
  console.log(`📊 Status: Active=${report.stats.active}, Deprecated=${report.stats.deprecated}, Draft=${report.stats.draft}` +
    (report.stats.superseded > 0 ? `, Superseded=${report.stats.superseded}` : '') +
    (report.stats.resolved > 0 ? `, Resolved=${report.stats.resolved}` : '') +
    (report.stats.unknown > 0 ? `, Unknown=${report.stats.unknown}` : ''));
  console.log('===========================================');

  if (report.brokenLinks.length > 0) {
    console.log(`\n⚠️  Broken Links (${report.brokenLinks.length}):`);
    report.brokenLinks.forEach(l => console.log(`  - ${l}`));
  } else {
    console.log('\n✅ No broken links found.');
  }

  if (report.evidenceViolations.length > 0) {
    console.log(`\n⚠️  Evidence Violations (${report.evidenceViolations.length}) — not found verbatim in docs/raw/:`);
    report.evidenceViolations.forEach(v => console.log(`  - ${v}`));
  } else {
    console.log('\n✅ No evidence violations (all hash refs and Error quotes found in raw logs).');
  }

  if (report.uncompiledKnowledge.length > 0) {
    console.log(`\n📝 Uncompiled Knowledge (${report.uncompiledKnowledge.length}) — mentioned ≥${UNCOMPILED_THRESHOLD}x in raw, no wiki page:`);
    report.uncompiledKnowledge.forEach(u => console.log(`  - [[${u.name}]] (${u.count} mentions)`));
  }

  if (report.boardIssues && report.boardIssues.length > 0) {
    console.log(`\n⚠️  Board Issues (${report.boardIssues.length}) — 방치 묶음(2026-10-15):`);
    report.boardIssues.forEach(i => console.log(`  - ${i}`));
  }

  if (report.cardStatusMismatches && report.cardStatusMismatches.length > 0) {
    console.log(`\n⚠️  Card Status Mismatches (${report.cardStatusMismatches.length}) — status·폴더 불일치, 폴더가 진실(2026-12-12):`);
    report.cardStatusMismatches.forEach(i => console.log(`  - ${i}`));
  }

  if (report.rawSkeleton && report.rawSkeleton.length > 0) {
    console.log(`\n⚠️  Raw Case Skeleton (${report.rawSkeleton.length}) — 헤더 라인·고정 섹션 계약 위반(2026-10-15):`);
    report.rawSkeleton.forEach(i => console.log(`  - ${i}`));
  }

  if (report.missingMetadata.length > 0) {
    console.log(`\n⚠️  Missing/Invalid Metadata (${report.missingMetadata.length}):`);
    report.missingMetadata.forEach(m => console.log(`  - ${m}`));
  }

  if (report.staleness.length > 0) {
    console.log(`\n⏰ Stale Pages (> 180 days old, ${report.staleness.length}):`);
    report.staleness.forEach(s => console.log(`  - ${s}`));
  }
}

// 위키 페이지 한 장의 근거(해시 참조 + ### Error 인용)가 raw 코퍼스에
// 문자 그대로 존재하는지 검사해 위반을 report에 쌓는다.
function checkEvidence(content, relPath, rawCorpus, report) {
  // (a) git hash 근거: `hash:fd01a03` 형태. 뒤집어서 raw에서 못 찾으면 유령 근거.
  const hashRe = /hash:\s*`?([0-9a-fA-F]{7,40})`?/g;
  let m;
  while ((m = hashRe.exec(content)) !== null) {
    const hex = m[1];
    if (!rawCorpus.includes(hex)) {
      report.evidenceViolations.push(`${relPath} — hash:${hex} not found in docs/raw/`);
    }
  }

  // (b) ### Error 섹션의 인용 줄. 마크다운 장식을 벗긴 뒤 원문 일치를 본다 —
  //     compile 때 요약으로 바뀌면 걸릴 문자열이 사라졌다는 신호가 된다.
  for (const quote of extractErrorQuotes(content)) {
    if (!rawCorpus.includes(quote)) {
      report.evidenceViolations.push(`${relPath} — Error quote not in docs/raw/: "${truncate(quote, 80)}"`);
    }
  }
}

// ### Error 섹션 본문 줄들을 추출한다. 다음 ### 헤더에서 섹션이 끝난다.
function extractErrorQuotes(content) {
  const quotes = [];
  let inError = false;
  for (const line of content.split(/\r?\n/)) {
    if (/^###\s+/.test(line)) {
      inError = /^###\s+Error\s*$/.test(line.trim());
      continue;
    }
    if (!inError) continue;
    // 마크다운 장식(리스트 마커, 인용, 감싼 백틱)을 벗겨 원문만 남긴다.
    const cleaned = line.trim()
      .replace(/^[-*]\s+/, '')
      .replace(/^>\s*/, '')
      .replace(/^`/, '')
      .replace(/`$/, '')
      .trim();
    if (cleaned.length >= MIN_QUOTE_LENGTH) quotes.push(cleaned);
  }
  return quotes;
}

// [[링크]] 대상과 파일명의 동일성을 비교할 때 쓰는 정규화 키.
// 대소문자·공백/하이픈 차이는 에이전트 작성 드리프트라 같은 개념으로 본다.
function normalizeLinkKey(name) {
  return String(name).trim().toLowerCase().replace(/\s+/g, '-');
}

// raw 로그 전체에서 [[링크]] 빈도를 세고, 위키에 페이지가 없는 잦은 개념을 돌려준다.
function findUncompiledKnowledge(rawFiles, fileMap) {
  const linkCount = new Map();
  for (const file of rawFiles) {
    const content = fs.readFileSync(file, 'utf8');
    const links = content.match(/\[\[(.+?)\]\]/g) || [];
    for (const link of links) {
      let target = link.slice(2, -2).split('|')[0].split('#')[0];
      target = path.basename(target);
      if (!target) continue;
      const key = normalizeLinkKey(target);
      linkCount.set(key, { name: target, count: (linkCount.get(key)?.count || 0) + 1 });
    }
  }
  return [...linkCount.entries()]
    .filter(([key, v]) => v.count >= UNCOMPILED_THRESHOLD && !fileMap.has(key) && key !== 'index')
    .map(([, v]) => v)
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

function truncate(s, n) {
  return s.length > n ? s.slice(0, n) + '…' : s;
}

function getAllFiles(dir) {
  let results = [];
  const list = fs.readdirSync(dir);
  list.forEach(file => {
    file = path.join(dir, file);
    const stat = fs.statSync(file);
    if (stat && stat.isDirectory()) {
      if (!file.includes('.obsidian')) results = results.concat(getAllFiles(file));
    } else {
      results.push(file);
    }
  });
  return results;
}

module.exports = { lint };
