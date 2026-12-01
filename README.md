# Touchbar Claude for Orca

> **A thank-you first.** This plugin is an add-on to
> **[Touchbar Claude+](https://github.com/SyedAliAsghar-512/touchbar-claude) by [@SyedAliAsghar-512](https://github.com/SyedAliAsghar-512)**,
> the Touch Bar app it talks to, which in turn builds on the original
> [Touchbar Claude](https://github.com/nokzon/touchbar-claude) by [Janelle Tan](https://github.com/nokzon).
> The app, the mascot and its animations are their work. This plugin only adds the Orca side. See [Credits](#credits).

<img src="docs/images/cover.png" width="640" alt="The Touchbar Claude mascot on a Touch Bar: Needs you, with Yes, Always and No buttons">

**Website:** https://keltuo.github.io/touchbar-claude-orca/

Follow every agent [Orca](https://github.com/stablyai/orca) runs (Claude, Codex and the others,
in every workspace) without hunting through tabs.

**On its own, in any Orca** (macOS, Linux, Windows):

- **Status bar:** shows what your agents are doing: `Ready`, `Running a command · 1m 5s`,
  `Needs you · fix-login`, `Done in 3m`. Hover for every agent, click to jump to the one that needs you.
- *Touchbar Claude: Jump to the agent that needs me* in the command palette goes straight to that
  agent's terminal. The plugin binds no keyboard shortcut of its own, so it never clashes with yours
  or another plugin's.

**With the [Touchbar Claude+](https://github.com/SyedAliAsghar-512/touchbar-claude) app on a MacBook Pro with a Touch Bar:**

- The animated mascot follows your Orca agents: Building, Needs you, Done.
- **Tap** it to jump to the agent's terminal.
- **Agents page:** one button per agent, coloured by state. Tap one to switch to it.
- **Permission prompts:** when an agent asks, the Touch Bar shows its choices (**Yes**, **Always**, **No**). Tap one to answer.
- **Slash commands:** go into the Claude agent of the workspace you're looking at. Orca types them, so no macOS Accessibility permission is needed.
- **Stats page:** your Claude and Codex plan usage (5 hours and week, with reset times), the same numbers Orca's status bar shows, plus context and today's tokens, prompts and sessions, Orca's agents included.

Install the app with its `./install.sh`. It offers to install this plugin too. Until Orca support
is merged there, it's on the `orca-support` branch of
[keltuo/touchbar-claude](https://github.com/keltuo/touchbar-claude/tree/orca-support).

**Keep the app up to date** as well as the plugin: the Touch Bar side lives in the app. Newer versions
react to a permission prompt the moment Orca sees it, and name the session that asks next to the
Yes / Always / No buttons.

```sh
cd touchbar-claude && git pull && ./install.sh --login
```

Or install only the plugin:

```sh
orca plugin install keltuo/touchbar-claude-orca   # Orca lists what it needs and asks you first
```

<img src="docs/images/shot-stats.png" width="640" alt="Touch Bar Stats page: Claude 5 hours 38%, week 22%, Codex 4% and 6%, context 234k of 1M">

<img src="docs/images/shot-agents.png" width="640" alt="Touch Bar agents page: fix-login (Claude, needs you), api (Codex, working), docs (Claude, done), website (Claude, idle)">

## Settings

Orca → Settings → Plugins → Touchbar Claude:

| Setting | Default | |
|---|---|---|
| Show in the status bar | on | The status item above. |
| Let the Touch Bar send slash commands | on | Off: the plugin ignores slash commands from the app. |
| Let the Touch Bar answer permission prompts | on | Off: no prompt buttons, and answers are ignored. |

## Access it asks for

Orca shows this list before you approve the plugin, and again when a new version asks for more.

| Access | What for |
|---|---|
| Runs its own code (a Node worker) | Keeps track of agents and talks to the Touch Bar app. The source is in `src/`, with no build step and no dependencies. |
| `agent:read`, `workspace:read` | Agent status, and the workspace and branch each one is in. |
| `workspace:write` | Only `terminal.focus`: jumping to an agent's terminal. |
| `terminal:read` | Only while an agent waits on you: reads the bottom of its terminal to find the prompt's choices. |
| `terminal:send` | Only types a `/command` you tapped, or a choice (`1`–`9`) the prompt on screen offers, checked again right before typing. |
| `settings:own` | The settings above. |

The `agent.tool.*` hooks only observe: they return straight away and never change or block a
tool call. Nothing leaves your machine. The plugin has no network access.

## How it talks to the app

```
 Orca ──agent status, tool calls, workspaces──▶ src/worker.ts ──▶ ~/.claude/claudebar/orca/state.json ──▶ Touchbar Claude.app
 Orca ◀──terminal.focus / terminal.sendText──── src/worker.ts ◀── ~/.claude/claudebar/orca/inbox/*.json ◀── (tap)
```

- **`state.json`:** every agent, with its workspace, branch, state, current tool, its project's
  slash commands, and the prompt's choices while it waits. It also carries `protocol: 2` and
  `accepts` (the actions your settings allow). Rewritten at least every 4 s, deleted when the plugin stops.
- **`inbox/`:** one JSON file per request: `focus`, `send` (only `/command`) or `answer` (only a
  choice the prompt on screen offers). Requests older than 15 s are dropped.

| File | |
|---|---|
| `src/worker.ts` | Orca events, hooks, commands and settings, wired to the bridge. |
| `src/state.ts` | Agent bookkeeping and the status bar text. Pure logic. |
| `src/prompt.ts` | Reads a permission prompt's choices from terminal text. Pure logic. |
| `src/bridge.ts` | The state file and the inbox: the only part that touches the disk. |
| `src/node.d.ts` | Type stubs for the few Node APIs used. Orca ships no `@types/node`. |

## Develop

```sh
orca plugin validate .
orca plugin test .                 # src/worker.test.ts: mock Orca, temporary bridge folder
orca plugin dev watch .            # load this folder into Orca and stream its logs; Ctrl-C unloads
orca plugin logs local.touchbar-claude   # keltuo.touchbar-claude when installed from GitHub
```

`TOUCHBAR_CLAUDE_BRIDGE_DIR` moves the bridge folder, for both the worker and the app.

The icon, cover, screenshots and the website's pictures (`docs/images`) are drawn with the app's
own code. To redraw them:

```sh
orca plugin shot keltuo.touchbar-claude --status-bar --out /tmp/status-bar.png   # while an agent works
sh scripts/render-art.sh /path/to/touchbar-claude /tmp/status-bar.png           # a checkout with Orca support
```

The website is `docs/index.html`, served by GitHub Pages (Settings → Pages → Deploy from a branch:
`main`, folder `/docs`).

Installed from the Orca plugin directory or GitHub, the plugin's key is `keltuo.touchbar-claude`.

## Release

```sh
sh scripts/release.sh 0.2.1
```

It sets the version, runs `orca plugin validate` and `orca plugin test`, then runs
`scripts/privacy-check.sh` over the whole history (this repository is public). Only then does it
ask before tagging `v0.2.1` and pushing. The Orca plugin directory picks the new tag up, usually
within an hour.

`scripts/privacy-check.sh` looks for home folder paths, e-mail addresses (other than noreply
ones), keys and tokens, files the plugin directory refuses, and the private words in a local,
untracked `.release-denylist`. The release script lists the one-time setup it needs.

## Credits

- **[Touchbar Claude+](https://github.com/SyedAliAsghar-512/touchbar-claude)** by
  **[@SyedAliAsghar-512](https://github.com/SyedAliAsghar-512)**: the Touch Bar app this plugin
  exists for, with its slash command bar, Stats page and Claude app support. This project's web
  page follows the design of [its website](https://syedaliasghar-512.github.io/touchbar-claude/).
- **[Touchbar Claude](https://github.com/nokzon/touchbar-claude)** by
  **[Janelle Tan](https://github.com/nokzon)**: the original Touch Bar app, the mascot and its
  animations, and the session tracking. The icon, cover and screenshots here are drawn with that
  code (`scripts/render-art.sh`).
- **[Orca](https://github.com/stablyai/orca)** by Stably AI, and its plugin API.

This plugin adds the Orca side: the worker in `src/`, and the app's Orca support. Thank you all.

MIT licensed, like the apps it builds on (see `LICENSE`).
