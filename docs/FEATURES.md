# Features

The complete list. **Deliberately not described** — we discuss each one properly when we
build it. This exists so nothing gets forgotten and so we can argue about scope in one place.

`v1` ships in the first public release · `v2` comes after · `?` undecided

Since 2026-12-08 the interface on `dev` is the designer's (`apps/ui`); the classic client
(`apps/web`) is deleted there. Which of the features below the new interface has, and which
still need their UI rebuilt in his design, is marked line by line in
[feature-inventory.html](./feature-inventory.html).

---

## Projects & sessions

- [ ] `v1` Add project by folder or clone
- [ ] `v1` Auto-detect git, package manager, available agent CLIs
- [ ] `v1` Multiple projects open at once
- [ ] `v1` Multiple concurrent sessions per project
- [ ] `v1` Sessions survive app restart, reattach to running agents
- [ ] `v1` One-click git worktree per session, auto-named branch
- [ ] `v1` Safe worktree cleanup with uncommitted-work warning
- [ ] `v1` Import existing terminal sessions from disk
- [ ] `v2` Session templates (preset model + skills + instructions)
- [ ] `v2` Kanban / task board over sessions
- [ ] `?` Run two agents on the same task, compare, keep one

## Thread

- [ ] `v1` Streaming output
- [ ] `v1` First-class item types: message, reasoning, plan, command, file change, tool call, error
- [ ] `v1` Collapse/expand per item, collapsed by default for reasoning and long output
- [ ] `v1` Turn navigation (jump, fold)
- [ ] `v1` Interrupt
- [ ] `v1` Steer mid-turn (where the engine supports it)
- [ ] `v1` Edit and resend a message → forks the thread
- [ ] `v1` In-thread search
- [ ] `v1` Cross-session full-text search
- [ ] `v1` Copy message / copy code block / copy whole turn
- [ ] `v2` Auto-generated thread outline
- [ ] `v2` Image and file attachments into the prompt

## Review & safety

- [ ] `v1` Inline diff review, per file
- [ ] `v1` Per-hunk accept / reject
- [ ] `v1` Word-level diff highlighting
- [ ] `v1` Checkpoint every turn
- [ ] `v1` Restore to any checkpoint
- [ ] `v1` "What changed this session" summary
- [ ] `v1` Approval cards: command + working dir + allow once / session / pattern / deny
- [ ] `v1` Mode indicator: read-only, ask, autonomous
- [ ] `v2` Diff-first review mode
- [ ] `v2` Cost guardrail before an expensive turn

## Providers

- [ ] `v1` Provider setup in Settings: detect CLIs, detect auth state, guide install
- [ ] `v1` Claude Code subscription
- [ ] `v1` Codex / ChatGPT subscription
- [ ] `v1` Cursor Agent
- [ ] `v1` OpenCode agent
- [ ] `v1` Kimi Code
- [ ] `v1` GLM / Z.ai coding plan
- [ ] `v1` TasteCode direct API agent runtime
- [ ] `v1` OpenAI API
- [ ] `v1` Anthropic API
- [ ] `v1` OpenRouter
- [ ] `v1` Kimi API
- [ ] `v1` GLM / Z.ai API
- [ ] `v1` Custom OpenAI-compatible endpoint
- [ ] `v1` Local models (Ollama / LM Studio)
- [ ] `v1` Per-session model + provider selection
- [ ] `v1` Token and cost accounting per turn / session / provider
- [ ] `v2` Grok / xAI
- [ ] `v2` Gemini CLI
- [ ] `v2` Automatic fallback when a provider hits its limit

Implementation lanes and release criteria: [PROVIDERS.md](./PROVIDERS.md).

## Extensions

- [ ] `v1` MCP servers: add, enable/disable, per-project scope, inspect tools
- [ ] `v1` Agent Skills (`SKILL.md`): browse, enable per project, install from folder
- [ ] `v1` Edit custom instruction files (`CLAUDE.md` / `AGENTS.md`)
- [ ] `v1` Slash commands
- [ ] `v2` Hooks management
- [ ] `v2` Subagent visibility
- [ ] `v2` Plugin bundles

## Design agent

- [ ] `v1` TasteSkill mode
- [ ] `v1` Live preview pane with hot reload
- [ ] `v1` Headless render + multi-viewport screenshot
- [ ] `v1` Visual critique loop (render → screenshot → critique → revise)
- [ ] `v1` Direction gallery — pick from real thumbnails
- [ ] `v1` Design token editor
- [ ] `v1` Reference board (targets and anti-references)
- [ ] `v2` Visual diff between iterations
- [ ] `v2` Font management

## Terminal & editor

- [ ] `v1` Real PTY pane per session
- [ ] `v1` Open file in your editor
- [ ] `v1` File tree for the session workspace
- [ ] `?` Built-in editor

## App

- [ ] `v1` Light + dark theme
- [ ] `v1` Density: comfortable / compact
- [ ] `v1` Font choice
- [ ] `v1` Remappable keybindings + Vim / VS Code presets
- [ ] `v1` Command palette
- [ ] `v1` Layout persistence per project
- [ ] `v1` Auto-update
- [ ] `v1` Signed installers (Windows + macOS)
- [ ] `v1` Opt-in crash reporting
- [ ] `v2` Desktop notifications when a turn completes

## Phone (local work on `dev`)

Syntax for iPhone and iPad. Checks mark features in the code. Only simulators have been
tried. Camera, dictation, alert delivery and Windows remain untested. iOS decides when
background sends run. Neither those sends nor a switch from Wi-Fi to mobile data has
been tested on a real device.
Pair with a matching dev build. Packaged desktop pairing waits for #3148, #3149 and #3057.

- [x] Pair from Settings › Phone or the command palette. Scan a code, pick a saved picture or paste a one-time link pinned to the computer
- [x] Rename paired phones, see their route and last connection, and remove one to stop its tabs and checks and pause its schedules
- [x] Reach the computer over Wi-Fi or Tailscale, check the connection, reconnect and catch up on missed events
- [x] Computers. Add and switch computers in Devices or switch from a chat title. A different key with a familiar name needs confirmation. Each computer has its own saved chats, drafts, alerts and outbox. Forget removes its local data and asks the computer to remove this phone. If offline, remove it there too
- [x] Outbox. Send a prompt and pictures offline, even for a new chat. Side chats also use the outbox. New chats can get a generated title unless you rename them. See what waits on the phone and what reached the computer. Resume an upload and check the message ID after a lost reply. Only the active computer receives waiting prompts
- [x] Queue. Open Queue from the chat filters. Edit, move, remove or send a waiting message now. Both devices see the same computer queue. The last edit wins. Resume a paused queue or choose to continue once at the plan reset, even with the phone offline
- [x] Needs You, pinned, unread, archived and snoozed chats. Search by title or content and filter by project, device, agent, model or status
- [x] Set text size and font, name the computer, inspect device keys and check saved addresses
- [x] Continue any chat; turns from either device stream on both
- [x] One setup per chat on both devices: model, reasoning, speed (Fast) and access level, and shared model visibility
- [x] Start a chat: project, provider and model, reasoning level, access level, private checkout
- [x] Approve or deny, answer the agent's questions, queue and steer prompts, stop a turn
- [x] Add a project by browsing the computer's folders
- [x] Take or attach photos, and draw on one or drop numbered notes before sending it
- [x] Review a chat's uncommitted changes in one scroll and comment on lines
- [x] First-run setup, and a connection check that names what is in the way
- [x] Opens on the last chats before the computer answers; saved history is read-only and new prompts can wait offline
- [x] Search inside chats, slash commands, on-device dictation, drafts that survive a relaunch
- [x] Alerts while the app is open or was just left, links to a chat or a new draft, Home Screen shortcuts
- [x] iPad layout. Show the list, chat and review together when the window is wide enough
- [x] Chats and projects. Filter, pin, rename, archive, snooze, wake, keep active or delete chats. Archive quiet chats, start without a project, continue in another project and rename or remove projects from the sidebar
- [x] Transcript. See current work, elapsed time, a summary and changed files with line counts. Expand steps to read commands, output and changes
- [x] Chat tools. Start a side chat and read subagent transcripts. Preview a file change before approval when a matching live step has the full patch. Only one device can answer each question or approval request. Decisions need a live link
- [x] Review and recovery. Keep drafts and unsent notes on this device. Check file contents against the preview before restore. Review changes by turn, keep or reject a file or block, save line notes for later or add them to a draft. Undo a review, undo or put back a turn's changes or restore a checkpoint and undo the restore. Undo history is lost when the computer restarts
- [x] Git. Switch or create branches, select files, save a commit draft with its selected files, commit, undo a commit and push the confirmed commit ID. Older desktops refuse push and restore from this phone
- [x] Pull requests. Browse by status, check out a confirmed revision, create a pull request, read files, checks and comments, post a comment and change reviewers. Mark ready or draft, update the branch, merge, set auto-merge, close or reopen when available. Commits open on GitHub
- [x] Project terminals. Open and switch shells, send special keys, select text, run or repeat a script and close a tab. Watch and type in shared project tabs. See which device opened a terminal when available. Provider jobs stay private
- [x] Schedules. Schedule once, daily or on chosen weekdays. Add steps, edit, run now, pause, resume or remove. Continue, retry or end a run. Times use the computer's clock
- [x] Background work. List and stop tasks, set or stop Until This Passes, check a turn, stop a check or put the result in chat. Stop Everything is in Settings › General
- [x] Parallel runs. Start the same prompt with several agents, open each chat, stop the group, keep a result or remove a checkout
- [x] Agent settings. Choose agents, edit notes and set helper preferences
- [x] Accounts. Add a managed or detected account, rename, select or remove it. Check plans, pool recommendations and reset times. Start or cancel sign-in, sign out or enter a provider API key. Sign in to GitHub by device code, switch accounts or sign out
- [x] Models. Pin models and revisit recent picks per computer. Show or hide models, set new chat defaults per account and change runtime and context where offered. Check for agent updates, install or update
- [x] Skills and MCP. Choose the account and project. Install skills from a computer folder and turn them on or off. Add or replace HTTPS servers, hide, restore, remove, reload, reconnect or start sign-in on the computer. Header values are write-only
- [x] Settings. Search settings, choose light, dark or system appearance and mute individual chats while the app runs. Share send behavior during a turn, bullets, thinking, desktop alerts and used or remaining limits with the computer
- [x] Prompts and usage. Save, edit and remove prompts. Read account limits and usage history
- [ ] Encrypted alerts while the app is closed. The relay and notification extension are in the code. The relay is not deployed
- [ ] Android

## Not doing

Cloud execution of your code · team/multi-user features · reselling tokens · a full IDE ·
a multi-agent system that decides by itself who works on what
