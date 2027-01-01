🇬🇧 English · 🇫🇷 [Français](README.fr.md)

# Git-Push — Git client, code editor and AI coding agent for Android

[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](LICENSE)
![Platform: Android](https://img.shields.io/badge/platform-Android-3DDC84)
![Built with Expo](https://img.shields.io/badge/Expo-React%20Native-000020)

**Git-Push is an open-source Android Git client and mobile IDE: clone, code, commit and push from your phone, no computer needed.**

- **Git for Android**: clone, pull, push, branches, merge conflicts, stash, rebase, cherry-pick, line-by-line staging, SSH and HTTPS.
- **GitHub, GitLab, Gitea and Forgejo**: issues, pull requests, GitHub Actions and GitLab CI runs.
- **Mobile code editor and terminal**: HTML/CSS/JavaScript preview, plus git, Node.js (npm) and Python (pip) on arm64 phones.
- **AI coding agent** (Gemini, OpenAI GPT or Claude, with your own API key): reads the project, edits files and shows every diff before applying it.

> The Git engine runs **on the phone** (isomorphic-git). No middleman server: the app talks directly to your Git host and your AI provider.

📚 [Documentation](#documentation) · ⚖️ [License](#license) · 📦 [Install](#install-the-app)

---

## Terminal

Each repository has a terminal that runs real commands, without root. The APK built by GitHub Actions adds **git, Node.js (npm) and Python (pip)** on arm64 phones. Details and limits (in French): [docs/TERMINAL.md](docs/TERMINAL.md).

## Editor and search

The code editor has file tabs, line numbers, a key bar (indent, undo/redo, brackets, comment, duplicate), auto-indent, word completion, a symbol list with "go to line", simple checks (invalid JSON, unmatched brackets) and a diff of your changes before saving. Repository search finds text or symbols, and can replace across files after a per-file preview.

**HTML/CSS/JS preview** (▶ button): the page renders inside the app, unsaved edits included, with an error console. Internet is off by default.

Not included: highlighting while typing (colors show in reading mode). Details and limits (in French): [docs/EDITEUR.md](docs/EDITEUR.md).

## What you can do

### Manage your repositories
- **Clone** a repository (full, or *light*: latest state only, much faster and smaller) from GitHub, GitLab, Gitea / Forgejo or any HTTPS or SSH URL.
- **Search GitHub** without leaving the app (GitHub tab), then clone the repository you are viewing.
- **Commit and push**: status, staging, commit, push, pull, merge with conflict resolution, branches, remotes, history and readable diffs.
- **Advanced Git**: stash, history rewriting, rebase, cherry-pick, line-by-line staging, SSH key — see [`docs/GIT_AVANCE.md`](docs/GIT_AVANCE.md) (French).
- **Edit** files inside the app.
- **Manage files** (Files tab, two panes): copy, move, rename and delete between phone storage and your repositories; extract ZIP, RAR, TAR and 7z archives; compress to ZIP.
- **Upload files or ZIPs** to GitHub, and delete repositories (cloud icon in the Files tab).
- **Issues, pull requests and runs** (GitHub Actions / GitLab CI) — browse and create.
- **Run a workflow** from the app (GitHub Actions → Run a workflow): pick the branch and the workflow options.

### Automatic sync
- When the app opens and/or closes, or **scheduled** (every 15 min to 24 h — Android picks the exact moment).
- **Automatic retry** when the network comes back after a failure.
- Android: **Quick Settings tile**, home-screen **widget**, and sync when you open or leave **other apps** (for example your notes app) through an accessibility service that is **off by default** and never reads the screen — see [`docs/ACCESSIBILITY_DECLARATION.md`](docs/ACCESSIBILITY_DECLARATION.md).

### The AI agent ("AI Agent" tab)
- Pick a repository and describe what you want: the agent explores the code, proposes changes and **shows every diff before applying it**.
- **Four permission levels**: Read, Propose, Edit, Run (each command approved one by one). Pushes, deletions and secrets always need your approval. Details (in French): `docs/AGENT_IA.md`.
- **Bug Hunter**: a local check of the repository, then an AI fix if you ask for it.
- **Creates a new repository** (local and/or on GitHub) and writes all the files of a project into it.
- **Creates ready-to-use GitHub Actions workflows** (Android Kotlin APK, Expo APK, Node CI) and checks their YAML before pushing.
- **Build auto-fix** (🔧 button): the app pushes your code, waits for GitHub Actions, sends the errors to the AI, applies the fix and tries again (3 attempts at most).
- **Undo** (↩) the changes of the last request.
- Designed for the **free Gemini quota**: few calls, automatic wait after a quota error, a light model for simple tasks, a daily call counter.
- Works with **Gemini, GPT (OpenAI) or Claude** — you bring your own API key.

### Maintenance (Profile tab → Maintenance)
Space used by each repository (and cleanup of leftovers from interrupted clones), one-tap checks (storage, secure vault, Git, network), a recent-errors log and a report you can share.

### Languages
English, Français, Español, Deutsch, Português, Italiano, Русский, 中文, 日本語.

---

## Install the app

### Option A — Download the APK (easiest)
1. Open the **Releases** tab of this repository on your phone.
2. Download `Git-Push-release-N.apk` from the latest release.
3. Open it and allow installation from this source if Android asks.

### Option B — Build the APK yourself on GitHub (no computer)
1. **Fork** this repository (or use your own).
2. **Actions** tab → **Build APK Android** → **Run workflow**.
3. Wait 10 to 25 minutes, then get the APK from **Releases** or from the run's **Artifacts**.

Details and optional secrets (signing): [`docs/BUILD_APK.en.md`](docs/BUILD_APK.en.md).

### Option C — Develop locally
Requirements: Node.js 22, JDK 17, Android SDK.

```bash
npm install
npx expo prebuild --platform android
npx expo run:android     # development build on a device or emulator
npm test                 # unit tests (Node 22.6+)
```

> **Expo Go is not enough**: the app uses a native module (`modules/gitcrush-native`), background tasks and the secure vault. Use a development build.

---

## Security and quality

- Vulnerability reporting policy: [`SECURITY.md`](SECURITY.md).
- Audit report and explicitly verified checks: [`docs/QUALITY_AUDIT.md`](docs/QUALITY_AUDIT.md).
- `.env*` files are ignored by Git except explicitly allowed templates (`.env.example`, `.env.sample`, etc.).

## First use

1. **GitHub sign-in**: paste a *Personal Access Token*, or use code sign-in (*Device Flow*).
   - Classic token: tick **`repo`** and **`workflow`** (required to push `.github/workflows` files). Add **`delete_repo`** only if you want to delete repositories from the app.
   - Code sign-in: create an *OAuth App* (GitHub → Settings → Developer settings → OAuth Apps) with **Enable Device Flow**, then paste its *Client ID* in the app (or in `constants/oauth.ts`). The Client ID is not secret.
2. **Clone a repository** (Repos tab → Clone) or **create one** (＋ button).
3. **Turn on AI** (Profile tab → AI settings): choose a provider and paste your key.
   - Free Gemini key: <https://aistudio.google.com/app/apikey>.
4. Open the **AI Agent** tab and ask for what you want.

---

## Privacy and security

- Your **GitHub tokens, AI API keys, passwords, account tokens and SSH key** are kept in the phone's **secure vault** (Android Keystore), never in plain text. Older installs are migrated automatically.
- No telemetry and no Git-Push server: the app sends nothing to its author.
- **What goes to the AI provider**: the files the assistant reads and the diffs, only when you use AI. On a free quota, the provider may use this data to improve its products. **Do not use AI on repositories that contain secrets.**
- The accessibility service (sync when other apps open) is optional, off by default, and never reads screen content.
- **Storage access** is asked only from the Files tab, when you tap to allow it. The file manager copies and extracts on the phone; it uploads nothing. Once granted, the access applies to the whole app, including commands and repository scripts run in the terminal.

---

## Project structure

```
app/            screens (Expo Router): tabs, repositories, forge, maintenance…
components/     UI components (including AgentChat, the AI agent)
context/        GitHub, repositories, languages
utils/git/      local Git engine (clone, commit, push, merge, storage…)
utils/ai/       AI agent, providers (Gemini/OpenAI/Claude), workflows, auto-fix
modules/        Android native module (tile, widget, accessibility)
ci/             CI build with targeted automatic retries (retryBuild.js…)
.github/        "Build APK Android" workflow
tests/          unit tests (npm test)
docs/           guides (APK build, accessibility, publishing)
```

## Contributing

Issues and pull requests are welcome. Before proposing a change, `npm test` must pass. To report a bug, attach the **report** from Profile tab → Maintenance (it contains no key or token).

## Documentation

| | Guide | Language |
|---|---|---|
| 📦 | [Build the APK on GitHub](docs/BUILD_APK.en.md) ([French](docs/BUILD_APK.md)) | EN / FR |
| 🔑 | [Signing key, from a phone](docs/SIGNATURE.md) | FR |
| 🌿 | [Advanced Git and SSH](docs/GIT_AVANCE.md) | FR |
| 📝 | [Code editor, search and preview](docs/EDITEUR.md) | FR |
| 💻 | [Terminal](docs/TERMINAL.md) | FR |
| 🤖 | [AI agent and Bug Hunter](docs/AGENT_IA.md) | FR |
| 🛡️ | [Security policy](SECURITY.md) and [latest security tests](docs/AUDIT_SECURITE_2026-12-31.md) | FR |
| ♿ | [Accessibility service declaration](docs/ACCESSIBILITY_DECLARATION.md) | FR / EN |
| 🚀 | [Publishing guide](docs/PUBLISHING.md) ([French](docs/PUBLIER.md)) | EN / FR |
| 🗒️ | [Changelog](CHANGELOG.md) | FR |

**Keywords:** Android Git client, GitHub client for Android, GitLab, Gitea, Forgejo, mobile IDE, code editor, terminal, AI coding agent, GitHub Actions, build APK on your phone, SSH, React Native, Expo.

## License

Copyright © 2026 l3ryx9.

Git-Push is free software, released under the [GNU General Public License v3.0 only](LICENSE) (GPL-3.0-only). You may use, study, modify and share it; if you distribute a modified version, you must publish its source code under the same license. It comes with **no warranty**.

Third-party components keep their own licenses: see [docs/LICENCES_TIERCES.md](docs/LICENCES_TIERCES.md). The tools bundled in the terminal (git: GPL-2.0, Node.js: MIT, Python: PSF) are separate programs built from [termux-packages](https://github.com/termux/termux-packages).
