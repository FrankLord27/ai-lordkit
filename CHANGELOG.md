# Changelog

All notable changes to ai-lordkit. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versions follow [SemVer](https://semver.org/).

## [Unreleased]

## [0.3.3] - 2026-12-23

### Added

- `templates/app-web`: two-step verification with an authenticator app (TOTP) and 10 single-use backup codes. Optional for users, required for `ADMIN` in the API before any administration route. New screen `/cuenta/seguridad` (QR drawn in the browser plus manual key), second step at login, `pnpm admin:mfa-reset` for a lost phone (interactive, audited) and an additive migration. New dependency: `qrcode.react` 4.2.0 (no transitive dependencies).

### Security

- `templates/app-web`: a correct password with the second step pending creates no session, only an opaque 5-minute, 5-attempt, single-use state. TOTP secrets are encrypted with AES-256-GCM under their own versioned key and each code works once, even in parallel. Enabling, disabling and regenerating codes ask for password and code, send a notice and close the other sessions. Email recovery and the known-browser mark never skip the code.

### Changed

- `templates/app-web`: **new required variable `MFA_ENCRYPTION_KEYS`** in every environment; `pnpm setup:local` generates it, but an existing `.env` must add it (`1:` followed by `openssl rand -hex 32`). `POST /auth/login` may now answer `mfaRequired` instead of the user, and existing administrators must enable the second step before using administration routes.

## [0.3.2] - 2026-12-23

### Added

- `templates/app-web`: password recovery and email confirmation by single-use link (60 minutes, stored hashed, token in the URL fragment), with per-IP and per-account limits, queued delivery (BullMQ) over SMTP or, in development, to files in `.mail/`, three new screens and two migrations that keep existing data. A new link cancels the previous ones only once its mail is sent, so a failed delivery leaves the last one working; using one cancels the rest. New dependencies: `bullmq` 6.7.14 and `nodemailer` 10.6.6.
- `templates/app-web`: account emails go out as plain text and as HTML from the same sentences (tables, inline styles, every value escaped, no third-party resources). The application name, an optional logo served from `WEB_ORIGIN` and neutral colors live in `apps/api/src/mail/mail.theme.ts`; in development `.mail/` keeps both versions.

### Security

- `templates/app-web`: closes the known limit from 0.3.1. An owner blocked by an ongoing attack can recover by email and log in from that browser; the attacker stays limited. Changing the password ends every session, forgets known browsers and sends a notice.

### Changed

- `templates/app-web`: **an account must confirm its email before it can log in.** Existing accounts are marked as confirmed by the migration and `pnpm admin:create` creates a confirmed one. Production now needs `SMTP_HOST` and `MAIL_FROM` or the API does not start.
- CI: the Windows jobs only run on demand (`workflow_dispatch`); pull requests and `main` check Linux and macOS.

### Fixed

- `templates/app-web`: registration, login and logout wait 15 seconds instead of 5 before reporting a connection failure; a slow registration said it had failed although the account existed.

## [0.3.1] - 2026-12-23

### Security

- The API example pins Prisma’s transitive dependencies to patched versions of `mysql2` (3.25.0) and `effect` (3.22.1).
- The installer stops before changing files if `~/.claude-backups` resolves to the managed `transitions-dev` directory or any of its subdirectories.
- `templates/app-web`: a third party could lock the owner out by spending the 50-attempts-per-account limit. A successful login now leaves a known-browser cookie (random, `HttpOnly`, 30 days, stored hashed and bound to the account, rotated on each login) that has its own limits. It grants no access. Known limit: from a new browser, an ongoing attack still blocks the owner until email recovery exists.

### Fixed

- `templates/app-web`: the web app now renews the session when the 15-minute access expires, in the browser only and one tab at a time (Web Locks), keeping rotation, reuse detection and the 7-day limit. Adds `/cuenta` as the private-page example and returns to the internal destination after login. Server components see the session only when web and API share a host.

## [0.3.0] - 2026-12-23

### Security

- `guard.sh` rewritten: it now splits the command the way the shell does (quotes, `;`, `&&`, pipes, `$(...)`, `<(...)`, backticks, here-docs, `bash -c`, `eval`) and applies each rule to the program and its unquoted arguments instead of matching regexes against the raw text. On a 160-case adversarial battery the old guard let 124 of 126 dangerous commands through and blocked 21 of 34 legitimate ones; the new one lets 12 through (documented limits: no variable or alias expansion) and blocks 1 (`env | grep`, on purpose). New rules for `gh`, `docker compose down -v`, `docker compose config`, mounted host paths, `find -delete`, `git -c alias`, `git push --mirror`, `prisma migrate reset`, `redis-cli FLUSHALL` and pnpm's `minimumReleaseAge`. The battery is now part of `hooks/test-guard.sh` (219 cases).
- `settings.json`: `Bash(git *)`, `Bash(gh *)`, `Bash(pnpm *)`, `Bash(docker compose *)`, `Bash(prisma *)` and `Bash(docker exec * psql *)` replaced by specific subcommands; in auto mode a command matched by an allow rule skipped the classifier. `autoMode.classifyAllShell` is on. New `deny` rules for `Edit` on the hooks, `settings.json`, shell profiles, `~/.ssh` and env files, and for `pnpm config set/delete`. `Bash(rm -rf /*)` (it matched every absolute path) is now `Bash(rm -rf /)`. More destructive commands moved to `ask`.

### Fixed

- Five skills (`nestjs-security-hardening`, `desarrollo-por-etapas`, `http-query-docs`, `erp-saas-core`, `memory-bank-context`) did not load in Copilot CLI: invalid YAML or a description over 1,024 characters. All skills load now.
- Codex cut `nestjs-security-hardening` at 8,000 bytes of 42,000. It is now a short index with the full checklist plus five files in `references/`; no rule was dropped.
- `/new-project` works from any folder: the installer records where the kit lives (`~/.claude/.lordkit-dir`) and `scripts/copiar-plantilla.sh` copies the template without dependencies, builds or local env files.
- Updating an installation older than the file registry kept outdated agents and commands as if you had edited them. Files identical to any version the kit ever published (`compat/publicados.sha256`) are now updated; edited ones are kept, with a warning.
- `update` keeps the section graphify adds to `CLAUDE.md` and no longer turns a plugin you disabled back on.
- `install`, `harden` and `doctor` warn when Node is not 24 (26 was accepted, then rejected by the template) and say how to get it. On Windows the installer asks winget for Node 24 instead of the current LTS.
- User listing in the canonical example is paginated (cursor, up to 100).
- `install.sh plugins` prints why a plugin failed to install instead of hiding the error.
- `install.sh deps` loads nvm, fnm or volta before checking for Node. A non-interactive shell does not read `.zshrc`, so on a machine with Node from nvm it installed a second system Node 24 from NodeSource.

### Added

- `templates/app-web`: starter project (Next.js 16, NestJS 11, Prisma 7, Tailwind v4, Zod) with server sessions, user roles that never come from the client, tests and one command for the local setup (`pnpm setup:local`). `/new-project` uses it.
- `scripts/huellas.sh` runs in CI: every agent and command version must be in `compat/publicados.sha256` before it is published (`--write` adds it).
- `scripts/check-skills.mjs` runs in CI: valid front matter, name, description length, `SKILL.md` size and links. `check-normas-auth.sh` and `check-ejemplos.sh` fail when a file they should review is missing.
- `ui-ux-polish` against the second default AI look (cream, serif headings, terracotta, side border, spaced uppercase labels): `ui-check` warns about it, about fonts that never loaded and about how far down the first record is on mobile (mark it with `data-first-data`); style warnings can be justified in `DESIGN.md`. It also saves blurred-text captures for a blind "what business is this?" test, and `--review` checks the stored review by another AI (missing or incomplete means pending). Glossary: Navbar is no longer mapped to `navigation-menu`. The skill asks for the owner's reference screens first (keep / improve / why), signals measure missing intent rather than banned styles, and `--review` now requires both blind and normal captures, a captured answer per question and an identified business, reporting format and verdict separately. Glass, transitions and skeletons are accepted resources with Tailwind v4 recipes (`references/efectos.md`: when, layers, worst-case contrast, fallbacks, performance); neither glass nor animation counts as an AI signal on its own, and the owner now picks among three palettes shown on the same screen before anything is built. The guide records the order that worked (composition first, several palettes on the same screen, the owner picks by touching a prototype, then build) and a glass recipe with soft background light, one reserved accent, blur only where content passes underneath and content-shaped skeletons.
- `ui-check` also sweeps 320, 390, 1920, a phone in landscape (844x390) and both sides of every breakpoint the page really uses (`@media`, `matchMedia`, `@container`, found by bisecting the window width), looking for sideways scroll, clipped content and overlaps. Each finding names the widths and the element at fault. `ui-ux-polish` gains `references/estructura.md` (structure that holds at any width, adapted from `better-layout` and `viewport-audit` in [jakubkrehel/skills](https://github.com/jakubkrehel/skills), MIT) and `references/guias-web.md`: the `web-design-guidelines` pass is now part of step 5, with a checklist for agents without plugins.
- Other agents: `./install.sh agentes` (also run by `update` and `restore`) gives Codex CLI, Antigravity CLI, GitHub Copilot CLI and OpenCode, when installed, the kit's rules (generated from `CLAUDE.md` without what only exists in Claude Code), its skills in `~/.agents/skills`, Context7 and the env-file and key guard (`guard.sh` directly in Codex; `compat/guard-adapter.sh` for the others, which also covers their file-read tools). It merges into files that already hold Orca's hooks and MCP config without removing or reordering anything, backs them up first, is idempotent and never touches credentials. `uninstall` removes it again. Tests in `tests/agentes/`.
- `skills/fullstack/references/performance-checklist.md`: 31 performance rules to apply while writing code (pagination, `select`, N+1, indexes, connection pool, timeouts, queues, Redis cache, streaming, tracing; skeletons, debounce, optimistic UI, images, fonts, third-party scripts, code splitting, virtualization, browser cache, RUM, slow-network testing). `CLAUDE.md` makes it part of "done", `backend-architect` and `frontend-specialist` report against it, and `code-reviewer` blocks on its critical rules.
- Design plugins in the `ai-lordkit` catalog, pinned to an upstream commit: `emil-design-eng`, `review-animations`, `improve-animations` and `animation-performance` ([emilkowalski/skills](https://github.com/emilkowalski/skills), MIT), `impeccable` ([pbakaus/impeccable](https://github.com/pbakaus/impeccable), Apache-2.0, full plugin with its agents and hooks) and `taste-skill` ([Leonxlnx/taste-skill](https://github.com/Leonxlnx/taste-skill), MIT).
- `figma@claude-plugins-official` (Figma's official MCP) declared and off by default; turn it on in your private layer.
- Skill `testing-actions`: layered testing strategy and GitHub Actions pipelines in stages (`needs:`) with one icon per category (🧹 Lint, 🔎 Type Check, 🧪 Unit, 🔗 Integration, 🏗️ Build, 🎭 E2E, 💨 Smoke, ♿ Accessibility, 🏁 Pipeline Summary). The summary job reads the real results of every stage into `$GITHUB_STEP_SUMMARY` and fails if any stage failed. Rules against hiding failures, minimal permissions, and notes for self-hosted runners (cleanup between runs, ports, no sudo, security). Includes the full audit prompt and a workflow template in `references/`.
- Native Windows support through Git Bash (`get.sh` and `install.sh` accept `MINGW*`/`MSYS*`). `./install.sh deps` installs `jq`, `gh`, Node 24 LTS, `uv` with `winget` and pnpm through `corepack` into `~/.local/bin` (no admin needed). WSL keeps working.
- `.gitattributes`: bash scripts, hooks and JSON always use LF, even with `core.autocrlf=true` (CRLF broke them when cloned on Windows).
- `guard.sh` blocks recursive `rm` on a drive root (`C:\`, `C:/`, `/c/`) and on the user folder (`/c/Users/<name>`, `$USERPROFILE`), with tests.
- `windows` job in `.github/workflows/check.yml` (Git Bash on `windows-latest`).
- README (en/es): animated platform strip (`assets/platforms-light.svg`, `assets/platforms-dark.svg`) and badges for Windows, macOS, Linux and WSL, plus a Windows note next to the install command. Official logos (Apple, Tux, Ubuntu from [Simple Icons](https://simpleicons.org), CC0; Windows 11 four-pane mark); the names and logos belong to their owners. The animation respects `prefers-reduced-motion`.
- UI transitions from [transitions.dev](https://transitions.dev): `install.sh` downloads the free `skills/transitions-dev` folder (pinned commit, SHA-256 of its files verified) into `~/.local/share/transitions-dev` on install, `update`, `restore` and `agentes`; none of its code lives in this repository. Guide `skills/ui-ux-polish/references/transiciones.md`. `AI_LORDKIT_TRANSITIONS=0` skips it and `uninstall` removes only the kit-managed copy.

### Changed

- Smaller kit: 16 skills instead of 30. The eleven library guides (`nestjs-docs`, `prisma7-docs`, `react-docs`...) are now references inside `fullstack` and `nestjs-security-hardening`; every security rule was kept.
- New installations start with seven optional design, animation and React plugins turned off; `impeccable` and `frontend-design` stay on. `update` respects what you already chose.
- `CLAUDE.md` and `WORKFLOW.md` are shorter: what a skill already says lives only in that skill. Skill and agent descriptions are shorter too, so CLIs with a description budget cut less.
- `performance-database.md` shows the Prisma 7 pool (`PrismaPg` with `max` and timeouts; `?connection_limit` no longer applies) and `performance-frontend.md` uses `preload` instead of the deprecated `priority` on `next/image`.
- `ui-ux-polish` is now the entry point for UI design: a table says which design skill to load (`taste-skill` for new pages, `impeccable` for existing UI, `emil-design-eng` and its animation skills for motion, `web-design-guidelines` for guideline reviews), and its Tailwind v4 rules win over theirs. `CLAUDE.md`, `WORKFLOW.md` and `frontend-specialist` point there first.
- `./install.sh plugins` refreshes marketplaces that are already registered, so `update` installs plugins newly added to a catalog without manual steps.
- Hooks convert `C:\...` paths from Claude Code (`cygpath`) in `guard.sh` and `format.sh`; `notify.sh` shows a balloon from Git Bash too.
- `jq.exe` ends lines with CRLF: a wrapper strips the `\r` in the hooks, `install.sh` and `mem-search.sh`.
- `write_settings` uses a temp file instead of `<(...)`, which `jq.exe` cannot open.
- Tests run with a `PATH` that also holds `jq` and `git` (they do not live in `/usr/bin` on Windows).

### Removed

- Skills `prompt-master`, `memory-bank-context` and `skills-bundle`. `update` keeps your copy if you edited it.

## [0.2.0] - 2026-10-27

### Added

- README rewritten: why the kit exists and its goals, what makes it different, Mermaid diagrams (install, session, agent team, block cycle, public/private layers), repository tree, full command reference (`get.sh`, every `install.sh` command, the `claude` wrapper, slash commands), every skill, agent and hook, author section and donations. Full Spanish version in `README.es.md`. Hand-made SVG banner, feature cards and donation buttons in `assets/`, with light and dark versions.
- Skill `brechas`: checks `pnpm-lock.yaml` or `package-lock.json`, the MCP servers in the kit, the private layer and `.mcp.json`, and the Claude Code version against OSV.dev (GitHub Advisory Database and OpenSSF malicious packages), CISA KEV and EPSS. Report with links and fixed versions in `docs/seguridad/`, accepted risks in `.brechas-ignorar`, optional recent news with sources. Node 24, no dependencies, no API keys. `blindar todo` delegates the dependency phase to it.
- Optional hook `supply-guard.sh` (off by default, `AI_LORDKIT_SUPPLY_GUARD=1`): blocks installing or running a package version flagged as malicious and asks before one published less than 7 days ago.
- Skill `crear-app`: when someone says they want to build an app and doesn't know what to use, an interactive picker (`AskUserQuestion`) asks the type of app, architecture, tools and platforms, recommended option first. The choice goes to `docs/METODO.md` (new `Herramientas:` line) and the project starts with Block 0. `elegir-metodo` asks its question with the same picker.

- Skill `blindar`: security audit of your own code, mandatory at the close of every block (gate C5 of `desarrollo-por-etapas`) and as a full 12-phase audit with `/blindar todo` (hardening stage D). Six checks: input validation, rate limiting per user and IP, error leaks, tokens and sessions, CORS, routes without auth or validation. Findings with `file:line`, fixes with tests, report in `docs/seguridad/`, depth by mode.
- Work modes `completo`, `intermedio` (default) and `ahorro` as output styles in `output-styles/`. `claude --modo <mode>` sets the style and the effort (`xhigh`, `medium`, `low`), and Sonnet in `ahorro`. Your own `--model` or `--effort` wins.
- The status line shows the mode, the effort and the estimated session cost.
- `desarrollo-por-etapas`: C1 now starts with concrete user scenarios, from which come the tasks and the Given/When/Then criteria that become tests. `elegir-metodo` finds blocks from one-line scenarios.
- `tests/modos/test.sh`: the launcher in bash and zsh, and the status line.
- `microservicios` skill: microservices as an alternative architecture, with when not to use it, the pieces (gateway, contracts, events with outbox, compose) and a Block 0 for services. `elegir-metodo` now also records the architecture in `docs/METODO.md`.

### Changed

- `elegir-metodo` recommends with pros and cons, shows the alternatives, waits for your choice and records method changes in `docs/METODO.md`.
- `backend-quality-gate` is now the "backend first, module by module" method: `elegir-metodo` offers it as an alternative to blocks, and it only runs when you pick it.
- `WORKFLOW.md` links the block method skills; `/new-project` ends in `elegir-metodo` and Block 0; `CLAUDE.md` says when to use each agent.
- CI: actions on Node 24 pinned by SHA, fixed runner versions (`ubuntu-26.04`, `macos-26`), monthly Dependabot with a 7-day cooldown, ShellCheck over every test.
- `fullstack` CI templates: actions on Node 24 pinned by SHA, Node 24, pnpm from `packageManager`, `setup-buildx-action` for the build cache, and a Dependabot section.

### Fixed

- Broken references: `backend-architect` pointed to an old path, and `erp-saas-core`, `memory-bank-context` and `blindar` cited skills the kit doesn't ship.
- `CHECKLIST.md` installs pnpm with Corepack instead of npm.

## [0.1.0] - 2026-10-27

First public release.

### Security

- `guard.sh` strips git's global options (`-C`, `-c`, `--git-dir`) before checking, so `git -C . push origin main` is blocked like `git push origin main`.
- `guard.sh` blocks any mention of an env file, whatever program reads it (`node -e`, `python -c`, `tac`, `find -exec`, `cp` elsewhere). Writing one, `-f .env` and `--env-file` stay allowed.
- `node *`, `cp *` and `mv *` are no longer auto-approved.
- Removed the `git push * main*` deny rules: they also blocked branches like `fix/main-menu`. `guard.sh` covers pushes to `main`.
- Third-party skills in `.claude-plugin/marketplace.json` are pinned to an upstream commit.
- `get.sh` installs the latest release by default instead of `main`.

### Added

- One-command installer `get.sh` for Linux and macOS (and Windows: native Git Bash or WSL).
- Plugin marketplaces and enabled plugins in `settings.json`; `./install.sh plugins`.
- Native memory plus the `mem-search` skill, replacing claude-mem.
- Block-based development (vertical slices): skills `elegir-metodo`, `desarrollo-por-etapas` and `mapa-bloque` (interactive HTML map of a block, built from the TypeScript compiler).
- `.github/FUNDING.yml`: Sponsor button (GitHub Sponsors and PayPal).
- `./install.sh rollback`: puts back the config from before the last `update`.
- `./install.sh uninstall`: removes what the kit installed, with a backup.
- `hooks/notify.sh`: desktop alerts on Linux, macOS and WSL.
- `hooks/statusline.sh`: status line with model · folder · git branch.
- `SECURITY.md`, issue and PR templates, this changelog.
- CI: ShellCheck and a test of update, rollback and uninstall.

### Changed

- `update` no longer overwrites `~/.claude/settings.json`: the keys the kit declares are written, everything else you set is kept.
- Off by default: `superpowers`, `hookify`, `pr-review-toolkit`, `commit-commands`, `sentry`, `vercel`, `hostinger`. Turn on the ones you use in your private layer. If you installed the kit before, `update` marks them off.
- `settings.json` no longer pins `model` or `alwaysThinkingEnabled`.
- `CLAUDE.md` trimmed to 100 lines.
- A fresh Mac gets a `~/.zshrc` so `~/.local/bin` is in `PATH` and `claude --kimi` works.

[Unreleased]: https://github.com/FrankLord27/ai-lordkit/compare/v0.3.3...HEAD
[0.3.3]: https://github.com/FrankLord27/ai-lordkit/compare/v0.3.2...v0.3.3
[0.3.2]: https://github.com/FrankLord27/ai-lordkit/compare/v0.3.1...v0.3.2
[0.3.1]: https://github.com/FrankLord27/ai-lordkit/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/FrankLord27/ai-lordkit/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/FrankLord27/ai-lordkit/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/FrankLord27/ai-lordkit/releases/tag/v0.1.0
