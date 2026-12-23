<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/banner-dark.svg">
  <img alt="ai-lordkit: one command turns a fresh machine into a complete, safe Claude Code setup" src="assets/banner-light.svg" width="100%">
</picture>

Agents, skills, hooks, work modes and MCP servers for building real software with AI, one usable block at a time.

[![CI](https://github.com/FrankLord27/ai-lordkit/actions/workflows/check.yml/badge.svg)](https://github.com/FrankLord27/ai-lordkit/actions/workflows/check.yml)
[![Install test](https://github.com/FrankLord27/ai-lordkit/actions/workflows/install.yml/badge.svg)](https://github.com/FrankLord27/ai-lordkit/actions/workflows/install.yml)
[![Release](https://img.shields.io/github/v/release/FrankLord27/ai-lordkit?sort=semver)](https://github.com/FrankLord27/ai-lordkit/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Sponsor](https://img.shields.io/badge/sponsor-%E2%9D%A4-ea4aaa?logo=githubsponsors)](#-support-the-project)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/platforms-dark.svg">
  <img alt="Supported platforms: Windows (Git Bash), macOS, Linux and WSL, all tested in CI" src="assets/platforms-light.svg" width="760">
</picture>

[![Windows](https://img.shields.io/badge/Windows-Git_Bash-0078D4?logo=windows&logoColor=white)](#windows)
[![macOS](https://img.shields.io/badge/macOS-supported-000000?logo=apple&logoColor=white)](#-installation-details)
[![Linux](https://img.shields.io/badge/Linux-supported-FCC624?logo=linux&logoColor=black)](#-installation-details)
[![WSL](https://img.shields.io/badge/WSL-Ubuntu-E95420?logo=ubuntu&logoColor=white)](#windows)

**English** · [Español](README.es.md)

<a href="https://github.com/sponsors/FrankLord27"><img alt="Like ai-lordkit? Sponsor it on GitHub, from $3/month or one-time" src="assets/sponsor-banner.svg" width="640"></a>

</div>

```bash
curl -fsSL https://raw.githubusercontent.com/FrankLord27/ai-lordkit/main/get.sh | bash
```

> **Windows?** Run it in **Git Bash** (comes with [Git for Windows](https://git-scm.com/download/win)). `deps` installs the rest with `winget`. More in [Windows](#windows).

> **Not an official Anthropic project.** This is a community setup for [Claude Code](https://docs.anthropic.com/en/docs/claude-code). It is not affiliated with or endorsed by Anthropic.

> Instructions and skills are written in **Spanish**, and `CLAUDE.md` tells Claude to answer in Spanish. To use another language, add a line like "Always answer in English" to your private layer's `CLAUDE.md` (it's appended last, so it wins). Issues and PRs in English or Spanish are welcome.

## Contents

- [Why this exists](#-why-this-exists)
- [What makes it different](#-what-makes-it-different)
- [Quick start](#-quick-start)
- [How it works](#-how-it-works)
- [Repository structure](#-repository-structure)
- [Command reference](#-command-reference)
- [Skills](#-skills)
- [Agent team](#-agent-team)
- [Hooks](#-hooks)
- [Work modes](#-work-modes-full-balanced-saver)
- [Building by blocks](#-building-by-blocks)
- [Security model](#-security-model)
- [Public layer and private layer](#-public-layer-and-private-layer)
- [Memory across sessions](#-memory-across-sessions)
- [MCP servers and connectors](#-mcp-servers-and-connectors)
- [Plugins](#-plugins)
- [Other agents](#-other-agents-codex-antigravity-copilot-cli-opencode)
- [Installation details](#-installation-details)
- [About the author](#-about-the-author)
- [Support the project](#-support-the-project)
- [Contributing and license](#-contributing-and-license)

## 🎯 Why this exists

Claude Code is powerful out of the box, but getting it to work **well** takes a lot of setup: instructions, permissions, safety hooks, subagents, skills for your stack, MCP servers, plugins. Doing that by hand on every machine (and again after formatting one) is slow, and easy to get wrong in ways that cost money or leak data.

ai-lordkit started as the personal setup of a fullstack developer building SaaS products and school systems with AI. It grew into a kit anyone can install with one command. Its goals:

1. **One command, any machine.** A freshly formatted Linux or macOS machine (or Windows, native with Git Bash or through WSL) gets Claude Code plus the whole configuration in minutes. Running the command again updates it.
2. **Safe by default.** Claude Code can run commands on your machine. The kit blocks the dangerous ones (deleting your home folder, reading `.env` files, pushing to `main`, `curl | sh`), hardens pnpm against supply-chain attacks and checks your dependencies against public advisories.
3. **Productive, not just configured.** A team of 13 specialized agents, skills for a modern TypeScript stack and a method that keeps the AI from losing the thread on big projects.
4. **Cheap when it can be.** Three work modes trade depth for tokens, and the status line shows what each session costs.
5. **Yours, without leaking you.** Everything personal (clients, projects, tokens, your own rules) lives in a separate private layer applied on top, and a scanner stops it from ever reaching the public repo.

## ✨ What makes it different

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/features-dark.svg">
  <img alt="Block method and block map; public and private layers with a leak scanner; Spanish-first LatAm stack; security at three moments" src="assets/features-light.svg" width="100%">
</picture>

## 🚀 Quick start

```bash
# 1. Install (Linux, macOS, Git Bash or Ubuntu inside WSL on Windows)
curl -fsSL https://raw.githubusercontent.com/FrankLord27/ai-lordkit/main/get.sh | bash

# 2. Open a new terminal and log in
claude

# 3. Inside Claude Code, check that everything loaded
/agents      # the 13 subagents
/context     # what each session loads
```

Then just talk to it. A few things to try:

| You say or type | What happens |
| --------------- | ------------ |
| "I want to build an app for…" | `crear-app` shows a clickable picker for architecture and tools, then starts Block 0 |
| `/new-project` | Creates a project with the fullstack standard (asks name, type and whether it has a mobile app) |
| `/mapa-bloque login` | Interactive HTML map of the `login` block in `docs/mapas/` |
| `/blindar` | Security audit of the block you just finished, with fixes and a report |
| `/brechas` | Checks your dependencies against OSV.dev, CISA KEV and EPSS |
| `claude --modo ahorro` | Starts a cheaper session (Sonnet, low effort, short answers) |

## 🧭 How it works

### Install and update

```mermaid
flowchart LR
    A["curl … get.sh | bash"] --> B["~/.ai-lordkit<br/>(kit downloaded,<br/>previous copy in .prev)"]
    B --> C{"~/.claude<br/>exists?"}
    C -- no --> D["install.sh all<br/>deps · Claude Code · config<br/>pnpm hardening · graphify<br/>MCP · plugins · doctor"]
    C -- yes --> E["install.sh update<br/>backup first, then config<br/>MCP · plugins · doctor"]
    D --> F
    E --> F
    subgraph F["~/.claude"]
        direction TB
        P["Public layer<br/>CLAUDE.md · settings.json<br/>agents · skills · hooks · modes"]
        Q["Private layer on top<br/>(~/ai-lordkit-private)"]
        P --> Q
    end
```

### What happens in a session

```mermaid
flowchart TD
    U["You: a request"] --> M["CLAUDE.md + mode<br/>(full · balanced · saver)"]
    M --> T{"Task risk"}
    T -- "🟢 low" --> X["Do it directly"]
    T -- "🟡 medium / 🔴 high" --> W["WORKFLOW.md<br/>triage → skills → plan → execute → quality gate"]
    W --> S["Skills for the area touched<br/>(fullstack, prisma7-docs, nestjs-security-hardening…)"]
    S --> AG["Agent team"]
    X --> H
    AG --> H["Every Bash command → guard.sh<br/>(+ supply-guard.sh enabled by default)"]
    H -- blocked --> B["Stopped, with the reason"]
    H -- allowed --> R["Runs"]
    R --> FMT["Every edit → format.sh<br/>(project's own Prettier)"]
    R --> N["Needs you → notify.sh<br/>(desktop alert)"]
```

### The agent team on a feature

```mermaid
flowchart LR
    PL[planner] --> BA[backend-architect]
    PL --> FE[frontend-specialist]
    EX[explorer] -. parallel .-> BA
    EX -. parallel .-> FE
    BA --> QA[qa-engineer]
    FE --> QA
    QA --> CR{code-reviewer}
    CR -- "auth or sensitive data" --> SA{security-auditor}
    CR -- approved --> GW[git-workflow]
    SA -- approved --> GW
    GW --> PR["Pull request"]
```

`code-reviewer` and `security-auditor` can block. `git-workflow` is the only agent that commits. A trivial fix goes straight to `git-workflow`; a hotfix goes implementer → `qa-engineer` (smoke test) → `git-workflow` with the `urgent` label.

### A project, block by block

```mermaid
flowchart TD
    I["Idea"] --> Q{"Know what<br/>to use?"}
    Q -- no --> CA["crear-app<br/>picker: app type, architecture, tools, platforms"]
    Q -- yes --> NP
    CA --> NP["/new-project<br/>project AGENTS.md + skills"]
    NP --> EM["elegir-metodo<br/>spike · blocks · short spec · full definition"]
    EM --> MD["docs/METODO.md<br/>(your choice, with history)"]
    MD --> B0["Block 0<br/>the skeleton every block copies"]
    B0 --> C1["C1 Scenarios → Given/When/Then"]
    C1 --> C2["C2 Experience (screens)"]
    C2 --> C3["C3 Data (Zod, Prisma)"]
    C3 --> C4["C4 API (NestJS)"]
    C4 --> C5["C5 Connect + quality gate<br/>tests green + /blindar"]
    C5 --> NB{"More blocks?"}
    NB -- yes --> C1
    NB -- no --> D["Hardening: /blindar todo + /brechas"]
    D --> PI["Pilot"]
    C4 -. any time .-> MB["/mapa-bloque block"]
```

## 📁 Repository structure

```text
ai-lordkit/
├── get.sh                  # One-command installer: downloads the kit and runs install.sh
├── install.sh              # Install, update, rollback, uninstall, sync, scan… (see Command reference)
├── CLAUDE.md               # Global instructions, loaded in every session (kept short on purpose)
├── WORKFLOW.md             # Detailed flow for medium/high-risk tasks
├── CHECKLIST.md            # Prerequisites by hand: gh login, git identity, signed commits, branch protection
├── settings.json           # Permissions, hooks, status line, plugin marketplaces, enabled plugins
├── agents/                 # 13 subagents (models by alias: opus, sonnet, haiku)
├── skills/                 # Skills: method, security, stack standard, docs, memory
├── commands/               # Slash commands: /new-project
├── output-styles/          # Work modes: completo (full), intermedio (balanced), ahorro (saver)
├── hooks/
│   ├── guard.sh            # Blocks dangerous commands (PreToolUse on Bash)
│   ├── supply-guard.sh     # Enabled by default: checks a package before installing it
│   ├── format.sh           # Formats edited files with the project's own Prettier
│   ├── notify.sh           # Desktop alert when Claude needs you (Linux, macOS, WSL, Git Bash)
│   ├── statusline.sh       # model · mode/effort · folder · branch · cost
│   └── test-guard.sh       # Tests for guard.sh
├── bin/
│   ├── shell-init.sh       # The `claude` wrapper: --modo and --kimi
│   └── claude-kimi         # Same config on Kimi models
├── mcp/servers.json        # Public MCP servers, tokens as ${VARIABLES}
├── compat/                 # For Codex, Antigravity, Copilot CLI and OpenCode: roles text, guard adapter, OpenCode plugin
├── .claude-plugin/         # Marketplace that points to third-party skills upstream (pinned SHAs)
├── private-template/       # Template for your private layer
├── scripts/
│   ├── scan-leaks.sh       # Leak scanner used by verify, scan and CI
│   └── scan-allowlist.txt  # Known-safe matches for the scanner
├── tests/                  # mapa-bloque, brechas, mem-search, modes, installer (all run in CI)
└── .github/                # CI, issue and PR templates, FUNDING.yml
```

After installing, the same pieces live in `~/.claude/` (agents, skills, hooks, output styles, commands, `CLAUDE.md`, `settings.json`) and the wrapper in `~/.claude/shell-init.sh`, loaded from your `.zshrc` or `.bashrc`.

## 💻 Command reference

> **Spanish names in English.** The kit is Spanish-first, so commands, skills and modes keep their Spanish names (they are the real names you type). What they mean:
>
> | Name | Meaning | | Name | Meaning |
> | ---- | ------- | - | ---- | ------- |
> | `--modo` | mode | | `crear-app` | create app |
> | `completo` | full | | `elegir-metodo` | choose method |
> | `intermedio` | balanced (default) | | `desarrollo-por-etapas` | development by stages |
> | `ahorro` | saver | | `mapa-bloque` | block map |
> | `/blindar` | harden (security audit) | | `microservicios` | microservices |
> | `/brechas` | breaches (dependency advisories) | | `docs/METODO.md` | the chosen method |
> | `todo` (in `/blindar todo`) | everything | | `docs/mapas/`, `docs/seguridad/` | maps, security reports |
> | `noticias` (in `/brechas noticias`) | news | | `.brechas-ignorar` | accepted risks to ignore |

### In the terminal: `get.sh`

```bash
# Install or update (latest release)
curl -fsSL https://raw.githubusercontent.com/FrankLord27/ai-lordkit/main/get.sh | bash

# Run another installer command (doctor, verify, mcp…)
curl -fsSL https://raw.githubusercontent.com/FrankLord27/ai-lordkit/main/get.sh | bash -s -- doctor

# A fixed version: a tag, or better, a commit SHA (it can't change under you)
curl -fsSL https://raw.githubusercontent.com/FrankLord27/ai-lordkit/<sha>/get.sh | AI_LORDKIT_REF=<sha> bash
```

| Variable          | Default                  | What it does                                              |
| ----------------- | ------------------------ | --------------------------------------------------------- |
| `AI_LORDKIT_REF`  | latest release (or `main` if there is none) | Branch, tag or commit SHA to install. Use `main` for the newest unreleased changes |
| `AI_LORDKIT_DIR`  | `~/.ai-lordkit`          | Where the kit lives. If it is a git clone, it isn't touched |
| `CLAUDE_YES`      | unset                    | `1` confirms the cleanup step on machines without a terminal |
| `CLAUDE_PRIVATE_DIR` | `~/ai-lordkit-private` | Where your private layer lives                           |
| `AI_LORDKIT_TRANSITIONS` | `1`                 | `0` skips downloading the free `transitions.dev` library into `~/.local/share/transitions-dev` |

### In the terminal: `install.sh`

Run from the kit folder (`~/.ai-lordkit`, or your clone).

| Command                     | What it does                                                          |
| --------------------------- | --------------------------------------------------------------------- |
| `./install.sh` (or `all`)   | Full setup for a formatted machine: verify, deps, clean, install Claude Code, apply the config, harden, graphify, MCP, plugins, doctor |
| `./install.sh update`       | Applies the kit (and your private layer) to `~/.claude` without reinstalling Claude Code, with a backup first. Also runs `mcp`, `plugins` and `doctor` |
| `./install.sh agentes`      | Applies rules, skills, Context7 and the guard to Codex, Antigravity, Copilot CLI and OpenCode, only the ones installed, without touching `~/.claude` (`update` also does it). `agentes codex` limits it to one. See [Other agents](#-other-agents-codex-antigravity-copilot-cli-opencode) |
| `./install.sh rollback`     | Puts back the config you had before the last `update` (run it again to undo). `rollback <folder>` restores a specific backup |
| `./install.sh uninstall`    | Removes what the kit installed, with a backup. Your login, history and projects stay |
| `./install.sh deps`         | Installs the prerequisites: git, gh, jq, Node 24, pnpm, uv (apt on Linux, Homebrew on macOS) |
| `./install.sh install`      | Only downloads and installs Claude Code                               |
| `./install.sh clean`        | **Moves** `~/.claude` to `~/.claude-backups/<date>` and removes the Claude Code binaries. Nothing is deleted |
| `./install.sh restore`      | Like `update`, meant for right after `clean` + `install`: brings back your login, history and projects |
| `./install.sh harden`       | pnpm supply-chain hardening (7-day quarantine for new versions, install scripts blocked) and a Node 24 check |
| `./install.sh graphify`     | Installs graphify, the code knowledge graph used by `/graphify`       |
| `./install.sh transitions`  | Downloads and SHA-256-verifies `skills/transitions-dev` from `Jakubantalik/transitions.dev` into `~/.local/share/transitions-dev` (also runs on `update`, `restore` and `agentes`; skip with `AI_LORDKIT_TRANSITIONS=0`) |
| `./install.sh mcp`          | Registers the MCP servers from `mcp/servers.json` and your private layer |
| `./install.sh plugins`      | Adds the plugin marketplaces and installs the plugins `settings.json` enables |
| `./install.sh verify`       | Checks the kit: structure, hook tests, leak scanner, plugins declared and loaded |
| `./install.sh doctor`       | Checks git, gh, Node 24, pnpm, jq, uv, docker, commit signing        |
| `./install.sh private-init` | Creates your private layer in `~/ai-lordkit-private` from `private-template/` |
| `./install.sh backup`       | Saves your own agents, commands and skills from `~/.claude` into your private layer and shows how the kit's files differ. Never commits or pushes, and never changes the kit |
| `./install.sh sync`         | Alias of `backup`. **It doesn't commit or push:** do that yourself in your private repo |
| `./install.sh scan`         | Looks for tokens, real emails, personal paths and your private terms  |

### In the terminal: `claude` wrapper and helpers

| Command | What it does |
| ------- | ------------ |
| `claude` | Normal Claude Code with your Anthropic subscription |
| `claude --modo completo \| intermedio \| ahorro` | Starts in a [work mode](#-work-modes-full-balanced-saver): output style + effort (+ Sonnet in `ahorro`). Your own `--model` or `--effort` wins |
| `claude --kimi` (or `-k`) | Same agents and skills on Kimi models (needs `KIMI_API_KEY` or `~/.claude/kimi.key`). Combines with `--modo` |
| `claude-kimi --model k3-256k` | Calls the Kimi backend directly with a specific Kimi model |
| `~/.claude/skills/mem-search/scripts/mem-search.sh -p <repo> "<regex>"` | Searches your past sessions by hand |
| `./hooks/test-guard.sh` | Tests `guard.sh` after you change it |
| `./scripts/scan-leaks.sh` | Runs the leak scanner on the kit |

### Inside Claude Code

| Command | What it does |
| ------- | ------------ |
| `/new-project` | New project with the fullstack standard. Asks name, type (SaaS, marketplace, POS, site + admin, API…) and mobile app; fills in the project's `AGENTS.md` and loads the right skills. `/new-project my-app saas movil` (`movil` = with a mobile app) skips the questions |
| `/mapa-bloque <block> [what to study]` | Interactive map of a block of TypeScript code in `docs/mapas/` (HTML, JSON, Markdown with Mermaid) |
| `/blindar [block \| folder]` | Security audit of a block: validation, rate limits, error leaks, tokens and sessions, CORS, routes without auth. Fixes with tests, report in `docs/seguridad/` |
| `/blindar todo` | Full 12-phase security audit of the whole project |
| `/brechas` | Dependency advisories: lockfile, MCP servers and Claude Code version against OSV.dev, CISA KEV and EPSS. Report in `docs/seguridad/` |
| `/brechas noticias` | Adds recent incidents (MCP, prompt injection, npm supply chain) with source links |
| `/graphify .` | Builds a knowledge graph of the codebase (`graphify-out/`); later questions about the code use it first |
| `/output-style <mode>` | Switches the work mode inside a session (keeps the prompt cache) |
| `/effort <level>` | Changes how much Claude thinks |
| `/agents`, `/context`, `/memory` | Built-in: list agents, see what loads, edit auto memory |

Most skills don't need a command: Claude loads them by their description when the task matches (for example, `prisma7-docs` when you touch a Prisma schema). You can always name one: "usa la skill `erp-saas-core`".

## 🧩 Skills

**Method and project start**

| Skill | What it does |
| ----- | ------------ |
| `crear-app` | "I want to build an app" with nothing picked yet: clickable picker for app type, architecture, tools and platforms, each option with its main drawback. Saves the choice in `docs/METODO.md` and starts Block 0 |
| `elegir-metodo` | Recommends a way of working (spike, blocks, backend first by module, short spec, full definition) with pros and cons; you pick and can switch later. Logged in `docs/METODO.md` |
| `desarrollo-por-etapas` | The block cycle: definition → Block 0 → one block at a time (C1–C5) with a quality gate that needs evidence → hardening → pilot. Short versions for features and bugs |
| `mapa-bloque` | Only on `/mapa-bloque`: map of a block computed by the TypeScript compiler |
| `microservicios` | The microservices option: when NOT to use it, gateway, a database per service, shared Zod contracts, events with an outbox, compose with health checks |
| `backend-quality-gate` | The **backend first, by module** method, an alternative you can pick in `elegir-metodo`. It works per module, not one layer for the whole system: each module closes its API first (scenarios, tests, `/blindar`), then its screens follow C2 and C5. The tested API is reused by any app on top |

**Tests and CI**

| Skill | What it does |
| ----- | ------------ |
| `testing-actions` | Layered tests (unit, integration, E2E, API, auth, security…) and GitHub Actions in stages with icons (🧹 🔎 🧪 🏗️ 🎭 🏁), a final summary with real results and rules for self-hosted runners. Kicks in whenever tests, CI or workflows come up |

**Security**

| Skill | What it does |
| ----- | ------------ |
| `blindar` | Audit of your own code, mandatory when a block closes; `/blindar todo` for the full audit |
| `brechas` | Known vulnerabilities and malicious packages in your dependencies, MCP servers and Claude Code version |
| `nestjs-security-hardening` | Security baseline for a NestJS backend: auth, validation, CSRF, encryption, multi-tenant, logs |

**Stack standard and domain rules**

| Skill | What it does |
| ----- | ------------ |
| `fullstack` | The standard: Next.js 16 + Tailwind v4, NestJS 11, Prisma 7, PostgreSQL 16, Redis, shared Zod, Turborepo + pnpm, Expo when there's a mobile app. Reference files by topic (API, security, testing, CI/CD, performance, mobile…) |
| `erp-saas-core` | Rules for ERP, multi-tenant SaaS and POS: clean architecture, tenant isolation, double-entry accounting, money precision, idempotency, queues, offline-first, DGII electronic invoicing |
| `skills-bundle` | Shortcut that loads `erp-saas-core` and `memory-bank-context` together; `/new-project` uses it for POS projects |
| `http-query-docs` | The HTTP `QUERY` method (RFC 10008) for complex searches, instead of `POST /search` |
| `ui-ux-polish` | Entry point for UI design: says which design skill to use (`taste-skill`, `impeccable`, `emil-design-eng`, `web-design-guidelines`) and sets the Tailwind v4 rules that win over all of them. For quick touch-ups it turns flat interfaces into ones with hierarchy, depth and motion. Includes a guide (`references/transiciones.md`) to use downloaded [transitions.dev](https://transitions.dev) snippets under the kit's rules |

**Up-to-date library references** (versions the kit targets)

`nestjs-docs` (NestJS 11) · `nextjs-docs` (Next.js 16) · `react-docs` (React 19.2) · `prisma7-docs` (Prisma 7) · `redis-docs` · `tailwind-docs` (Tailwind v4) · `tanstack-query-docs` (TanStack Query v5) · `zustand-docs` (Zustand 5) · `typescript-docs` (strict mode) · `docker-docs` · `minio-docs`. For anything else, the Context7 MCP server serves the official docs.

**Memory and context**

| Skill | What it does |
| ----- | ------------ |
| `mem-search` | Searches your past sessions ("what did we decide about X?") with `rg`/`grep` + `jq`, free until used |
| `memory-bank-context` | Six living files per project (brief, product, patterns, tech, active context, progress) so a new session doesn't start blind |
| `graphify` | Knowledge graph of a codebase or docs, with query, path and explain tools |

**Other**

| Skill | What it does |
| ----- | ------------ |
| `prompt-master` | Writes or improves prompts for other AI tools, only when you ask for it |

## 🤖 Agent team

Models are set by alias, never by a pinned ID, so they follow whatever Claude Code serves. Routine work (CRUD on modeled entities, routine unit tests) runs on Sonnet even in an Opus agent.

| Agent | Model | Role |
| ----- | ----- | ---- |
| `planner` | sonnet | Breaks a request into small tasks and says which agent takes each |
| `explorer` | haiku | Fast read-only search, so the main context stays clean |
| `backend-architect` | opus | Prisma schemas, NestJS modules, API contracts, auth, caching. All `schema.prisma` changes go through it |
| `frontend-specialist` | sonnet | Next.js 16 App Router, Tailwind v4, TanStack Query, React Hook Form + Zod |
| `qa-engineer` | opus | Unit (Jest), integration (Supertest) and E2E (Playwright) tests; red tests first for money and tenant logic |
| `code-reviewer` | sonnet | Reviews everything before a PR. **Can block** |
| `security-auditor` | opus | Security only: OWASP Top 10, auth, RBAC, tenant leaks, secrets. **Can block** |
| `db-migration-specialist` | opus | Destructive or complex Prisma migrations, with a rollback plan |
| `debugger` | sonnet | Root cause with evidence, minimal fix |
| `perf-optimizer` | sonnet | N+1 queries, indexes, Redis caching, bundle size, Core Web Vitals |
| `devops-engineer` | sonnet | Dockerfiles, compose, GitHub Actions, VPS deploys |
| `readme-writer` | sonnet | README, CONTRIBUTING and `docs/` for your projects |
| `git-workflow` | haiku | Branches, Conventional Commits in Spanish, PRs. **The only agent that commits** |

## 🪝 Hooks

| Hook | When it runs | What it does |
| ---- | ------------ | ------------ |
| `guard.sh` | Before every Bash command | Blocks deleting `/` or `$HOME`, touching env files or keys, full `printenv`, `curl \| sh`, privileged containers, force pushes and pushes to `main`. Allows `--force-with-lease` to your own branch with an explicit destination. Fails closed without `jq`. Also installed in [other agents](#-other-agents-codex-antigravity-copilot-cli-opencode) |
| `supply-guard.sh` | Before `pnpm add`, `npm install`, `yarn add`, `npx`, `pnpm dlx`, `bunx` (**on by default**) | Blocks a version flagged as malicious, asks before one published less than 7 days ago. Also installed in [other agents](#-other-agents-codex-antigravity-copilot-cli-opencode) |
| `format.sh` | After every edit | Formats the file with the project's own Prettier. Never downloads Prettier |
| `notify.sh` | When Claude needs you | Desktop alert on Linux, macOS, WSL and Git Bash |
| `statusline.sh` | Always | `Sonnet · ahorro/low · my-repo · main · $0.12` |

## 🔋 Work modes: full, balanced, saver

A mode pairs an [output style](https://code.claude.com/docs/en/output-styles) (how Claude talks and how thorough it is) with an effort level (how much it thinks). Both are native Claude Code features, so nothing is patched.

| Mode | Effort | Model | What changes |
| ---- | ------ | ----- | ------------ |
| `completo` (full) | `xhigh` | yours | Checks every unfamiliar API with Context7 or the official docs, covers edge cases, permissions and tenants, runs the full suite, uses the agent team, and reports what it could not verify. |
| `intermedio` (balanced) | `medium` | yours | Default. The rules in `CLAUDE.md` as they are. |
| `ahorro` (saver) | `low` | Sonnet | Barely talks, no subagents or web research unless needed, comments only for non-obvious business rules, reads only the lines it needs. Never cuts errors, failing tests or security warnings. |

```bash
claude --modo ahorro              # at startup: output style + effort (+ Sonnet in ahorro)
claude --modo ahorro --model opus # your own --model or --effort wins
claude -k --modo completo         # works with the Kimi backend too (model left alone)
```

Inside a session: `/output-style ahorro` and `/effort low`. Changing the output style keeps the prompt cache.

**What actually saves tokens, in order:** the model (Sonnet costs less than Opus), the effort (thinking is billed as output tokens), how many subagents start (each one starts cold), and how much context gets read. Shorter replies and fewer comments help least: chat text is a small part of a session's tokens. We have not measured percentages, so the status line shows the cost and you can compare modes on your own work. Output styles don't reach subagents, which run their own prompt.

## 🧱 Building by blocks

AI agents lose the thread when you build a whole layer at a time (all screens, then the whole database, then the whole API). This kit builds **by blocks** instead: a block is one flow a user can finish ("log in", "register a student", "charge an invoice"). Each block goes through UI, data and API, gets an end-to-end test, and is usable before the next one starts.

**Scenarios first.** Before writing code for a block, the AI writes concrete scenarios: "the school accountant needs a table of all of October's income to reconcile with the bank", with the steps she follows. The block's tasks and its Given/When/Then criteria come out of each scenario, and each criterion becomes a test. The mode sets how many: 2 to 4 in `completo` (with an error case and a permissions case), 1 to 3 in `intermedio`, 1 in `ahorro`.

**You choose how to work.** The AI gives its recommendation and the reasons, but it never imposes a method: you can take another option, propose your own, or change method in the middle of the project (just say "let's switch to …"). It won't write code until you've picked, and every switch is logged with its date and reason in the change history of `docs/METODO.md`.

**Security at every close.** `/blindar` is part of gate C5: a block isn't done until its audit passes. At the end, `/blindar todo` and `/brechas` cover the whole project.

What `/mapa-bloque` shows, all computed by the compiler, not guessed by the AI:

- Which files are in the block, their role (module, controller, service, DTO, component, hook…) and who outside the block uses them.
- Every top-level declaration in each file and whether it is used.
- Variables, imports and parameters that are never read, exports nothing imports, files nobody imports, code only the tests use, and circular imports.

The map works offline. It bundles its own TypeScript 6 (TypeScript 7 no longer ships the JavaScript API it needs); `./install.sh update` installs it.

## 🔒 Security model

Claude Code runs in `auto` mode, so there are layers:

1. **`permissions.allow`:** only specific dev subcommands (`git status`, `git commit`, `pnpm test`, `gh pr create`, `docker compose up`, `prisma migrate dev`…), not whole programs: `git *`, `gh *` or `pnpm *` would let `gh repo delete` or `pnpm config set` through. Nothing generic that reads arbitrary files (`cat`, `grep`), runs arbitrary code (`node *`, `python *`), copies files (`cp *`, `mv *`) or runs downloaded packages (`npx *`, `docker *`). With `autoMode.classifyAllShell` every shell command goes through the auto mode classifier, even when an `allow` rule matches it.
2. **`permissions.ask`:** always asks before `curl`, `docker run`, `docker exec`, `docker compose down`, `pnpm dlx`, `pnpm publish`, `rm -rf`, `git reset --hard`, `git restore`, `git branch -D`, `gh pr merge`, `gh api`, `prisma migrate reset`. **`permissions.deny`** also stops edits to the hooks, `settings.json`, `.zshrc`/`.bashrc`, `~/.ssh` and any env file, and changes to the pnpm config.
3. **`hooks/guard.sh`:** the last net, which blocks even if something was approved. It splits the command the way the shell would (quotes, `;`, `&&`, pipes, `$(...)`, `bash -c '...'`, `eval`, here-docs) and applies the rules to each program with its arguments already unquoted: deleting `/`, `$HOME`, a top-level folder of your home or a system folder; reading an env file with any program (writing one, `ls`, `test -f`, `chmod`, docker compose `--env-file` and naming it in a `grep` pattern stay allowed); reading or sending keys and credentials; dumping the environment (`printenv`, `env`, `export -p`, `docker compose config`); `curl`/`wget` into an interpreter in any of its forms; privileged `docker run` or mounting the host; `docker compose down -v`; force push (except `--force-with-lease` to your own branch with an explicit destination), `--mirror` and push to `main` (with quotes, combined flags or git global options); `git -c alias.x='!…'`; `gh repo delete`, `gh auth token`, `gh api -X DELETE`, `gh pr merge --admin`; `prisma migrate reset`, `--force-reset`, `redis-cli FLUSHALL`; and turning off pnpm's quarantine. A commit message that mentions those words is no longer blocked. If `jq` is missing, it blocks.
4. **`hooks/supply-guard.sh` (on by default):** before Claude, Codex, Antigravity or Copilot CLI runs `pnpm add`, `npm install`, `yarn add`, `npx`, `pnpm dlx` or `bunx`, it checks each public package (skipping workspace packages and private registries): a version that OSV.dev flags as malicious is blocked, and one published less than 7 days ago asks you first (on Codex it blocks with `deny` because Codex `PreToolUse` does not support `ask`). When a public package cannot be checked for any reason (no network, registry down, connection cut mid-way, invalid response or out of time) it asks for confirmation naming the unchecked packages; Codex blocks it, and you go on by retrying once online or running it yourself after verifying it. Installing from the lockfile with no new packages (`pnpm install --frozen-lockfile`, `npm ci`) looks nothing up and works offline. Since all four CLIs let the command through when a hook exceeds its own timeout, the script gives itself a 25 s budget (`AI_LORDKIT_SUPPLY_BUDGET`, max 50; the hook is registered with 60 s and Claude Code uses its default). Not covered: commands inside `$(…)`, `eval`, variables, aliases or scripts. Turn it off with `AI_LORDKIT_SUPPLY_GUARD=0` (in `"env"` of `settings.json` or in your environment).
5. **pnpm hardening** (`./install.sh harden`): new package versions wait 7 days and install scripts are blocked unless you allow them.

For the packages you already have, run `/brechas`: it checks the whole lockfile (direct and transitive), your MCP servers and your Claude Code version against OSV.dev, CISA KEV and EPSS, ranks findings as critical (malicious or exploited in the wild), high, medium and low, and writes `docs/seguridad/brechas-<date>.md` with the fixed version of each one. Only public package names and versions leave your machine; your own workspace packages are skipped. Accepted risks go in `.brechas-ignorar` with a reason, and still show up in the report.

If you change `guard.sh`, run `./hooks/test-guard.sh`. `./install.sh verify` runs it too.

`guard.sh` does not expand variables or aliases, so a determined trick (building the file name from pieces, a git alias) can still get past it. It is a net, not a sandbox. That is why interpreters are not in `allow`: the real protection is that Claude has to ask before running arbitrary code.

Left out on purpose:

- **Official docs:** served by the Context7 MCP, always current.
- **Expo/EAS skills:** they come from the official Expo plugin. Install it from `/plugin` inside Claude Code.
- **Credentials:** `~/.claude/.credentials.json`, `~/.claude/kimi.key` and any env file are kept out by `.gitignore` and by the scanner.

Found a vulnerability in the kit itself? See [SECURITY.md](SECURITY.md).

## 🔀 Public layer and private layer

This repo is **generic**: no clients, project names, emails or tokens. Your own stuff goes in a **private layer** applied on top:

```mermaid
flowchart LR
    subgraph PUB["~/ai-lordkit (public repo)"]
        P1["CLAUDE.md · settings.json<br/>agents · skills · hooks"]
    end
    subgraph PRIV["~/ai-lordkit-private (your private repo)"]
        Q1["your CLAUDE.md rules · settings.json<br/>your skills · mcp.json · private-terms.txt"]
    end
    P1 -- "update: copied" --> L["~/.claude"]
    Q1 -- "update: appended / merged on top" --> L
    L -- "backup: differences shown,<br/>nothing written" --> P1
    L -- "backup: your own items<br/>copied, no commit" --> Q1
```

1. `./install.sh private-init` creates it from `private-template/` and runs `git init`.
2. Push it to a **private** repo of yours. On another machine, clone it into `~/ai-lordkit-private` before installing (or point `CLAUDE_PRIVATE_DIR` at it).
3. `./install.sh update` applies the public layer, then the private one: your `CLAUDE.md` is appended, `settings.json` is merged (permission arrays are added together), and your skills, agents and commands are copied.

`./install.sh backup` (`sync` is an alias) goes the other way without mixing them:

- Your own agents, commands and skills are copied to the private layer. For the kit's files it only prints the differences: to publish a change, apply it on a new branch and open a PR.
- `settings.json` is never copied back, because the live one may hold tokens in `env`.
- **It doesn't commit or push anything.** For a remote copy, commit and push your private repo yourself.
- Before publishing, run `./install.sh scan`: it looks for tokens, real emails, `/home/<user>` paths and the words in your `private-terms.txt`.

## 🧠 Memory across sessions

No extra memory server, no worker and no API cost. Three pieces:

- **Claude Code auto memory** (built in, on by default): Claude keeps notes per repo in `MEMORY.md` and loads only the first 200 lines each session. Open `/memory` to see or edit them.
- **`mem-search` skill**: searches your past sessions (`~/.claude/projects/*/*.jsonl`) with `rg`/`grep` + `jq`. It only reads what you wrote and Claude's replies, skipping tool output and thinking, and costs nothing until Claude runs it. Try it yourself: `~/.claude/skills/mem-search/scripts/mem-search.sh -p my-repo "tenantId|multi.?tenant"`.
- **Session history kept for a year:** `cleanupPeriodDays` is 365 in `settings.json` (Claude Code's default is 30), so there is something to search. Lower it in your private layer if disk space matters.

For project state, the `memory-bank-context` skill and `graphify` cover the rest.

**Coming from claude-mem?** The kit no longer installs it: its hosted observer is now a paid subscription, and without it compression runs on your own Claude plan. Remove it with `claude plugin uninstall claude-mem@thedotmack`. Its data stays in `~/.claude-mem/` until you delete it. `./install.sh doctor` warns if it is still installed.

## 🔌 MCP servers and connectors

`mcp/servers.json` lists the MCP servers installed for everyone. Tokens never live in the file: they are written as `${VARIABLE}` and read from your environment when you run `./install.sh mcp`. If a variable is missing, that server is skipped.

| Server     | Needs                                                                          |
| ---------- | ------------------------------------------------------------------------------ |
| `context7` | Nothing. Up-to-date official library docs                                      |
| `github`   | `GITHUB_MCP_TOKEN`: your own fine-grained GitHub token, with the scopes you choose |

Private MCP servers (your hosting provider, for example) go in your private layer's `mcp.json`, same format. The token value only ends up in that machine's `~/.claude.json`, which `sync` never touches.

**claude.ai connectors** (Gmail, Drive, Notion, Slack…) can't be exported: they belong to each account. Connect your own in claude.ai under Settings → Connectors.

## 🧰 Plugins

The kit doesn't copy other people's skills. `settings.json` declares the marketplaces under `extraKnownMarketplaces` and turns plugins on under `enabledPlugins`, so every machine downloads them from their source and they keep updating (`autoUpdate: true`).

**On by default** (useful for any TypeScript/Prisma project, cheap on context):

| Plugin | Marketplace | What it adds |
| ------ | ----------- | ------------ |
| `prisma` | `claude-plugins-official` | Prisma MCP servers (local and Prisma Postgres) |
| `typescript-lsp` | `claude-plugins-official` | TypeScript language server: go to definition, diagnostics. Needs `typescript-language-server` in your `PATH` |
| `security-guidance` | `claude-plugins-official` | Hooks that warn about insecure patterns while Claude edits |
| `claude-md-management` | `claude-plugins-official` | Audit and improve `CLAUDE.md` files |
| `playwright` | `claude-plugins-official` | Playwright MCP: drive a real browser |
| `skill-creator` | `claude-plugins-official` | Anthropic's skill for writing and testing skills ([anthropics/skills](https://github.com/anthropics/skills)) |
| `react-best-practices` | `ai-lordkit` | [vercel-labs/agent-skills](https://github.com/vercel-labs/agent-skills): React and Next.js performance rules |
| `composition-patterns` | `ai-lordkit` | vercel-labs/agent-skills: React composition patterns |
| `web-design-guidelines` | `ai-lordkit` | vercel-labs/agent-skills: review UI against the Web Interface Guidelines |
| `emil-design-eng` | `ai-lordkit` | [emilkowalski/skills](https://github.com/emilkowalski/skills): Emil Kowalski's taste for UI polish, components and animation |
| `review-animations` | `ai-lordkit` | emilkowalski/skills: review animation code against that bar (invoked by hand) |
| `improve-animations` | `ai-lordkit` | emilkowalski/skills: read-only audit of a repo's motion, with prioritized plans |
| `animation-performance` | `ai-lordkit` | emilkowalski/skills: keep animations inside the frame budget and find why they stutter |
| `impeccable` | `ai-lordkit` | [pbakaus/impeccable](https://github.com/pbakaus/impeccable): 24 `/impeccable` commands (polish, audit, critique…), 4 agents and hooks that check every UI edit with a native binary it downloads and verifies by checksum |
| `frontend-design` | `ai-lordkit` | [anthropics/skills](https://github.com/anthropics/skills): Anthropic's guidance for a visual direction that doesn't look templated |

**Off by default** (declared as `false`, turn on the ones you use in your private layer):

| Plugin | Why it's off |
| ------ | ------------ |
| `sentry`, `vercel`, `hostinger`, `figma` | Only useful if you use that service, and each one loads its MCP tools in every session. `figma` is Figma's official MCP (reads designs, tokens and Code Connect) and signs in to your account with OAuth |
| `pr-review-toolkit`, `commit-commands` | They overlap with the kit's `code-reviewer` and `git-workflow` agents |
| `hookify` | Runs a Python script on every tool call |
| `taste-skill` | [Leonxlnx/taste-skill](https://github.com/Leonxlnx/taste-skill), art direction with a library of directions. It overlaps with `frontend-design`: the kit uses one tool per design step |
| `superpowers` | It brings its own process (brainstorm before everything, "always use a skill") that fights the kit's `WORKFLOW.md`, and it is injected into every session |

To turn one on, add it to your private layer's `settings.json`:

```json
{ "enabledPlugins": { "sentry@claude-plugins-official": true } }
```

If you installed the kit before this change, those plugins are still installed on your machine; `update` now marks them as off. Check what each session loads with `/context`.

Where each one comes from:

- **`claude-plugins-official`** ([anthropics/claude-plugins-official](https://github.com/anthropics/claude-plugins-official)) is Anthropic's marketplace. It already lists `superpowers`, `context7` and `skill-creator`, so the kit uses those entries instead of adding `obra/superpowers`, `upstash/context7` or `anthropics/skills` as separate marketplaces.
- **`ai-lordkit`** is [`.claude-plugin/marketplace.json`](.claude-plugin/marketplace.json) in this repo. `vercel-labs/agent-skills` and `emilkowalski/skills` aren't Claude Code marketplaces, and `impeccable` and `taste-skill` are but don't pin a version, so this catalog points to each skill's folder upstream (a `git-subdir` source). Only that file is cloned (`sparsePaths`). Each entry is pinned to an upstream commit (`sha`), so a change upstream doesn't reach your machine until the kit bumps it on purpose.
- **Context7** is not enabled as a plugin because `mcp/servers.json` already installs the same server. Two copies would only duplicate tools.

`./install.sh plugins` (also part of `all` and `update`) adds the marketplaces and installs whatever is missing. Claude Code would register the marketplaces by itself at the next interactive session, but not from scripts, so the installer does it. `./install.sh verify` fails if a plugin's marketplace isn't declared or if a plugin repeats another plugin, a bundled skill or an MCP server, and on a machine with Claude Code it warns about plugins that aren't installed, are turned off or failed to load.

More plugins are not better: every enabled plugin adds tools and skill descriptions to each session, and Claude picks worse with too many. To add your own or turn one off, use your private layer's `settings.json`, which is merged on top: `"vercel@claude-plugins-official": false` under `enabledPlugins` turns it off on your machines. A plugin you turned off with `claude plugin disable` stays off after `update`, on that machine only.

In cloud sessions (claude.ai/code) plugins from settings files don't load; this list applies to your machines (see [Cloud sessions](#cloud-sessions-claudeaicode)).

## 🔁 Other agents: Codex, Antigravity, Copilot CLI, OpenCode

If you also use other coding agents, the kit gives them the same rules, skills, Context7 and env-file guard as Claude Code, as far as each tool allows. `./install.sh update` (and `restore`, so also a full install) applies it to every agent it finds on the machine; `./install.sh agentes` does only this, without touching `~/.claude`; `./install.sh agentes codex` limits it to one.

| | Codex CLI | Antigravity CLI (`agy`) | GitHub Copilot CLI | OpenCode |
| - | - | - | - | - |
| Detected by | `codex` in PATH or `~/.codex` | `agy` in PATH or `~/.gemini/antigravity-cli` | `~/.copilot` (VS Code's `copilot` shim alone doesn't count) | `opencode` in PATH or `~/.config/opencode` |
| Rules | `~/.codex/AGENTS.md` | `~/.gemini/GEMINI.md` | `~/.copilot/copilot-instructions.md` | `~/.config/opencode/AGENTS.md` |
| Kit skills | `~/.agents/skills` | `~/.agents/skills`, linked from `~/.gemini/config/skills` | `~/.agents/skills` | `~/.agents/skills` |
| Context7 | `[mcp_servers.context7]` in `config.toml` | `~/.gemini/config/mcp_config.json` | `~/.copilot/mcp-config.json` | Not written: add it with `opencode mcp add` (its config format changed between versions) |
| Env-file and key guard | `guard.sh` as a `PreToolUse` hook in `~/.codex/hooks.json` (Codex sends the same payload as Claude) | `PreToolUse` in `~/.gemini/config/hooks.json` (`run_command`, `read_file`, searches) | `preToolUse` in its own `~/.copilot/hooks/ai-lordkit.json` (shell, `view`, searches) | Plugin `~/.config/opencode/plugins/ai-lordkit-guard.js` (`bash`, `read`, searches) |
| Malicious package guard (`supply-guard`) | `supply-guard.sh --codex` in `~/.codex/hooks.json` (`PreToolUse`, `Bash`): blocks `MAL-*` (`exit 2`), blocks a package it cannot check. **Codex limit:** `PreToolUse` does not support `ask` (fails open), so <7-day packages or uncertain registries are blocked with `deny` instead of prompting | Dedicated `ai-lordkit-supply-guard` group in `~/.gemini/config/hooks.json` (`PreToolUse`, `run_command`): blocks `MAL-*` (`decision: "deny"`), prompts on <7 days (`force_ask`), prompts when it cannot check (`force_ask`) | Second hook in `~/.copilot/hooks/ai-lordkit.json` (`preToolUse`, `matcher: "bash\|powershell"`): blocks `MAL-*` (`permissionDecision: "deny"`), prompts on <7 days (`ask`), prompts when it cannot check (`ask`) | Not installed (covers the four main CLIs: Claude, Codex, Antigravity and Copilot) |
| Windows (Git Bash) | `commandWindows` runs Git's `bash.exe` (through the adapter: PowerShell loses `exit 2`) | `command` runs Git's `bash.exe` | `bash` and `powershell` (runs Git's `bash.exe`) | Node.js plugin (`spawnSync("bash", ...)`) |
| Needs from you | Approve the new hooks once: Codex asks "Hooks need review" (`/hooks`) the next time you open it, and doesn't run them until you do | Nothing | Nothing | Context7 by hand |

**What was tested for `supply-guard`** (with simulated malicious packages; no real one was ever installed):

| CLI | In a real CLI session | Only with the script or adapter (simulated payload) |
| --- | --- | --- |
| Claude Code 2.1.357 (Linux) | Block, clean and hung network, with a local mock model | Other cases |
| Codex CLI 0.180.0 (Linux) | Block, `cd … &&`, hung network and 22 packages, with a mock model and `--dangerously-bypass-hook-trust` | Persistent approval from `/hooks`: not tested |
| Copilot CLI 1.0.129 (Linux) | Block, `cd … &&`, non-install command, hung network and 22 packages, with a mock model | Offline confirmation |
| Antigravity 1.6.3 (Linux) | One simple block, before the time budget change | Everything else |
| Windows (all four) | None | CI runs the registered commands from `cmd`, PowerShell and Git Bash |
| macOS (all four) | None | Syntax and installation in CI |

How the rules are built: from the kit's `CLAUDE.md` (plus your private layer), without what only exists in Claude Code: the subagent team becomes "do that role yourself, in this order" ([`compat/roles.md`](compat/roles.md)), and work modes, `claude --kimi`, model aliases and Claude's automatic memory are dropped. `WORKFLOW.md` goes to `~/.local/share/ai-lordkit/`. Reading a file (or searching a path) through the agent's own tools goes through the same `guard.sh` rules as `cat` in the terminal ([`compat/guard-adapter.sh`](compat/guard-adapter.sh)), and package installs go through the same `hooks/supply-guard.sh` via [`compat/supply-guard-adapter.sh`](compat/supply-guard-adapter.sh).

What it never does:

- Touch credentials (`auth.json`, `oauth_creds.json`, `google_accounts.json`…) or other tools' entries. Orca's hooks, MCP servers, plugins and skills (`orca-cli`, `orca-computer-use`, `orchestration`) stay as they were: the kit adds its own entry (at the end in Codex, where hook approval depends on position) and edits only what is between its `<!-- ai-lordkit -->` markers in the rules files.
- Overwrite a skill in `~/.agents/skills` that it didn't put there (`~/.local/share/ai-lordkit/skills.txt` lists the kit's).
- Change anything on a second run: it's idempotent. Every file it touches is backed up first in `~/.claude-backups/<date>/<agent>/`.

`./install.sh uninstall` removes the rules blocks, guard entries and kit skills from these agents as well, and leaves Context7 (remove it by hand if you want). MCP servers that need a token (`github`) are not copied to other agents: set them up in each one.

## 📦 Installation details

`get.sh` downloads the kit to `~/.ai-lordkit` and runs its installer:

- **No `~/.claude` yet** → full setup: dependencies (apt on Linux, Homebrew on macOS), Claude Code, the config, pnpm hardening and the MCP servers.
- **`~/.claude` already exists** → `update`: only applies the config, backing up your current files first.

When it finishes, open a new terminal, run `claude` and log in. If it creates a new `~/.zshrc` (a fresh Mac doesn't have one), that is to put `~/.local/bin` in your `PATH` and enable `claude --kimi`. Running the same command again updates the kit (the previous copy is kept in `~/.ai-lordkit.prev`).

Before the first install, [CHECKLIST.md](CHECKLIST.md) lists what is worth setting up by hand: `gh auth login`, your git identity, signed commits and branch protection on your repos. `./install.sh doctor` tells you which ones are missing.

### Updating keeps your own settings

`update` doesn't overwrite `~/.claude/settings.json`. The keys the kit declares are written over yours (so a permission the kit removed doesn't linger), and everything the kit doesn't declare stays: your `statusLine`, your own `env` variables, a plugin you installed by hand. `CLAUDE.md` is generated by the kit, so put your own rules in your private layer. If an update breaks something, `./install.sh rollback` brings back the previous config.

### Windows

Two ways, both supported:

**Native (Git Bash, recommended)** — what Claude Code itself uses as its shell on Windows.

1. Install [Git for Windows](https://git-scm.com/download/win) (it brings Git Bash).
2. Open **Git Bash** and run the install command above. `deps` uses `winget` (no admin for jq, gh, uv; Node asks for it once): `jq`, `gh`, Node 24 LTS, `uv`. pnpm comes through `corepack` into `~/.local/bin`.
3. If it installed programs, close and reopen Git Bash and run `./install.sh deps` again so the new PATH is picked up.

Windows details the kit handles for you: scripts always keep LF line endings (`.gitattributes`, even with `core.autocrlf=true`), `C:\...` paths from Claude Code are converted for the hooks, `jq.exe`'s CRLF output is stripped, and `guard.sh` also blocks `rm -rf` on a drive root (`C:\`, `/c/`) and on your user folder. Notifications show as a Windows balloon. `chmod 600` on `kimi.key` has no effect on NTFS: keep that file in your user profile only.

**WSL** — if you prefer a Linux environment:

1. In PowerShell as administrator: `wsl --install` (installs Ubuntu), then restart.
2. Open **Ubuntu** from the Start menu and run the install command above inside it.
3. Keep your code inside WSL (`~/code`, not `/mnt/c/...`): file access across the boundary is slow.

### Cloud sessions (claude.ai/code)

Cloud sessions start from a fresh container, so nothing from your machine is there. What does load:

- **Your claude.ai account:** skills and plugins you upload to your account sync into every cloud session. That is the reliable way to have your own skills there.
- **The repo you open:** its `CLAUDE.md` and `.claude/` folder.

The kit's own `settings.json` plugins don't load in the cloud. You can try running the installer from the cloud environment's **setup script** (`curl -fsSL .../get.sh | CLAUDE_YES=1 bash -s -- update`), but it hasn't been tested yet whether the session picks up a `~/.claude` made that way. If you try it, please open an issue with the result.

Also keep your account lean: every plugin and connector enabled in your account is loaded into each cloud session, and that costs context.

### Review before you run it

Piping a script into `bash` means trusting it. To read it first:

```bash
curl -fsSL https://raw.githubusercontent.com/FrankLord27/ai-lordkit/main/get.sh -o get.sh
less get.sh        # ~85 lines: downloads a tarball and runs install.sh
bash get.sh
```

`get.sh` only downloads the kit and runs `install.sh`, so review that one too ([install.sh](install.sh)). The whole script is wrapped in a function, so a cut download never runs half of it.

### Install from a clone

If you want to contribute or use `backup` / `sync` (they need a git repo):

```bash
git clone https://github.com/FrankLord27/ai-lordkit ~/ai-lordkit && ~/ai-lordkit/install.sh
```

The full setup **moves** your current `~/.claude` to `~/.claude-backups/` first (nothing is deleted). Already have Claude Code and only want the config? Run `./install.sh update` (it backs up first).

## 👨‍💻 About the author

<table>
  <tr>
    <td width="120" align="center">
      <a href="https://github.com/FrankLord27"><img src="https://github.com/FrankLord27.png?size=200" width="100" alt="FrankLord27 on GitHub"></a>
    </td>
    <td>
      <strong>Frank Felix Rodriguez Canario</strong><br>
      <a href="https://github.com/FrankLord27"><img alt="GitHub" src="https://img.shields.io/badge/GitHub-FrankLord27-181717?logo=github"></a>
      <a href="https://www.linkedin.com/in/frank-f%C3%A9lix-rodr%C3%ADguez-22ab42114/"><img alt="LinkedIn" src="https://img.shields.io/badge/LinkedIn-Frank%20F%C3%A9lix%20Rodr%C3%ADguez-0A66C2?logo=linkedin&logoColor=white"></a><br>
      Fullstack developer and IT technician from the 🇩🇴 Dominican Republic. I build my own SaaS products and systems for schools with NestJS, Next.js, TypeScript, Prisma and PostgreSQL, and I use AI every day to build them.<br><br>
      ai-lordkit is the setup I wished I had when I started: one command, safe defaults, and a method that keeps the AI on track in big projects.
    </td>
  </tr>
</table>

## 💖 Support the project

ai-lordkit is free and MIT-licensed, and it will stay that way. I build it in my own time, and donations go straight into building more open tools for developing with AI: new skills, better security checks, and keeping everything up to date as Claude Code changes.

If it saves you time, any help is deeply appreciated:

<p align="center">
  <a href="https://github.com/sponsors/FrankLord27"><img alt="GitHub Sponsors" src="assets/sponsor-github.svg" height="56"></a>
  &nbsp;
  <a href="https://www.paypal.me/frankfelixr"><img alt="PayPal" src="assets/donate-paypal.svg" height="56"></a>
</p>

- **[GitHub Sponsors](https://github.com/sponsors/FrankLord27)**: monthly tiers from $3 (Coffee), $10 (Supporter) and $25 (Backer), a custom amount or a one-time donation. Also the Sponsor button at the top of this repo.
- **[PayPal](https://www.paypal.me/frankfelixr)**: one-time donations in any amount.
- **A ⭐ on the repo** and sharing it with other developers helps too, and costs nothing.

Thank you! 🙏

### Credits and third-party material

- **[Transitions.dev](https://transitions.dev)** by [Jakub Antalik](https://github.com/Jakubantalik/transitions.dev): ai-lordkit does **not** bundle or redistribute any `transitions.dev` code in this repository. During installation, `install.sh` downloads the free `skills/transitions-dev` folder directly from its official repository at a pinned commit with SHA-256 verification into `~/.local/share/transitions-dev` (preserving its `LICENSE.txt` intact; skip with `AI_LORDKIT_TRANSITIONS=0`, and `uninstall` removes only the kit-managed copy without touching a user-owned copy). Usage is governed by [transitions.dev/terms.html](https://transitions.dev/terms.html): free for personal and commercial projects, no redistribution of the collection, and a paid plan is required to include transitions inside templates, themes, starter kits or UI kits that you sell or give away.

## 🤝 Contributing and license

Issues and pull requests are welcome, in English or Spanish. Read [CONTRIBUTING.md](CONTRIBUTING.md) first: the kit must stay generic (no client or project names), and `./install.sh verify` must pass. Changes are listed in [CHANGELOG.md](CHANGELOG.md). Security issues go through [SECURITY.md](SECURITY.md), not public issues.

Licensed under [MIT](LICENSE).

Third-party notices: the minimal-code rules in `CLAUDE.md` §0 and [`skills/fullstack/references/codigo-minimo.md`](skills/fullstack/references/codigo-minimo.md) adapt ideas from [Ponytail](https://github.com/DietrichGebert/ponytail) by DietrichGebert (`skills/ponytail/SKILL.md` at commit `c01848810e995f356b91dfcf5d1d24fa8c5dda67`, MIT License — full license text included in [`codigo-minimo.md`](skills/fullstack/references/codigo-minimo.md)).

The guide [`skills/ui-ux-polish/references/estructura.md`](skills/ui-ux-polish/references/estructura.md) and the width sweep in `ui-check` adapt ideas from `better-layout` and `viewport-audit` in [jakubkrehel/skills](https://github.com/jakubkrehel/skills) (commit `2c72762dbc0c87b787ee4ec3e8c9de2579e57c5a`, MIT); the full license notice is in the guide.
