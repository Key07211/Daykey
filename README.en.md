# Daykey

[中文](README.md)

[![Release](https://img.shields.io/github/v/release/Key07211/Daykey?label=release)](https://github.com/Key07211/Daykey/releases/latest) [![Downloads](https://img.shields.io/github/downloads/Key07211/Daykey/total)](https://github.com/Key07211/Daykey/releases) [![Build](https://img.shields.io/github/actions/workflow/status/Key07211/Daykey/windows.yml?branch=main&label=build)](https://github.com/Key07211/Daykey/actions/workflows/windows.yml) ![Windows](https://img.shields.io/badge/Windows-x64-0078D4)

Daykey is a local password vault for Windows. Claude, Codex and Gemini can **use** your passwords and API keys through it without **reading** them: Daykey types a password into the field itself, or puts a key into the environment of a command, so the secret never enters the conversation and never reaches the model provider.

One frosted-glass look: the title bar, the side bar and the side panel are translucent glass, while lists and text sit on an opaque surface so they stay readable. Light and dark follow Windows, or can be fixed in Settings.

![The main window, light and dark in turn](docs/media/looks-en.webp)

**Windows x64 · v0.4.0 · English / 中文 · Stays on your PC**

## Download

- **[Installer (Daykey-Setup.exe)](https://github.com/Key07211/Daykey/releases/latest/download/Daykey-Setup.exe)**
- **[Portable (Daykey-Portable.exe)](https://github.com/Key07211/Daykey/releases/latest/download/Daykey-Portable.exe)**: runs without installing

The [Releases](https://github.com/Key07211/Daykey/releases/latest) page also has the same files with the version in their names and a SHA-256 checksum file. The programs are not signed yet, so the first time Windows may say "Windows protected your PC": click "More info", then "Run anyway". On first launch, set a master password, import an export from your browser or password manager under Import & export, and connect Claude, Codex and Gemini in one click on the Agents page.

## Chrome and Edge autofill (0.4.0)

Use a matching 0.4.0 desktop build. This branch may be ahead of the latest download.

1. Unlock Daykey. In Settings → Browser autofill, choose Set up extension and get code. This copies the extension to Daykey's local extension directory and registers the native host for Chrome and Edge for the current Windows user.
2. Enable Developer mode at `chrome://extensions` or `edge://extensions`. Choose Load unpacked and select the folder shown by Daykey. After an update, repeat setup and reload the extension.
3. Open Daykey on the browser toolbar. Enter the single-use eight-digit code in the extension within three minutes. Pair each profile individually, up to eight. Choose Forget all in Settings to revoke access.
4. On an HTTPS login page, click Fill username and password. Check the exact origin in the desktop panel, choose your account, then Fill and verify. Submission requires a separate choice.

**Agents** — Enable Allow agent requests on this site and grant the browser's site permission. Use `daykey_fill` with `field=browser`, for example `daykey-bridge do codex fill ref=k_ab12cd34 field=browser`. Entry permissions and pause still apply. Every request requires confirmation. Pass `submit=true` to offer a submit option. Turn off site access to revoke agent requests.

**Scope** — Adapted from Dayjob's login detection. Both fields must be on one unambiguous form in the top frame of the current tab. The exact HTTPS origin including host and port must match the saved URL. The extension refuses registration and reset forms, nonempty password fields, conflicting usernames, ambiguous browsers, subdomain mismatches and embedded frames. Non-ASCII credentials require UTF-8 to avoid silent changes on submission. Handle multi-step flows, codes and passkeys manually. There is no automatic keyboard fallback.

After input events and a settling period the isolated script checks both live controls. `verified` means both values matched at that time. `submitted` means a same-origin POST form raised a submit event. A site may intercept the event, modify fields later or reject a login. Check the outcome on the site. The page can access filled values. Only approve sites you trust. Passwords are never stored in the extension or included in logs or agent fill receipts.

## How it protects secrets

- **Encryption**: Argon2id (64 MB, 3 passes) turns the master password into the key that unwraps a random vault key; the whole vault (entries and access log) is encrypted with AES-256-GCM. On Windows the file is sealed again with DPAPI, so a copy is useless on another PC or Windows account even to someone who knows the master password. Encrypted backups (.dkv) leave that seal off so they can be imported on a new PC with the master password.
- **Locking**: the master password is needed after every restart. Once unlocked, Daykey stays open for 12 hours (or 1, 4, 8, 24), counted in wall-clock time, sleep included. When an unlock is needed, a panel slides in from the right edge of the screen.
- **Only you know the master password**: Daykey does not store it, and it cannot be recovered. Save encrypted backups.
- **No reading of browser password stores**: the one-click import opens the browser on its own password settings page and you click Export; choose the exported file and confirm its summary. Daykey keeps the original. Secure it and remove the plaintext CSV yourself.

## How agents use secrets

One click on the Agents page connects an agent. There are two ways:

- **On demand (the default)**: Daykey puts a `daykey` skill in the agent’s skills folder. The agent carries one line about it; when it needs a secret it runs `daykey-bridge do …` once, which asks Daykey and exits. Nothing runs in between: no process, no connection, no tool descriptions in the conversation. Claude Code, Codex and Gemini CLI support it.
- **Always on (MCP)**: Daykey is added as an MCP server. The agent starts a bridge process with every window and keeps it, and the 7 tool descriptions go into every conversation; the bridge only talks to Daykey during a call. Claude Desktop reads no skills folder, so this is its only way.

Connecting one way removes the other; switch on the agent’s card at any time.

![The Agents page: one card each for Claude Code, Claude Desktop, Codex and Gemini CLI](docs/media/agents-en.webp)

| Agent | On demand (skill) | Always on (MCP) |
|---|---|---|
| Claude Code | `~/.claude/skills/daykey/SKILL.md` | `claude mcp add --scope user` (every project) |
| Claude Desktop | not supported | `claude_desktop_config.json` (also the Microsoft Store build’s folder); restart it |
| Codex | `~/.codex/skills/daykey/SKILL.md`, shared by the CLI, IDE extension and desktop app | `[mcp_servers.daykey]` in `~/.codex/config.toml` |
| Gemini CLI | `~/.gemini/skills/daykey/SKILL.md`; Gemini asks before it first uses it | `mcpServers` in `~/.gemini/settings.json`, without `trust` |

On demand, the commands mirror the MCP tools, for example `daykey-bridge do claude list query=github`, `daykey-bridge do claude fill ref=REF`, `daykey-bridge do codex run -e OPENAI_API_KEY -- python app.py`.

Tools (on demand, the command is the name without `daykey_`):

| Tool | What it does | Does the secret enter the conversation? |
|---|---|---|
| `daykey_list` | Search entries; returns refs, names, sites, user names | No |
| `daykey_fill` | `field=browser` fills and verifies both fields through the extension. Legacy keyboard mode types the user name and/or password into the focused field and presses Enter by default (except a user-name-only step). It checks the focus first: a text field in a page of the entry's site, and a password box for a password; anywhere else it types nothing and says where focus was | No |
| `daykey_run` | Runs a command with secrets in environment variables; secrets in the output (also base64, URL-encoded and similar forms) become `[daykey:NAME]` | No |
| `daykey_copy` | Copies to the clipboard for 30 seconds, kept out of Win+V history | No |
| `daykey_propose` | Asks you to save a new entry; you type the secret in the panel, the agent gets the ref | No |
| `daykey_read` | Returns the text. Only for entries you opened for reading; asks every time; marks the entry as exposed | **Yes** |
| `daykey_status` | Running? Unlocked? | No |

Both ways carry built-in rules (the MCP server’s instructions, or the skill file) that an agent reads as soon as it uses Daykey: never read, print or repeat a secret; after a fill, do not read the field or the form, just submit. The fill result repeats the reminder. Agents follow these rules; they are not a technical lock, since the page itself still holds what was typed.

![Panels at the right edge of the screen: Claude Code asking to type the GitHub password, Codex asking to run a command with the OpenAI key (dark), and the unlock panel when the vault is locked](docs/media/panels-en.webp)

Every request opens a confirmation panel at the right edge of the screen. "Don’t ask again until it locks" covers only that agent, entry and action. Each entry can be closed to particular agents. Every request is written to the access log (encrypted, without secrets).

![The access log: which agent did what to which entry, and when](docs/media/log-en.webp)

### Start a CLI with a saved API key

```
daykey-bridge run -e ANTHROPIC_API_KEY -- claude
daykey-bridge run -e OPENAI_API_KEY -- codex
daykey-bridge run -e GEMINI_API_KEY -- gemini
```

`-e NAME` uses the API key saved under that variable name; `-e NAME=ref` picks an entry. The key goes only into that process’s environment, and its output is masked too. The Agents page has these commands with the full path, ready to copy.

## Import and merging

The one-click import goes straight to each password settings page: Google Password Manager is a web page; Chrome and Edge do not accept their own settings pages (`chrome://password-manager/settings`, `edge://settings/autofill/passwords`) from the command line, so Daykey opens a small local page and, once it is in front, types the address into the address bar for you. If the browser does not move on, that page lists the steps to do by hand.

File import reads exports from Chrome, Edge, Google Password Manager, Firefox, Safari, Bitwarden (CSV / JSON), 1Password, LastPass and KeePass (CSV), hand-made sheets (Chinese or English column names; when unsure it asks you which column is which), `.env` files (as API keys) and Daykey backups.

Duplicates:

- The same site (`accounts.google.com` and `mail.google.com` are both `google.com`) plus the same user name (any case) is one entry. When neither has a user name, the password must match too. API keys match on provider and name.
- Same password: notes and tags are joined; a missing site or user name is filled in.
- Different password: the imported one is used and the old one goes into history (last 5). If the file says when its password was set and that is older than the current one, it only goes into history.
- Rows without a site and name, or without a password, are skipped and listed.
- Until the vault locks, undo the last import or merge. Entries or groups edited afterwards are skipped. "Merge duplicates" applies the same rules to what is already in the vault.

Export: encrypted backup (.dkv); CSV (logins, Chrome columns) and .env (API keys) are plain text and ask for the master password first.

## Building

Needs Node.js 22.13+ and Go 1.22+.

```
npm ci
npm test                 # Node tests, including an end-to-end run of the real Go bridge
cd bridge && go test ./...
npm run package:win      # Windows installer and portable app in release/
```

`--smoke-test <result.json>` starts the real app on a throw-away profile: creates a vault, checks the DPAPI seal, runs an MCP session through the real bridge, and saves light and dark screenshots of the main window and the panel next to the result. CI runs it on Windows for every change. The pictures in this README come from the real app too, with made-up entries.

The icon is drawn in `desktop/assets/icon.svg`. The interface uses the system fonts.

On Windows, run `npm run bridge:build`, `npx playwright install chromium --no-shell` and `npm run test:extension` to test with Chrome for Testing and installed Edge. The test grants only the synthetic origin in temporary profiles and removes its randomly named native host registrations afterwards.

## Not done yet

- Direct import of KeePass `.kdbx` and the Dayjob vault
- Sweeping keys out of Claude Code / Codex / Gemini local transcripts
- A git credential helper, and a local API gateway (keys without environment variables)
- Automatic updates and code signing
