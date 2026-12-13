# llm-wiki

**English** | [한국어](README.ko.md)

An **LLM-friendly knowledge graph + kanban board** for AI coding agents. Capture errors, decisions, and discoveries as raw daily logs, then compile them into a searchable wiki of concepts, patterns, and anti-patterns that agents consult before writing code. A file-based kanban (`docs/kanban/`) turns the same repo into an unattended work queue.

Inspired by [Karpathy's LLM Wiki](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f) ideas — designed so the *next* agent session doesn't repeat the *last* agent's mistakes.

## Why

AI coding agents (Claude Code, Cursor, ZCode, Gemini CLI, …) forget everything between sessions. A project wiki that they actually read — grounded in git hashes, real error strings, and real failure cases — turns one-off debugging pain into durable, reusable knowledge. The kanban adds a convergence loop: cards are picked, resolved, parked for human judgment, or abandoned *with a reason* that feeds back into the wiki as anti-pattern material.

The skills (`wiki-search`, `wiki-log`, `wiki-compile`, `wiki-lint`, `kanban-plan`, `work-loop`) are **LLM prompts**: the intelligence lives in the agent's context, not in a server. The CLI is just the plumbing. Planning sessions turn plans into cards (`kanban-plan`); unattended loop sessions resolve them (`work-loop`).

## Install

```bash
npm install -g @kybird/llm-wiki   # installs the `llm-wiki` command
# or run without installing:
npx @kybird/llm-wiki init
```

Install it **globally — one per machine**. The CLI is machine-wide plumbing while the knowledge lives in each repo's `docs/`, so a per-repo install only adds a second CLI that drifts from the first. It keeps itself current: when npm has a newer version, the next `llm-wiki` command updates the global install and your repos' copies follow (see [Updating](#updating)). That only applies to a real global install — a source checkout, an `npm link`, or a per-repo install is never replaced, and there a stale CLI can still bite: it doesn't fail, it silently skips the contracts it predates.

## Quickstart (in any repo)

```bash
cd my-project
llm-wiki init          # scaffolds docs/ (wiki + kanban), copies skills + hooks + scripts

# Enable git hooks (run once per clone):
git config core.hooksPath githooks

# (Optional) QMD adds semantic search on top of grep — grep alone works without it:
npm install @tobilu/qmd
```

Then tell your AI agent (via its instructions file — `CLAUDE.md` / `AGENTS.md` / etc.):
- **Before any task**: run `llm-wiki search "<task keywords>"` and read matching `status: active` pages.
- **After fixing a bug / making a design decision**: use the `wiki-log` skill to record a Case in `docs/raw/YYYY-MM-DD.md`.
- **Periodically**: use `wiki-compile` to promote raw cases into `docs/wiki/` pages.

That's it. The agent does the rest.

## Commands

| Command | What it does |
|---|---|
| `llm-wiki init [--check]` | Scaffold `docs/` (wiki + kanban), copy skills + hooks + scripts. Marker-aware — re-running updates copies and preserves your edits. `--check` reports without writing |
| `llm-wiki search "<query>"` | Grep exact matching + QMD semantic search, **always merged**; ranked by matched-keyword count with line snippets. Semantic uses `qmd query` (2.8.3+ hybrid + **auto query expansion** + reranking — absorbs cross-language/descriptive queries); older qmd falls back to BM25 `search` via feature detection |
| `llm-wiki compile list` | Show raw logs not yet compiled — header date **or** content hash (`compile-state.json`), so same-day appends are caught too |
| `llm-wiki compile index` | Rebuild `docs/wiki/index.md` (with aliases and answers), regenerate `compile-state.json`, and sync the QMD index. **This is a "compile complete" declaration** — run it after the wiki-compile skill's phases, not instead of them |
| `llm-wiki lint` | Broken links, **evidence back-matching** (hash refs & `### Error` quotes must exist verbatim in `docs/raw/`), uncompiled concepts, metadata, staleness |
| `llm-wiki board` / `board report` | Derived kanban view (text only, no flags) / dashboard (done:abandoned ratio, trend, QA reverts, waiting queue, **review aging** — oldest waiting days & count over 7 days — and milestone elapsed days since creation) |
| `llm-wiki board video` | Replay `activity.jsonl` into a board timelapse MP4 (requires the `video/` Remotion project; CPU render, no GPU) |
| `llm-wiki monitor [--port <n>]` | Live read-only board view at `http://127.0.0.1:<n>` (default 4747) — who claimed what and for how long (`zcode · 14분`), claim expiry, REVIEW questions, gates/dependency waits, the terminal pile (종결 적체 — newest done/superseded/abandoned with timestamps), and an activity stream. A **milestone panel** (purpose axis, plan.md 3.8) shows in-progress milestones expanded with their member cards and completed ones collapsed with progress — click a milestone to read its Goal (the plan's 대의) and full member list. Click any card (columns, terminal pile, activity rows) to read the full card file. Polls every 2s (re-renders only on change); the page renders agent-authored text via `textContent` only. Starting one while **the same board's** monitor already listens is **idempotent** — exit 0, same URL. A port held by **another project's** monitor: default execution walks to the next free port (4747→4748→…, each board gets its own URL; the header shows the project name); an explicit `--port` fails with the owner's name. **`--all`** starts a **fleet view** — every llm-wiki project on this machine as tiles (WIP, review queue, milestone progress, last activity) with each project's full board one click away; projects register themselves in a machine-local registry (`~/.llm-wiki/projects.json`) as they run commands. **The CLI stays the only writer** — every non-GET method gets a 405; the server keeps no state |
| `llm-wiki card new/show/edit` | Create and edit cards — the CLI is the only writer (sentinel-safe sections). `--kind milestone` creates a milestone card (the plan's 대의 lives in its Goal; not pickable, auto-completes when all members terminate); `--milestone "<title>"` attaches a card to one — membership is frontmatter, milestone progress is derived, never stored (plan.md 3.8). **Scope seal (2026-09-21):** membership is the cards named when `kanban-plan` decomposed the plan — `card edit --milestone` onto a milestone that already has members is a scope change, rejected unless `--scope-amend "<reason>"` is passed (the reason is recorded in the card's Notes as a 범위 변경); interrupt cards (follow-ups, user requests, bugs) go to the unaffiliated backlog instead |
| `llm-wiki pick --claim <name> [--card <title>]` | Atomically claim the next eligible card (lock, WIP limit, dependencies, claim expiry). `--card` claims a specific card by title — every gate still applies: a blocked pick prints why and leaves all files untouched, an unknown title fails (exit 1) |
| `llm-wiki unpick <title> --why "…"` | Return a doing card to todo — the inverse of `pick`: releases the claim and frees the WIP slot immediately; the reason (required) is recorded in Notes as `UNPICKED`. For wrongly picked / not-yet-workable cards — don't misuse `handoff` for this: that parks for human judgment and pollutes the review queue |
| `llm-wiki handoff <title> --question "…"` | Park a card for human judgment and release the claim |
| `llm-wiki done <title> --result "…"` | Complete a card — Result is required. Completing the last member auto-completes its milestone |
| `llm-wiki supersede <title> --by a,b` | Replace a card by children; the parent dissolves into `superseded/` |
| `llm-wiki abandon <title> --reason "…"` | Discard — reason required, and auto-logged to `docs/raw/` as anti-pattern material |
| `llm-wiki reopen <title> --why "…"` | QA: revert a fake-done card back to doing |
| `llm-wiki verdict <title> --outcome adopted\|rejected\|superseded --why "…"` | Attach a **post-hoc route/product verdict** to a TERMINATED card (done/superseded/abandoned) — status and folder untouched, append-only (frontmatter `outcome`/`outcome_at` + Result line + activity `verdict`/`milestone-verdict`; re-verdicts stack as lines, latest wins in frontmatter). **A milestone auto-completing means WORK FINISHED, not adoption** — the verdict arrives later and this command is its home. Active cards are rejected (their verdict goes into `done --result`). `board report` separates verdict-ed milestones from the done count into adopted/rejected/superseded |
| `llm-wiki wait [--for handoff\|done\|any\|stall] [--since <ISO>] [--timeout <s>] [--stall-min <m>] [--json]` | Block until a board event, then exit — **exit codes are the contract: 0 = event (one line to stdout), 2 = timeout (nothing printed), 1 = error**; callers re-arm on 2 and act on 0. `--for` picks the event (`handoff` default; `stall` fires after `--stall-min` minutes of silence, default 20). `--since` (default: now) is checked *before* waiting starts, so events that piled up while the caller was busy are returned immediately. Read-only; timestamp-based (survives wholesale `activity.jsonl` rewrites), skips broken lines, waits for the file to exist, `fs.watch` + 5s poll fallback (junction-safe) |
| `llm-wiki watchdog [--pick] [--dir "<dir>"]` | Quota watchdog for unattended overnight loops — **the first stdout line is the contract**: `exit <hold\|alive\|idle\|error> — …` (hands off; print it and stop) or `work — "<title>" …` (with `--pick` the card is **already claimed** as `watchdog` — run the `work-loop` skill on it). **No arming switch**: unless someone is alive (a live claim, board activity / an llm-wiki command / a tracked-file edit within the last 20 min) or the workspace is on `hold`, the board decides the night — dead sessions' cards (expired claims) are reclaimed first, then the next card. Subcommands: `hold ["why"]` / `release` (the CLI-owned `.zcode/overnight/TASK.md`), `register` (prints the canonical automation title/cron/prompt — paste verbatim; a registered prompt is a frozen copy, so re-register when the contract version changes). Verdict and pick share one board lock; every verdict exits 0 |

`search`, `lint`, `compile list|index`, `board report`, `pick`, `watchdog` accept `--json` (a `{schemaVersion: 1, kind: …}` envelope for scripts and skills). `wait --json` is different by design: it prints the matched event itself as one JSON line (or a `{action: "stall", …}` line), because callers parse that line directly.

Any subcommand accepts `--help`/`-h` anywhere in its args: it prints that command's usage and exits 0 without touching the board — exploring a command must never mutate cards. Every board and card command also rejects unknown flags (`모르는 플래그`), so a typo'd flag fails loudly instead of silently no-oping.

```bash
# overnight re-arm loop: wake on the next handoff parked after midnight; silent exit 2 after an hour
llm-wiki wait --for handoff --since 2026-09-12T00:00:00Z --timeout 3600 --json

# nightly watchdog: the first line decides — `exit …` hands off, `work …` means a card is already claimed
llm-wiki watchdog --pick
```

**Overnight watchdog.** Unattended loops die at night (model quota, a session that stops mid-card). Register a host automation that runs `llm-wiki watchdog --pick` every 15 minutes from 21:00 to 09:00 — `llm-wiki watchdog register` prints the exact title, cron and prompt to paste. There is nothing to arm: with no live session (a live claim, board activity, an llm-wiki command or a tracked-file edit within the last 20 minutes) the board decides the night — expired-claim cards are reclaimed first, then the next card, until the loop's stop rule. `llm-wiki watchdog hold "why"` silences a workspace; every verdict lands in `.zcode/overnight/watchdog.log`, and `llm-wiki board` shows `hold` and the last verdict.

## What `init` creates

```
your-repo/
├── docs/
│   ├── raw/               # daily logs (YYYY-MM-DD.md) — wiki-log writes here
│   ├── wiki/              # compiled knowledge
│   │   ├── index.md       # auto-rebuilt by `compile index`
│   │   └── concepts/ patterns/ antipatterns/ answers/
│   └── kanban/            # card-per-file kanban
│       ├── board.yml      # statuses, WIP limit, claim timeout
│       ├── cards/         # active: todo / doing / review (frontmatter status)
│       ├── done/ superseded/ abandoned/   # termination = the folder
│       └── activity.jsonl # append-only audit log (10k line cap)
├── AGENTS.md             # seeded once if absent — "which skill when" for every session
├── .agents/skills/        # canonical skills (ZCode, Cursor, …)
├── .claude/skills/        # mirror for Claude Code
├── scripts/               # docs/skill sync scripts (marker-protected copies)
└── githooks/pre-commit    # CLAUDE.md drift guard + skill mirror + uncompiled-log nudge
```

## Updating

You normally don't update by hand — the CLI updates itself (see **Self-update** below). After a version change, the first `llm-wiki` command you run re-syncs the skills, hooks, and scripts copied into your repo; they are **marker-protected copies** (it prints one summary line; `llm-wiki init --check` shows the full report, `llm-wiki init` applies manually as before):

```bash
npm update -g @kybird/llm-wiki    # manual: apply a new version now, then run any llm-wiki command — copies auto-update
```

The version stamp lives per-repo in `~/.llm-wiki/auto-update/` (override with `LLM_WIKI_STATE_DIR`), never inside your repo. Opt out with `"autoUpdate": false` in `llm-wiki.config.json`, or `LLM_WIKI_NO_AUTO_UPDATE=1` for a single run.

**qmd companion update.** If `@tobilu/qmd` (the optional semantic-search backend) is installed on the machine, the same auto-update pass also brings it to the latest version (`npm i -g @tobilu/qmd@latest`). A machine-wide stamp means only the first repo to run a command pays the npm cost. Not installed → never installed by llm-wiki (the optional dependency stays optional). A failed update warns one line and retries on the next opportunity; `LLM_WIKI_STATE_DIR` isolation also isolates this global side effect.

**Reranker repair build (Windows + NVIDIA).** qmd 2.9.0 pins `node-llama-cpp` to exactly 3.22.3, whose prebuilt win32 CUDA binary crashes the reranker with `CUDA error: out of memory` however much VRAM is free; the repair is 3.22.4. Until qmd ships it, llm-wiki applies it itself — this pass is the only thing that touches qmd on every machine, so it is where the fix travels. The qmd copy llm-wiki actually runs gets `npm i node-llama-cpp@3.22.4 --no-save` **inside the qmd directory**: started by the pass after an llm-wiki version change, and again whenever a `search` hits the CUDA crash (the patch is unsaved, so a repo `npm install` or a qmd reinstall reverts it). The install is detached and downloads a lot of binaries; it prints one start line and the first command after it finishes reports the outcome. Commands that run qmd themselves (`search`, `compile index`) start the patch only once their own qmd work is over — npm swapping the package underneath a running qmd kills it with missing-module/build errors rather than the CUDA crash (measured on a device whose first command after the update was `search`), and a crash is not what the retry recognizes. While that first patch is still pending, `search` runs on Vulkan from the start and returns results without a crash trace; later, a `search` that hits the CUDA crash retries the hit collection on Vulkan. A crash seen within an hour of a previous attempt (install still running, or just failed) is said in one line instead of being silently swallowed. Only a known-bad version is replaced — other versions, and qmd copies llm-wiki doesn't run, are left alone. Once qmd ships a release with node-llama-cpp ≥ 3.22.4, the companion update pulls it and the patch retires by itself. Same opt-outs as above. To apply it by hand instead: `cd "$(npm root -g)/@tobilu/qmd" && npm i node-llama-cpp@3.22.4 --no-save`.

**Self-update.** Once a day per machine, a `llm-wiki` command compares its own version with the npm registry. If the registry is newer, it starts `npm i -g @kybird/llm-wiki@<version>` in a detached background process, prints one line (`· llm-wiki v0.13.0 → v0.14.0 자동 갱신 시작 …`), and returns immediately; the next command reports the outcome (`자동 갱신 완료`, or `자동 갱신 실패 …` with the manual command). The command after that runs the new version, and the pass above re-syncs your repos' copies. It only ever replaces a **real global install** (a directory under `npm root -g`): an `npm link`, a source checkout (`node bin/llm-wiki.js`), an npx cache, or a per-repo install is left untouched and nothing is printed. A failed or offline check is silent and retried the next day. The same opt-outs apply (`"autoUpdate": false`, `LLM_WIKI_NO_AUTO_UPDATE=1`; `LLM_WIKI_STATE_DIR` isolation disables it in tests). While npm is swapping the package — a few seconds — a command that starts in that window can fail once; rerun it. What the registry comparison cannot see: a checkout that is *ahead* of the registry (this source repo with unreleased commits) — there the global CLI and the registry agree, so use `npm link` or `node bin/llm-wiki.js` (see [Development](#development-this-repo)).

The contract: a copy keeps its version marker (`skill-version:` in skills, `llm-wiki-template-version:` in hooks and scripts) only while it is unmodified. **To customize a copy, delete its marker line** — updates then treat it as yours and never overwrite it. Repos that keep their own canonical hook can skip the copy entirely: set `"hooksPath": "templates/githooks"` in `llm-wiki.config.json`. The seeded `AGENTS.md` stays yours: only the block between `llm-wiki:section` markers (absent in old seeds) is package-managed; everything outside the markers is never touched.

### Same-version divergence guard (0.11.0)

If a copy carries the **same version number as the package but different content**, the copy has **forked** — both sides bumped their counters independently (a double counter). Treating "same version" as normal and overwriting is exactly how locally-evolved skills got silently rolled back to old templates (2026-10-13 / 2026-11-09 incidents). Since 0.11.0, `llm-wiki init`, the npm auto-update, and `llm-wiki skills sync` compare content (hash, EOL-normalized) before touching a copy: a same-or-higher-version copy with different content is reported as `diverged` with both hashes and **never overwritten — `--yes` included**.

Resolve a divergence one of two ways:

- **Local evolution is valuable** → backflow it: merge your version into the canonical skill repo (or `skills add` your own repo as a source) and let the canonical side bump the version — the version counter has a single source of truth.
- **The package wins** → delete that skill directory (`rm -rf .agents/skills/<name> .claude/skills/<name>`) and run `llm-wiki init` (or `skills sync`) to install fresh.

### Upgrading from ≤ 0.6.x (script-era skills)

If your repo locally evolved skill prompts while on an old CLI, **order matters**:

1. **Commit your current `.agents/skills/` (recovery point), and backflow any local evolution you care about** into the canonical repo first.
2. Then `npm i -g @kybird/llm-wiki@latest`.
3. Run any llm-wiki command (auto-update applies) and check `llm-wiki init --check` — un-backflowed local edits that kept an old marker version will be overwritten as a normal update; upgrading first and backflowing later is how the rollbacks happened.

Old script-era skills (`node .claude/skills/*/scripts/*.js`) have no version marker: they are reported as `user-modified` and left alone until you delete them — the CLI-based skills shipped since 0.7.0 replace them.

## Configuration (optional)

Create `llm-wiki.config.json` in your repo root:

```json
{
  "projectName": "my-project",
  "collections": {
    "wiki": "my-project-wiki",
    "raw": "my-project-wiki-raw"
  },
  "hooksPath": "templates/githooks"
}
```

- `projectName` — appears in the `index.md` header (omitted if unset).
- `collections` — QMD collection names (defaults derive from your repo's folder name; unique names matter — colliding names silently cross-contaminate search across projects).
- `hooksPath` — set it and `init` won't create a `githooks/` copy; your repo uses that path directly (for repos that vendor their own hook source).

You can also set `LLM_WIKI_ROOT=/path/to/doc-parent` to point at a `docs/` outside the repo.

**Git worktrees:** the board is a project resource, not a branch resource — no matter how many linked worktrees you have, cards, claims and the activity log (`docs/kanban/`) live in one place, the primary worktree's `docs/`. `findDocRoot` resolves a linked worktree to the primary worktree's `docs/` (via `git rev-parse --git-common-dir`). Intended side effect: `pick`/`done` run from a secondary worktree modify files in the primary worktree — those changes stay uncommitted there and are committed there. Set `LLM_WIKI_WORKTREE_LOCAL=1` to restore the old cwd-based (per-worktree) behavior.

## How the knowledge flows

```
agent fixes a bug
      │
      ▼  wiki-log skill
docs/raw/2026-07-24.md   (Case: grounding + error + fix + analysis)
      │
      ▼  wiki-compile skill (LLM extracts & synthesizes)
docs/wiki/patterns/foo.md   docs/wiki/antipatterns/bar.md
      │
      ▼  llm-wiki compile index
docs/wiki/index.md   + QMD embeddings
      │
      ▼  next agent session
llm-wiki search "foo"   →  reads the pattern, avoids repeating the mistake
```

Raw logs are the source of truth; compiled wiki pages are derived. The `status:` field (`active` / `deprecated` / `superseded`) lets knowledge evolve without losing history.

## Agent-docs & skill sync (bonus)

`init` also installs a `pre-commit` hook that keeps your agent-instruction files in sync:

- Edit `CLAUDE.md` (canonical) → `agents.md`, `GEMINI.md` auto-mirror on commit.
- Edit `.agents/skills/` (canonical) → `.claude/skills/` auto-mirrors.
- Editing a copy directly is rejected with a clear message.

This lets you target multiple agent CLIs from one canonical source. If you don't want it, simply skip `git config core.hooksPath githooks`. Package-level updates of the copied skills/hooks/scripts follow the marker contract — see [Updating](#updating).

## QMD / semantic search

[`@tobilu/qmd`](https://github.com/tobi/qmd) provides local vector embeddings (no network) for semantic search. It's an **optional** dependency:

- Installed → `llm-wiki search` merges QMD semantic results on top of the grep results.
- Absent → grep-only; exact matching still fully works (ranked by matched keywords, with line snippets).

Grep always runs — semantic search is a supplement, never a replacement. First use downloads a ~300 MB embedding model to `~/.cache/qmd/models/`. For CUDA/build issues, see [TROUBLESHOOTING.md](TROUBLESHOOTING.md).

**Windows + NVIDIA**: if `search`/`compile` intermittently dies with `CUDA error: out of memory` (even with plenty of VRAM left), that's a node-llama-cpp 3.22.3 binary defect — qmd 2.9.0 pins that exact version. The fix lives in node-llama-cpp 3.22.4, and llm-wiki applies it to the qmd copy it runs (see **Reranker repair build** under [Updating](#updating)); `search` retries the hit collection on Vulkan, so results still come back while it lands. If the start line never turns into a completion line, apply it by hand, inside that qmd copy's directory:

```bash
cd "$(npm root -g)/@tobilu/qmd" && npm i node-llama-cpp@3.22.4 --no-save   # the copy llm-wiki usually runs
```

Details, revert conditions and the verification command: [TROUBLESHOOTING.md](TROUBLESHOOTING.md) ("node-llama-cpp 고정 함정과 수리 빌드 패치").

## Development (this repo)

This repo dogfoods itself:

```bash
npm link          # global `llm-wiki` runs this working tree
llm-wiki init     # syncs skills + scripts into this repo (marker-aware)
git config core.hooksPath templates/githooks
```

`llm-wiki.config.json` here declares `"hooksPath": "templates/githooks"`, so `init` never creates a `githooks/` copy — the active hook *is* the canonical template. See [docs/improvement-plan.md](docs/improvement-plan.md) for the roadmap state and [docs/plan.md](docs/plan.md) for the design record.

Regression tests (round-trip serialization, duplicate titles, non-card pick, concurrent writes) run on throwaway boards — never touch this repo's `docs/`: `npm test`.

## License

MIT
