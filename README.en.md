<p align="center"><img src="app/design/icons/app.svg" width="96" alt=""></p>

<h1 align="center">DispatchDock</h1>

<p align="center">Let one agent dispatch work to another, and watch, stop and review it in one place.</p>

<p align="center"><a href="README.md">中文</a> · English</p>

<p align="center">▶ <a href="https://www.bilibili.com/video/BV1kBHX6CE3d">2.5-minute intro video (Bilibili, in Chinese)</a></p>

![The Tasks page: task list on the left, the selected task's plan and progress timeline on the right](docs/images/tasks-dark.png)

> The app's interface is in Chinese for now. The skills are written in Chinese too; the agents that read them work fine in any language.

## What it is

Choose one pairing for each project. Discuss the requirements in Claude Code or Antigravity, then let Codex handle implementation and verification.

- **Dispatching**: two skills you install into the dispatching agent. They teach it how to hand off work, follow progress, read the report and review the result.
- **Watching**: a desktop app that shows every dispatched task in one window: live progress, the report, which files changed. You can stop any task.

The two parts work independently. With only the skills installed, progress shows up in a read-only terminal window.

v0.1 supports:

| | |
|---|---|
| Dispatchers | Claude Code (including the Code tab in Claude Desktop), Antigravity (including `agy`), and existing Devin integrations |
| Workers | Codex CLI |
| OS | Windows 10 / 11, macOS (Apple Silicon) |

## The two skills

- **`codex-dispatch`**: hands a piece of work (a spec file or a plain task description) to Codex, runs it in the background, follows progress, reads the report and reviews the result. It assigns no role by itself.
- **`dual-role-workflow`**: a way of splitting the work. The model you are talking to acts as the *design lead*: direction, taste, decisions and review. Codex acts as the *engineering lead*: everything that can be clearly specified and objectively verified. It decides how to implement things and reviews technical plans. The point is to spend the expensive tokens on judgment and hand the volume to Codex.

## The app

| | |
|---|---|
| ![Report tab, with the TODO(design) and inference sections highlighted](docs/images/report-light.png) | ![Connections page, showing installed skill versions per dispatcher and Codex status](docs/images/connect-dark.png) |

- **Tasks**: running tasks stay on top with their latest step and elapsed time. The detail view shows the plan, a progress timeline (expand any command to see its output), the report, changed files and dispatch parameters. You get a system notification when a task ends.
  Search by task title, record name or project path. Space-separated terms must all match and can be combined with project and status filters. Press Esc in the search field to clear it.
- **Connections**: detects which dispatchers are installed, and installs or updates the skills in one click. It backs up first and can roll back. Skills you have modified yourself are never replaced unless you say so.
- **Settings**: default model, reasoning effort, service tier and sandbox for dispatched work. Leave them unset to follow Codex's own config.
- **Managed mode**: when on, DispatchDock starts the dispatched tasks itself. Closing the Claude Code, Antigravity or Devin session, or even closing DispatchDock, does not stop them.

![Settings page with managed mode on](docs/images/settings-dark.png)

## Install

You need:

- [Codex CLI](https://github.com/openai/codex), signed in. `codex --version` should print a version.
- [Node.js](https://nodejs.org/) 24 or later. The dispatch script runs on Node with zero dependencies; no `npm install` needed.

### Option 1: the app (recommended)

1. Download the installer from [Releases](https://github.com/wzqd/DispatchDock/releases): on Windows, run the `.exe`; on macOS, open the `.dmg` and drag DispatchDock into Applications.
2. The Windows installer is not code-signed, so Windows may show "Windows protected your PC": click "More info", then "Run anyway". The macOS package is signed and notarized by Apple and opens normally. If a Release says it is unsigned, macOS blocks the first launch: go to System Settings → Privacy & Security and click "Open Anyway" at the bottom.
3. On first launch a short setup detects your dispatchers and Codex, installs the skills and sets defaults. Every step can be skipped and changed later on the Connections and Settings pages.

### Option 2: skills only

1. Download `dispatchdock-skills-<version>.zip` from Releases and unzip it.
2. In the unzipped folder run:
   ```bash
   node installer/install.mjs
   ```
   It detects Claude Code, Antigravity and Devin, installs the skills into their skill folders and offers to set defaults. Existing skills are backed up first.
3. To undo the last install or update:
   ```bash
   node installer/install.mjs --rollback
   ```

## Usage

Open Claude Code or Antigravity in a Git repository and tell it what to hand off.

- "Hand `docs/specs/012-inventory-drag.md` to Codex"
- "Have codex add a remember-me option to the login page"
- "Ask Codex for a read-only review of the draft and a concrete counterexample before implementation."

**Claude Code + Codex** works from the terminal and the Code tab of Claude Desktop. Start a new session after installing or updating the skills.

**Antigravity + Codex** uses the global skills folder `~/.gemini/config/skills`. Install or update both skills in Connections, or run `node installer/install.mjs --host antigravity`.

If Neon reports `EPERM` when reading the settings in Roaming on Windows, keep the terminal sandbox enabled and use project mode in 0.1.14 or later.

1. Update both DispatchDock and the Antigravity skills. In Connections → Antigravity, choose **Connect project** (连接项目…), select a trusted Git root and confirm managed mode.
2. Keep DispatchDock running. Start a new `agy` session at that root, choose Neon and ask it to run `--check` with codex-dispatch, followed by `--config`. The connection card updates when the app receives the check.
3. Ask Neon to delegate a concrete task, run the tests and read the report. After a disconnect, reconnect the same repository and use `--wait <record-name>` to retrieve the result before considering another dispatch.

**Connect only trusted repositories.** Any program that can write to that folder can request Codex work in it. DispatchDock remembers one project at a time. Switch or disconnect it in Connections. Use Settings to change defaults. Project mode supports reading configuration and does not accept explicit `--thread` IDs.

DispatchDock reuses the latest thread with matching repository, role, model, reasoning effort, service tier and sandbox. The optional `persistent` effort may increase usage. Use `--review` for an independent read-only background review. DispatchDock includes the contents of explicitly selected Markdown and text files up to 48 KiB inside the repository in the review prompt.

The model dispatches it in the background with `codex-dispatch` and tells you the record name and where to watch progress. When Codex is done, the model reads the report, checks the commit, runs the checks and tells you the result in plain words.

If the app cannot find Codex (for example, when it is installed in an unusual location), select it on the Connections page.

For an ongoing "design lead + Codex executes" collaboration, ask it to set up `dual-role-workflow` in your project. It creates `AGENTS.md`, role documents and a spec folder.

### Defaults

Dispatch defaults live in `config.json`: `%APPDATA%\codex-dispatch\` on Windows, `~/.config/codex-dispatch/` elsewhere. Change them on the Settings page, or from the command line:

```bash
node <codex-dispatch skill folder>/codex-task.mjs --config
```

With no arguments it shows the current values. Pass `model=<name>`, `effort=high` and so on to change them; use `-` as the value to go back to following Codex.

## How it works

The skills and the app never talk over the network. They share a few local files:

- Each task's records live in the repo's `.codex-runs/`: the report, a short progress log, structured events, and raw output.
- The list of all tasks is in `%APPDATA%\codex-dispatch\runs.jsonl` on Windows, or `~/.config/codex-dispatch/runs.jsonl` on macOS (following `XDG_CONFIG_HOME` when set).

The format is specified in [`docs/protocol.md`](docs/protocol.md) (Chinese). Other tools can read the same files, and new workers can be added through an adapter; see [`skills/codex-dispatch/adapters/README.md`](skills/codex-dispatch/adapters/README.md).

## Privacy

Everything stays on your machine. DispatchDock itself makes no network requests and collects no data; only Codex goes online.

## Development

```bash
npm install
npm run fonts      # fetch the MiSans font from its official page (not checked in)
npm run demo       # start with demo data, never touches your real tasks
npm run verify     # tests and type checks
npm run verify:task-list # synthetic task-list checks, screenshots and performance samples
npm run verify:settings  # wizard and settings layout checks with synthetic long model names
npm run dist       # build the installer
```

Build macOS packages on a Mac with Command Line Tools. The default output is an Apple Silicon DMG and ZIP.

```bash
npm run dist -- --mac --arm64 --ad-hoc   # local ad-hoc signing, no notarization
node tools/verify-macos-signing.mjs     # verify signatures; skip notarization when unconfigured
npm run verify:packaged                # test the packaged app with isolated data
```

Add `--dir` for an unpacked app. `dist --mac` delegates to `tools/package-macos.mjs` and falls back to ad-hoc signing without a certificate. The release workflow reads six Secrets for Developer ID signing and notarization, then attaches verified DMG and ZIP files to the published Release. Manual workflow runs only save artifacts. Local build commands do not publish.

This project was itself built with `dual-role-workflow`. The split is described in [`AGENTS.md`](AGENTS.md) and [`docs/roles/`](docs/roles/), the UI rules in [`docs/design.md`](docs/design.md), and the mockups live in [`app/design/`](app/design/).

## License

[MIT](LICENSE). Notices for the MiSans font and the Remix Icon set are in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
