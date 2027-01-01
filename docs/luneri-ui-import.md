# Importing the designer's interface (luneri-dev)

The interface on `dev` is the designer's app ("Yolren"), imported from branch `luneri-dev`,
commit `14aa60ec5` ("Yolren: a fast desktop app for coding agents"). It runs on TasteCode's
backend through a bridge under `apps/ui/src/engine/`. His files are kept as close to his
originals as possible so his later pushes apply as a diff.

Last imported commit: `14aa60ec5`, then the designer's `itsluneri/yolren` push `551b32f` (head
`9898674`, his dark mode; see "The designer's dark mode" below).

## Path mapping

TasteCode's own classic client, which also lived in `apps/web`, was removed once this interface
became the only one; the pieces its engine still needed moved to `apps/ui/src/engine/lib`. So
`apps/web` below is always his.

| His path (`luneri-dev`)           | Here                              | Package name                      |
| --------------------------------- | --------------------------------- | --------------------------------- |
| `apps/web/**`                     | `apps/ui/**`                      | `@harness/ui` (was `@yolren/web`) |
| `packages/contracts/**`           | `packages/host-contracts/**`      | `@yolren/contracts` (unchanged)   |
| `apps/desktop/src/host/**`        | `apps/desktop/src/host/**`        | part of `@harness/desktop`        |
| `apps/desktop/native/sim-input.m` | `apps/desktop/native/sim-input.m` | part of `@harness/desktop`        |
| `CLAUDE.md` (his UI rulebook)     | `apps/ui/DESIGN.md`               |                                   |
| `tsconfig.base.json`              | `tsconfig.luneri.json`            |                                   |

The mapped folders also hold files of ours, which are not his and not listed below: everything
under `apps/ui/src/engine/`, `apps/ui/CLAUDE.md`, new modules and components next to his (for
example `product.ts`, `help.ts`, `Recover.tsx`, `features/`, `settings/About.tsx`), the
`*-extra.ts` files in `packages/host-contracts/src/`, and `host/seat.ts` and `host/tools.ts` in
the desktop host. `git diff --name-status --diff-filter=A 14aa60ec5:apps/web HEAD:apps/ui` lists
them (and the same for the other folders). Outside them: `apps/desktop/tsconfig.host.json`
type-checks `src/host` with his options (`@harness/desktop`'s `typecheck` runs it after
`tsc -b`, and `apps/desktop/tsconfig.json` excludes `src/host`).

## Edits to his files

Every file of his that differs here from `14aa60ec5`, as of `26f261e61` (the tip of
`feat/luneri-ui-base`). A file not named here and not under "Removed here" or "Not imported" is
byte-identical to his. The lines below say what changed; the exact edit of one file is
`git diff 14aa60ec5:<his path> HEAD:<our path>`, and
`git diff --name-status 14aa60ec5:apps/web HEAD:apps/ui` (and the same for the other mapped
folders) lists the files again (`M` edited, `D` removed, `R` moved, `A` ours).

The redesign packages (separate draft PRs on their own `feat/luneri-ui-*` branches) edit
further files of his. Those edits are not in this list; each package's PR lists its own.

| His files at `14aa60ec5`                       | Count |
| ---------------------------------------------- | ----: |
| All                                            |   151 |
| Imported and unchanged                         |    74 |
| Imported and edited (below)                    |    38 |
| Removed here (12 deleted, 1 moved; below)      |    13 |
| Not imported (incl. mac-glass; "Not imported") |    26 |

Each entry names the step of the base work that made the edit:

- **scaffold**: the byte-identical import and its workspace wiring.
- **desktop**: the desktop app opens this interface and runs its host.
- **engine**: chats on TasteCode's server.
- **agents**: agents, models, accounts and limits from the server.
- **panels**: no example data outside the designer's demo, the product's name in one place,
  Help rows, a recover view, the desktop menu.
- **shell**: the update button and Settings > About, running and working counts, the taskbar
  badge.
- **answers**: typed answers to an agent's questions, a refused message back into its box.
- **clean**: the classic client (`apps/web`) removed; its modules the engine needs moved to
  `apps/ui/src/engine/lib`.
- **base**: fixes made while integrating the steps.
- **perf**: speed with long chats; nothing drawn differently.

### Paired computers and workflows (2026-12-24)

`Settings.tsx` and `settings/SettingsSearch.tsx` add Devices. `Composer.tsx` offers Checks
when a local or linked action is available. `chat/ChatView.tsx` shows the result above the
composer. `ModuleNav.tsx` and `features/waiting` include approval requests. The engine entry
and `packages/host-contracts` carry device updates and requests. Device-specific views live
in `features/fleet` and `settings/Devices*.tsx`.

### `apps/ui/src`: chats read from other apps (2026-12-22)

An imported chat reads like one made here: your message, one line for the work, the answer.

- `pageKinds.tsx` (his tabs, our kinds): `chat:` with any id is a chat. An imported chat's id has
  colons (`external:<agent>:<id>`); its tab read "New chat" and the chat stood in that page's grid.
- `chat/rows.ts` (ours): a turn with `elsewhere` is folded however it ended, and a folded turn's last
  words stay in sight when more steps came after them.
- `chat/items.tsx`: `Work` says "Stopped after 5m" over a stopped turn, or what was done where the
  other app saved no times, and `Turn` does not say it again. A turn with neither times nor steps
  keeps all it wrote and thought in sight (`chat/rows.ts`). `Steps` finds a helper's steps in one
  walk and makes a long folded run only when it is opened. Runs of more than 80 rows (steps, a
  helper's steps, files) go through `LongRows` (`chat/LongRows.tsx`, ours), which has only the rows
  near the view in the page. The files card lists 10 files and "Show all 140 files" from 13 on; the
  others are in a `Fold`, so Find reads them and opens it.
  `Folds` moved to `chat/folds.ts`.
- `chat/ChatView.tsx`: `Work` gets its rows through `LongRows`, and opening it at rest keeps the view
  at its line instead of following the end; a column with no rows shows `Nothing`
  (`chat/Nothing.tsx`, ours): the chat is being read, why it couldn't be read with Retry, or that it
  has no messages.
- `chat/ChatView.tsx`, `chat/FindBar.tsx` (ours): the rows a long list holds for Find come in and
  leave some with each frame (`FindLeaves` in `chat/folds.ts`), and Find reads each such part once.
  A hit of the palette waits for its message (`comes`) and keeps to its match when others come in
  above it.
- `chat/follow.ts`: a view held where work was opened follows the end again once it is closed there.
- `chat/items.tsx` (`Question`), `chat/VisualKinds.tsx` (`Tabs`): a card that walks to a new height says
  `MEASURED` (`chat/follow.ts`, ours) once it was measured, and the chat stays at its end.
- `chat/items.tsx`: `Steps`, `Work` and `Turn` have no default in their props: with Babel 8 the React
  compiler leaves such a component out (`chat/compiled.test.ts` watches the chat's files).
- `panel/SideChat.tsx`: a side chat with no rows shows `Nothing` too.
- `packages/host-contracts/src/index.ts`: `elsewhere` on a turn, `failed` on `chat.history`.

### `apps/ui/src`: a chat list that says nothing new (perf, 2026-12-20)

- `chat/store.ts`: a `chat.list` keeps every chat that did not change as the object the window
  already holds (and the whole list when nothing changed), so the sidebar neither redraws nor
  measures and copies its rows for a list the engine rebuilt without news.

### `apps/ui/src`: the place kept when earlier turns come in (perf, 2026-12-21)

- `chat/ChatView.tsx`: the column height for keeping your place when earlier turns go in above
  is read by `chat/KeepPlace.tsx` just before they go in, and only then (his layout effect read
  it after every render: each streamed piece and each step of the turn window laid out the
  whole column).

### `apps/ui/src`: drawing in software (perf, 2026-12-21)

- `main.tsx`: `startRenderMark()` (engine/core/render.ts) marks the root `data-render="soft"` when
  the window draws without a GPU.
- `styles/chat.css`: there, the chat scroller has no bottom fade (its mask repainted the whole
  column on every scroll step of a streaming answer).

### `apps/ui/src`: visuals that never break (2026-12-18)

- `chat/Visual.tsx`: `parseVisual` moved to `chat/visualSpec.ts` (ours; re-exported here), which
  refuses prototype names and takes fields agents get slightly wrong; each drawing sits behind an
  error boundary; a fence that cannot be drawn is one quiet line with Show source (`Broken`); the
  ghost and the drawing share one `figure`, drawn still (`data-still`) unless it mounted while
  arriving; cut lists say how many rows were left out; chart kinds carry their values in a
  `.yl-sr` list; Line hides its change when the first value is 0; Checks counts every row.
- `chat/VisualKinds.tsx`: numbers through `toNumber`, Range takes reversed ends, Funnel stays in
  its column, Palette takes only a plain colour (`backgroundColor`), Table sorts numbers given as
  text and says `aria-sort`, Choices close once you answered (`VisualAnswer`), cut lists say how
  many rows were left out.
- `chat/visualKit.ts`: `words` writes objects and lists as words, `toNumber`, `beyond`,
  `VisualAnswer`. `chat/Markdown.tsx`: every `visual` fence goes to `Visual`.
  `chat/ChatView.tsx`: a text row with a visual gets `VisualAnswer` (your next message).
- `styles/chat.css`: `.yl-vis[data-still]`, the ghost rows, `.yl-vis__more`, `.yl-vis-broken`,
  a negative bar, two-line bar labels.

### `apps/ui/src`: three more visual shapes (2026-12-18)

- `chat/VisualKinds.tsx`: `Delta` (kind `delta`, before and after with the change).
  `chat/Visual.tsx`: Steps take an optional state per item (`data-state`, `data-states`), Stats an
  optional trend (`.yl-vis__spark`). `styles/chat.css`: their rules.

### `apps/ui/src`: the profile menu's width (2026-12-18)

- `ProfileMenu.tsx`: `menuWidth(mac)` replaces the constant 216 px: 232 px off the Mac, where "Ctrl /" is
  wider than "⌘/" and cut "Keyboard shortcuts". The Mac's menu is as it was.

### Workspace and config (6)

- `apps/ui/package.json` (scaffold, engine, clean): name `@harness/ui` (was `@yolren/web`),
  version `0.0.0`, `test` script `vitest run --passWithNoTests`, dev dependency `vitest`
  (scaffold: workspace naming and the repo's test runner); dependency `@harness/contracts`, dev
  dependency `happy-dom` (engine: the engine speaks the server's protocol; one test needs a
  `window`); dependency `zod` `4.4.3` and dev dependency `@testing-library/react` (clean: the
  modules moved into `engine/lib` need them; the second for `ProviderIcon`'s test).
- `apps/ui/tsconfig.json`, `packages/host-contracts/tsconfig.json` (scaffold): `extends` points
  at `../../tsconfig.luneri.json`. Why: the repo's root `tsconfig.base.json` is NodeNext +
  composite and would break his code.
- `apps/ui/index.html` (desktop, panels): a `Content-Security-Policy` meta tag whose
  `connect-src` and `img-src` hold placeholders for the server's origins; the title is
  `__PRODUCT_NAME__` (was `Yolren`). Why: the same strict policy as the classic renderer plus
  what his page loads (its `blob:` worker, GitHub avatars, loopback favicons); the packaged
  shell reads the server endpoint from it to choose its server's port; the title follows the
  product's name (panels).
- `apps/ui/vite.config.ts` (desktop, panels, clean): plugin `contentSecurityPolicy` fills the
  server origins from `VITE_HARNESS_SERVER_URL` (default `ws://127.0.0.1:4311`); plugin
  `productName` fills `__PRODUCT_NAME__` from `src/product.ts` (panels); dev server on
  `127.0.0.1:5184` with `strictPort`; fonts are never inlined (`assetsInlineLimit`). Why: the
  CSP; `localhost` resolves to IPv6 first on Windows and the window opens blank; a port that is
  not the classic client's old 5183; the CSP allows no `data:` fonts. Clean only reworded two
  comments.
- `apps/ui/DESIGN.md` (desktop): the "Parked" paragraph about `packages/mac-glass` now says the
  addon is not in this repository and that this interface ships no native materials. Why:
  mac-glass was dropped (see "Not imported"). It is the only line that differs from his
  `CLAUDE.md`.

### `packages/host-contracts` (1)

- `packages/host-contracts/src/index.ts` (engine, shell, answers): each step imports and
  re-exports its own new file (`agents-extra.ts` and `chat-extra.ts`, `shell-extra.ts`,
  `answers-extra.ts`; ours).
  - engine: `AgentId` and `ChatEffort` are `string`; `Agent` is `{…} & AgentExtras`;
    `ChatInfo` gains `can?: ChatCan` and `older?: boolean`; new client message
    `chat.older { chat, all? }`. Why: every source of the server (providers, `acp:<agent>`,
    `api:<connection>`), their models and levels of effort; controls stay away where a chat
    can't do it; a long chat comes newest turns first.
  - shell: `| ShellClientMessage` in `ClientMessage`, `| ShellHostMessage` in `HostMessage`,
    `ChatSummary.activity?: ChatActivity`. Why: the window tells the desktop shell which chats
    work or need you and asks it about updates.
  - answers: `ChatQuestion` is `{…} & ChatQuestionExtras` (`other`, `secret`);
    `| ChatDraftMessage` (`chat.draft`) in `HostMessage`. Why: typed answers; a refused message
    goes back into its box.

### `apps/ui/src`: a failed sign-in check on Settings > Agents (2026-12-18)

- `Settings.tsx`: `standingText` headlines an account whose sign-in check failed with one sentence
  (`settings/problem.ts`, ours) when the server passed a raw command failure on ("… exited with
  code 1"); the raw text stays as the status's hover text and as a note in the account's opened
  detail.

### Desktop host (4)

- `apps/desktop/src/host/index.ts` (desktop): no chat or agents service and no `chat.*` or
  `agents.*` cases (the header comment says so); `link.open` goes to `openInBrowser` (https
  only); MCP and skills use `claudeSeat()` (`./seat`, ours) instead of `agents.seat('claude')`;
  `pty.open` opens at home when its folder is gone, with `TERM_PROGRAM=TasteCode`; `pty.close`
  and a closed window end terminals with `endTerminal` (on Windows the whole tree, through
  `killTree` from `@harness/proc/kill`); each message is handled in a try/catch and
  `uncaughtException`/`unhandledRejection` are logged; `sim.open`, `sim.input` and `sim.watch`
  only on macOS; a `shutdown` message from main ends every window's terminals (waiting at most
  `SHUTDOWN_MS`, 1.5 s) and exits; the `SIGTERM`/`SIGINT` chat save is gone. Why: the server
  owns chats and agent accounts, and nothing may write `~/.yolren`; the desktop review's
  robustness findings; a clean quit.
- `apps/desktop/src/host/github.ts` (desktop): imports from `./tools` (was `./agents/cli`); the
  sign-in child is stopped with `stopTool` instead of `kill()` (two places). Why: the move, and
  a stopped `.cmd` shim left its program running.
- `apps/desktop/src/host/connect.ts` (desktop): imports from `./tools`. Why: the move.
- `apps/desktop/src/host/sim-input.ts` (desktop): the error text says "TasteCode’s input
  helper". Why: no "Yolren" visible.

### `apps/ui/src`: the engine's wiring (4)

- `host.ts` (engine, panels): `chat.*` and `agents.*` go to the engine (`engine.handles`,
  `engine.send`; started by `startEngine()` when `engineEnabled()`), and the host's own messages
  of those families are dropped while it runs; new `host.engine`; after a host restart hands the
  page a new port, the old port is closed, open terminals get `pty.exit` (code -1), and
  `sim.watch` and unanswered reads (`READS`) are sent again. Panels added `host.demo`
  (`!window.yolren && engine === null`: a plain browser with neither host nor server). Why: the
  server owns chats and agents; the host process can restart and nothing may wait for good;
  `host.demo` keeps the designer's example data to his demo.
- `main.tsx` (engine, panels): first import `./engine/core/dev-runtime`; `<App />` is wrapped in
  `<Recover>` (panels). Why: Zod must be set to not use `new Function` before any message is
  checked (the page's CSP forbids it); a render error shows a recover view with Reload instead
  of a blank window.
- `chat/store.ts` (engine, panels): `host.available || host.engine` (start) and
  `!host.available && !host.engine` (search); `forkChat()` returns null when
  `info.can.fork === false`; new `olderChat(chat, all?)`; the test notification's title is
  `PRODUCT_NAME` (panels). Why: the engine also runs in a browser with a server, where
  `host.available` is false; `/fork` made a copy that vanished and opened a tab on a chat that
  was gone; long chats; the product's name.
- `chat/ChatView.tsx` (engine, panels): Edit and Fork also need `info.can.edit` /
  `info.can.fork` not to be `false`; earlier turns are asked for within 600 px of the top
  (`OLDER_NEAR`) and the reader's place is kept; all of them are asked for when the find bar
  opens; the empty state says "An example chat" only when `host.demo`, else "This chat is gone"
  (panels). Why: the server can't go back or fork yet; a chat is drawn whole and the server's
  can be very long (430 turns blocked the page for over a second); examples only in the demo.

### `apps/ui/src`: agents, models and the chat box (14)

- `agents.ts` (agents): the real agents wherever `!host.demo` (was `host.available`); marks for
  agents without a picture are drawn before a state is shown (`warmMarks`, in order); new
  `agentsNow()`; `AGENT_LOGO` is replaced by `logoFor(agent)`, keyed by `Agent.logo`, with his
  pictures plus grok, cursor, opencode, antigravity and devin, and the classic client's marks
  (`markUrl`) for the rest. Why: the roster is every source the server has; a browser on the
  engine must not show demo accounts.
- `agents-demo.ts` (agents): the demo agents get `login`, `can.accounts` and `models` (names
  only, every level); `PLANS` is keyed by `string` with a `['Pro']` fallback. Why: `AgentId` is
  a string; the demo carries the same fields as the server's agents.
- `models.ts` (agents): the constant `PROVIDERS`, `MODELS` and `DEFAULT_MODEL` are gone; models
  come from `Agent.models`, keyed by agent + model id (`modelKey`, `parseModelKey`); `Model`
  gains `model`, `efforts`, `effort` and `default`, and `smarts`, `speed`, `context` become
  optional; new `canRun`, `agentOf`, `findModel`, `defaultModel`, `effortName` and
  `carryEffort` (a port of the classic client's `resolveReasoningEffort`). Why: the server
  reports each agent's models and levels; nothing is hard-coded.
- `chat/outgoing.ts` (agents, answers): `runs()` and `pickerModel()` resolve through the
  agent's own models; `EFFORT_IDS` is gone and a saved effort is any string; new
  `runnableMode()` and `newSetup()`; a file's path comes from `pathOf(item.file)` (answers,
  `features/answers/paths.ts`). Why: any agent; a mode the agent can't run becomes its most
  careful one (done in the window); a handed-back file keeps its path.
- `chat/commands.ts` (agents): `/model` and `/effort` hints are `<model>` and `<level>`, or come
  from the agent in use (up to four model names; lowest … highest level); `commandsFor` and
  `ownCommand` take a `CommandContext` (`fork`, `models`, `efforts`); `/fork` is left out where
  the chat can't fork, `/effort` for a model with fewer than two levels. Why: the hints named
  Claude's models; `/fork` did nothing on the server.
- `Composer.tsx` (agents, answers): the effort is the model's own level id (was an index into
  `EFFORTS`) and is carried to another model with `carryEffort`; the effort picker shows only
  for a model with more than one level; permission modes are filtered by `Agent.modes`; a model
  of another agent moves the chat to that agent, in a mode it can run; "Ask me questions" only
  where `can.questions` is not `false`; `/model` finds the agent in use's models; the note for a
  model that can't run comes from `cantRun()` (was "which Yolren can’t run yet. Pick a Claude
  Code model to send."); `<DraftBack …/>` is mounted before `.yl-chat__card` (answers). Why: any
  agent and model; a refused message comes back into the box.
- `ModelPicker.tsx` (agents): the info card's Intelligence and Speed rows are gone. Why: no agent
  reports them. What stands there since 2026-12-26 is under "the model picker's card" below.
- `AgentsCard.tsx` (agents): names the first two agents ("…, … or another agent" when there are
  more) and shows up to four logos through `logoFor`; the install line names agents instead of
  "Claude Code or Codex". Why: the card was drawn for two agents.
- `ProfileMenu.tsx` (agents, panels): logos through `logoFor`; an agent with `can.limits` false
  has a usage row that doesn't open; the Help rows (`HELP_LINKS` in `help.ts`) open the readme,
  a new issue and the releases on GitHub through `openLink` (panels); the name is
  `PRODUCT_NAME` (panels). Why: agents that report no plan limits; the Help rows did nothing;
  the product's name.
- `Settings.tsx` (agents, shell): the `INSTALL` constant is gone, the install line comes from
  `Agent.install` (command, else URL); Sign in only where `agent.login`; adding an account only
  where `can.accounts` is not `false`; the agent's `problem` line; no "limits not read" note
  where `can.limits` is `false`; the demo hint only when `host.demo`; five "Yolren" sentences
  read `PRODUCT_NAME`; an About section (shell: `'about'` in `SettingsSection`, its `SECTIONS`
  entry with `InfoIcon`, one render line, `Heading` exported). Why: any agent; the product's
  name; Settings > About shows the version and updates.
- `panel/Info.tsx` (agents): the agent is found by id or `sameSource` and named by itself (was a
  fixed Claude Code / Codex map); a chat that names no model shows its agent's default; an
  effort without a name here falls back to `effortName`. Why: any source.
- `panel/SideChat.tsx` (agents): the default model is `defaultModel()` (was
  `SIDE_DEFAULT = 'sonnet-5.5'`); a side chat runs at its model's lowest level in
  `runnableMode(agent, 'ask')`; it reads again when the agents change (`useAgents()`); the
  picker's value is `entry.id`. Why: no fixed Claude model.
- `PullRequests.tsx` (agents, panels): a pull request's chat starts with
  `newSetup(loadRecent()[0])` (was `runs(... DEFAULT_MODEL)` with `loadChoices()`); the gh
  sign-in note reads `PRODUCT_NAME` (panels). Why: any agent; the product's name.
- `chat/items.tsx` (answers): `Question` gets an `own` state; its answer, complete and pick
  helpers go through `features/answers/answers.ts` (`answersOf`, `answeredAll`, `afterPick`);
  `<OwnAnswer>` ("Something else" and a field) follows the options when the question has
  `other`; the tray hint comes from `trayWords(...)`; the Answer button also shows on a
  one-question card once its own words are chosen. Why: questions that take typed words (and
  secrets) can be answered in the card.

### `apps/ui/src`: the Pull requests error card (2026-12-18)

- `PullRequests.tsx`, `styles/desktop.css`: the error card's "Try again" (or the sign-in button)
  moves inside `.yl-prs__askcard`, under the text, as the other error cards have theirs; the tray
  under the card (`.yl-prs__asktray`) is gone.

### `apps/ui/src`: polish of the new Settings surfaces (2026-12-18)

- `styles/desktop.css`: Settings search's results (`.yl-set__found`, ours, in his file) wear
  the menus' sheet: `--yl-menu-edge` border with `background-clip: padding-box`,
  `--yl-menu-shadow` and the `yl-dd-in` entrance (they had a card's hairline and no float).
- Ours, for the record: Schedules' New schedule gets his turning plus (`.yl-set__plus`), its
  Time and Date fields lose `mono`, and its access strip hides its bar by
  `::-webkit-scrollbar`; a next run's time uses a numeric hour; Appearance's picture preview
  and its miniature box draw their edges as borders (`styles/features/backdrop.css`).

### `apps/ui/src`: example data, product name, desktop menu (7)

- `ChatList.tsx` (panels): `EXAMPLES = host.demo` (was `!host.available`); the desktop menu's
  Pin or Unpin Chat through `onMenuCommand` (`desktopMenu.ts`); the delete confirmation reads
  `PRODUCT_NAME`. Why: example chats were listed next to the server's in a browser with the
  engine; the menu item did nothing; the product's name. Also the menu's Archive Chat for the
  chat that's up, where `archivable` (`desktopMenu.ts`, the row menu's rule) allows it. Why:
  the menu item was left out because nothing in the page answered it.
- `pages/NewDesign.tsx` (panels, shell): the menu's keyless commands through `onMenuCommand`
  (Focus Composer, Open Pull Requests, Add Project…, Previous / Next Chat with `steppedTab`;
  Toggle Fast Mode with `toggleFast`; Switch Project… brings New chat up and clicks the project chip
  `shownProjectChip` finds, qa10c bug 6);
  the sidebar name reads `PRODUCT_NAME`; `<UpdateButton />` in `.nd-top__actions` and a
  `useEffect(() => watchChats(...))` (shell). Why: those menu items did nothing; the product's
  name; updates in the sidebar's top bar, and the shell hears which chats work or need you.
- `SlashMenu.tsx`, `Terminal.tsx` (panels): "Yolren" becomes `PRODUCT_NAME`. Why: the product's
  name.
- `connect.ts` (panels): the example MCP servers and skills are emptied, and the example pull
  requests not returned, unless `host.demo`. Why: examples only in the demo.
- `tasks.ts` (panels): the task list starts empty and the example feeds don't start unless
  `host.demo`. Why: the server reports no background tasks; examples only in the demo.
- `workspace.ts` (panels): the example projects (start project and project list) only when
  `host.demo`. Why: examples only in the demo.

### `apps/ui/src`: Ctrl+N for a new chat (2026-12-18)

- `pages/NewDesign.tsx`, `PageTabs.tsx`, `Settings.tsx`: Ctrl+N (Cmd+N) opens the same new chat tab
  as Ctrl+T (`NEW_CHAT_KEYS`), listed beside New tab in the palette and in Settings > Keyboard
  shortcuts.

### `apps/ui/src`: fixes (4)

- `chat/ChatView.tsx` (perf, file counted above): the body of the column's `rows.map` moved
  unchanged into `ChatRow`, a `memo` component in the same file, which makes `flow` itself
  (`chatflow`); the map hands it the row, the chat's values that stay the same while nothing
  about them changes (id, `working`, `info`, `queue`, `points`, `say`, `fork`, `onChanges`) and
  what a row needs worked out from the whole chat (`live`, `back`, `last`, `forkable`,
  `patches`, `said`, `early`). Keys, Restore's card and the markup are as before. Why: every
  streamed batch drew every row of the chat again; now only the row it went into.
- `chat/rows.ts` (perf, not counted above): `rowsOf` hands back the same row object for a run of steps whose steps
  are the same objects as last time (and for an item row whose item is), and the same changes map
  for a turn whose changed steps are the same, remembered in `WeakMap`s keyed by item. What it
  returns is otherwise unchanged. Why: every streamed batch (24 ms) rebuilt every row and map, so
  each step block and files card of a long chat was worked out again for each piece of text.
- `pages/SwapText.tsx` (base): `text = ''` as the default (since his #2775, `textIn ?? ''`). Why: a missing word (a level the
  picker doesn't list) threw "text is not iterable" and blanked the page.
- `panel/CodeEditor.tsx` (base): `EDIT_SETUP` (Claude Code's `sonnet`) is gone; the Files
  editor's agent comes from `editSetup()` (`chat/editSetup.ts`, ours), kept in a ref for the
  asks after the first. Why: it ran only where Claude Code was installed and signed in; now the
  agent in use.

### `apps/ui/src`: fixes after the QA run of 2026-12-09

Each entry names the bug of the QA report it fixes. A file not counted in the table above is
said so (it is one more edited file).

- `Composer.tsx` (bug 2, composer defaults): one `useEffect` after the block that takes up a
  chat's setup: a new chat's box takes up `onChoicesSeeded` (`features/defaults/choices.ts`,
  ours), its effort, its permissions and, where its agent runs it, its model. Why: on the first
  launch after an upgrade from 0.5.1 a new chat starts on the server's composer defaults, as
  it did in 0.5.1.

- `Composer.tsx` (bug 6): in a chat's box the model is `ownModel(model)` and the agent that
  sends is `ownRuns(model)` (`chat/ownModel.ts`, ours), and a chat whose agent doesn't list its
  model takes `ownModelKey(...)` when nothing is chosen in the box (three lines). Why: such a
  chat (its agent signed out, or its model retired) showed another agent's model, and its next
  message would have moved it to that agent.

- `workspace.ts` (bug 10, project menu): `Workspace.known`, the server's projects not opened
  here (from `watchPlaces` in `features/sidebar/store.ts`, ours), listed by `allProjects` after
  the opened folders and read by `refreshProject` when chosen; `knownOf` builds them. Why: an
  install upgraded from 0.5.1 has its projects on the server only, and the chat box's project
  menu offered none of them.

- `main.tsx` (bug 3, classic settings): second import `./features/upgrade/classic-settings`
  (ours). Why: it takes over, once and read only, the classic interface's settings that mean
  the same here (code wrap, notification level), before any module reads its own.

- `styles/chat.css` (bug 22, not counted above): `.yl-tl__title` shrinks (`flex: 0 1 auto`,
  `min-width: 0`) with an ellipsis instead of `flex: none`, and `.yl-tl__detail` gets
  `flex-shrink: 100` so it gives way first. Why: in a narrow chat column the whole title ran
  under the row's "Failed" note.

- `panel/QuickOpen.tsx` (bug 32, Go to file; not counted above): `subsequence` takes a
  word's start further on only when the rest of the query still follows it (`fits`); `score`
  is exported for its test (`panel/QuickOpen.test.ts`, ours). Why: "note" found nothing for
  notes.txt and "readme" nothing for README.md, because the jump to "txt" / ".md" left no room
  for the last letters.

- `Composer.tsx` (QA round 3, bug 34): the note above the chat box's card is the one
  `composerNote(...)` picks (`chat/composerNote.ts`, ours: one import, one call, the nested
  ternary over the three notes now tests its result; the notes themselves are unchanged). Git's
  reason for a refused branch switch comes before the "can't run" and example-project notes
  until the next branch pick. Why: a signed-out box hid that reason, so a refused switch only
  sprang the chip back.

- `zoom.ts` (bug 35, not counted above): `zoomBy` first takes the level from the window
  (`window.yolren.zoom.get()`, one line), then steps from it (test: `zoom.test.ts`, ours).
  Why: the desktop shell opens a window with nothing kept at 110 %, so a step from the 100 %
  the module assumed changed nothing visible, and a kept level the shell had overridden
  jumped two steps.

- `Settings.tsx` (QA round 6, bug 43): in Keyboard shortcuts, Next tab, Previous tab and Go
  to line read `MAC ? '⌃Tab' : 'Ctrl Tab'`, `MAC ? '⌃⇧Tab' : 'Ctrl Shift Tab'` and
  `MAC ? '⌃G' : 'Ctrl G'`, as the row Go to a tab already does. Why: the three were Mac glyphs
  on every system, while their neighbours read Ctrl on Windows and Linux (the keys are Ctrl on
  every system).

- `ProfileMenu.tsx`, `panel/CodeEditor.tsx` and `panel/Files.tsx` (shortcut label style;
  `panel/Files.tsx` not counted above): off macOS, Keyboard shortcuts in the profile menu
  reads `'Ctrl /'`, the editor's Go to line hint `'Ctrl G'`, and the Files panel's `MOD` is
  `'Ctrl '` (Duplicate, Go to file and Ask an agent to edit read `Ctrl D`, `Ctrl P`,
  `Ctrl K`). macOS keeps its glyphs. Why: these three wrote the keys joined by a plus
  (`Ctrl+G`) while Settings > Keyboard shortcuts and the other hints write them apart
  (`Ctrl G`). `shortcutLabels.test.ts` (ours) fails on a `Ctrl+` in any non-comment source
  line.

- `panel/Files.tsx` and `styles/panel.css` (QA round 4, Go to file hint; neither counted
  above): the Go to file button gets the class `f-files-goto`, and panel.css hides its hint
  while the button is pressed (`.f-files-goto.yl-tool[aria-pressed='true'] > .nd-tip`), as
  `.yl-sim__tool[data-lit] > .nd-tip` already does for the simulator's tools. Why: with the
  pointer still on the button, its hint "Go to file Ctrl+P" was drawn over the open sheet.

- `workspace.ts` and `places.ts` (QA rounds 5 and 6, bugs 42 and 44; neither counted above):
  the store starts on the project you picked last (`switchProject` keeps the picks, the last
  first, in `yolren.projects.picked` through `places.ts`' new `loadPicked`/`savePicked`) and
  only without one on the folder opened here last, as before. Once the server has listed its
  projects, `allProjects` leaves out a folder opened here that the server no longer lists,
  except one opened here and not listed yet (`waiting`, which before `foldersMoved()` in
  `features/sidebar/store.ts`, ours, holds every opened folder); `watchPlaces` moves the store
  off a project that is no longer there, to your earlier pick that still is, else the folder
  opened here last that still is, else No folder, and reads a listed server project's branch
  on the first list. Why: Remove from sidebar only told the server, so a new chat and
  Settings (Connections, Skills) stayed on the removed folder over a relaunch, the folder menu
  still offered it, and a turn sent from there put it back.

### `apps/ui/src`: gaps closed after the upgrade check of 2026-12-09

Files already counted above; each entry names what a 0.5.1 user lost.

- `Composer.tsx` (unsent drafts): one import and one call, `useKeptDraft(field, chat?.id ??
null, parts, setParts)`, after the block that puts a fork's message in the box
  (`features/drafts/kept.ts`, ours). Why: 0.5.1 kept what you typed and didn't send per chat,
  across opening another chat and a restart; the box lost it when its tab turned to another
  chat. No visual change.

### `apps/ui/src`: one note for a cut turn (2026-12-18)

- `chat/items.tsx`: `Turn` leaves out the line "Cut off after 7s when Syntax closed" when the cut card
  with Continue is shown (`cutCard`); the line stays on earlier turns, which have no card.

### Accounts: carrying a chat on as another account (2026-12-09)

Files already counted above.

- `packages/host-contracts/src/index.ts`: `chat.send` is `({…} & ChatSendExtras)` (from
  `chat-extra.ts`, ours: `account?`), and the import names it. Why: the failed-turn row can carry
  a chat on as another account of the same agent; the window has to name that account.
- `chat/store.ts`: `sendMessage` takes a trailing `account` and sends it for a new chat only
  (two lines, as `from`). Why: the same.

### `apps/ui/src`: re-applied when the designer's PRs #2773 to #2800 came in (2026-12-10)

His PRs carry his later changes one by one onto `dev`. Where they met an edit of ours, his side
was taken for how a thing looks and ours kept for what it does; these are the edits of ours
that had to be put back onto his new code. #2773 only removed comments and line wrapping, so
the comments in his files are mostly gone; the code was checked to be the same.

- `pages/NavIcons.tsx`, `workspace.ts` (#2774): `export` stays on `FOLDER` and on the type
  `Workspace`, which his source no longer exports. Why: `features/sidebar/icons.tsx` and
  `workspace.test.ts` import them.
- `chat/items.tsx` (#2775, #2792): a sent message's picture is still `PictureChip`
  (`chat/Lightbox.tsx`, ours), numbered by his `imageNumber` instead of the counter he removed,
  and without his `data-peek`. Why: the chip reads the full picture from the server; `data-peek`
  has only the thumbnail. His peek works on the chat box's chips and in the queued-messages card.
- `engine/chat/service.ts` (#2792): his 400,000-character thumbnail cap (`THUMB_MAX`) inside
  our filter that leaves Creatify's marker out of a message.
- `chat/Markdown.tsx` (#2778): our `closed` flag and `CodeBlock` stay; a `visual` fence that is
  still streaming (`!closed`) or parses goes to his `Visual`.
- `chat/Markdown.tsx` and `styles/chat.css` (follow): his `Visual` and our `MermaidBlock` sit in
  our `chat/glide.tsx` wrapper (`.yl-glide`), which takes over their margins and walks their
  height, so the chat that follows a streaming reply never jumps or hides its newest line.
- `chat/ChatView.tsx` (#2788, #2800): queued messages leave the thread for his card over the
  chat box; our queue (`useQueue`, `chat/Queued.tsx`: Edit, Move, Remove) stays wired but has no
  queued rows to draw. The `Turn` drawn by our `ChatRow` gets his `agent` and `account` props.
  Each row of his card ends with our `QueueRowActs` (`chat/Queued.tsx`: Edit and Remove, with
  his `Act` buttons and icons), and `styles/chat.css` has `.yl-queue__acts` after his
  `.yl-queue__one` rules (G-10). Why: a waiting message could not be taken back or edited.
- `Settings.tsx` (#2779, #2794, #2788): `Segments` and `Field` stay, exported, after his new
  `Note`; `ArchiveSetting` stays first after the notifications in General, then his Chat and
  While an agent works sections. Why: `settings/McpServers.tsx`, `SkillList.tsx`,
  `ApiConnection.tsx` and `pr/Review.tsx` use the two helpers.
- `styles/desktop.css` (#2779): the rules of those helpers (`.yl-seg*`, `.yl-set__form*`,
  `.yl-set__submit`, `.yl-np__label`, `.yl-np__input[data-mono]`) stay, at the file's end.
- `Composer.tsx` (#2799): his account menu closes through our `closeTray(chip, returnFocus)`.
- `engine/chat/service.ts` (#2799 with #2756): a new chat starts on the account named on
  `chat.send` (`ChatSendExtras.account`, ours) or else on the one picked on his chip
  (`ChatSetup.account`); with neither, the account the server picked is recorded, as #2756 does.
- `chat/commands.ts` (#2795): his `/status` and `/goal` after our `/feedback`, whose text reads
  `PRODUCT_NAME`.

Not merged, because each needs a choice between his version and ours: #2786 (his project menu
against ours in `features/sidebar/ProjectMenu.tsx`) and #2793 (his agent browser against
#2725's), with #2796 and #2798, which contain #2793.

### `apps/ui/src`: possessives of agent names (2026-12-18)

- `Settings.tsx`: `{possessive(agent.name)} own sign-in` (`possessive.ts`, ours) where it had
  `{agent.name}’s`, so a name that ends in s ("ACP agents") reads right.

### `apps/ui/src`: the turn window (perf, 2026-12-10)

A long chat keeps only the turns near the screen and its newest two in the page; the rest is an
empty space as tall as those turns were when last drawn (`chat/window.ts`, ours, says how).

- `chat/ChatView.tsx`: `finding` and the find request moved up, before the scroller refs
  (the window needs them). After the follower's effects, `useTurnWindow` says which turns are
  drawn; the column draws those turns (each turn's rows, unchanged, in a `display: contents`
  box with `data-turn`) and a space above and between them (`data-space`). The body of the old
  `rows.map` is `drawRow`, unchanged. Earlier turns are asked of the server only once the
  column starts at the chat's first turn (`atTop`). Why: a 1,500-turn chat drawn whole had about
  209,000 nodes, took ~9 s to open and ~16 s to switch to, and a stream blocked the window.
- `chat/items.tsx`: the edit morph finds what's below a message with `rowsAfter` (window.ts)
  and the column by its class, and the space under a message from the next row with
  `rowsAfter`. Why: a turn's rows are no longer all siblings in the column.
- `chat/rows.ts` (ours): `rowsOf` also says where each turn's rows start (`starts`).

### `apps/ui/src`: why a held-back Browser tab waits (2026-12-18)

- `panel/Browser.tsx`: `StartPage` takes `waiting` and, for a tab held back because its page froze
  the window, says why under "Open a page" (`WAITING_DETAIL`). Nothing else changes.

### Pull request status and Fix CI (2026-12-11)

Files already counted above. The status line and Fix CI live in the foot of Changes
(`panel/Commit.tsx`, ours) and `features/commit/status.ts` (ours).

- `packages/host-contracts/src/index.ts`: imports and re-exports `checks-extra.ts` (ours);
  `| ChecksClientMessage` in `ClientMessage`, `| ChecksHostMessage` in `HostMessage`. Why: Fix CI
  asks the desktop host for the end of a failed GitHub Actions job's log (`prs.log`).
- `apps/desktop/src/host/index.ts`: a `prs.log` case that answers with `checkLog` from
  `./checks` (ours). Why: the same.

### `apps/ui/src`: a streamed answer revealed at an even pace (speed, 2026-12-11)

The classic interface's reveal clock, brought over (`chat/reveal-clock.ts`, ours, with its test and
fixture; `chat/smooth.tsx` and `styles/features/stream.css`, ours, say how it is used here).

- `chat/ChatView.tsx`: the text row is drawn by `SayRow` (`chat/smooth.tsx`), which draws the same
  `div.yl-say` with his `Markdown` and, while the answer is live, veils the text not shown yet;
  his `Markdown` import moved there. Why: agents' text arrives in bursts and was drawn as it
  came, a line ahead and then nothing; the classic interface (v0.5.1) revealed it 100-180 ms
  behind the agent at an even pace.

### `apps/ui/src` centered New chat (2026-12-24)

Use `3943be286` as the visual reference. In `pages/NewDesign.tsx`, keep the background,
`features/home/HomeFace.tsx` and a single composer together (until 2026-12-26 a sentence,
`HomeLine.tsx`; since then the face the person sets or has an agent draw, with its editor, all in
`features/home/`, ours). The grid in `styles/features/home.css` keeps typing at the center when the project changes. Recent chats and
their menus stay in `ChatList.tsx`. The empty box in `Composer.tsx` recalls a prompt on Arrow Up.

### `apps/ui/src`: the animated background (2026-12-11)

Ported from Sable into `features/backdrop/` (ours) and `styles/features/backdrop.css` (ours).

- `pages/NewDesign.tsx`: `<HomeBackdrop />` first in the New chat page's body, and its import.
  It renders nothing while the background is off. Why: the field sits behind the page's content.
- `Settings.tsx`: an Appearance section (`'appearance'` in `SettingsSection`, its `SECTIONS`
  entry after General with `AppearanceNavIcon`, one render line, the import). Why: the
  background's settings.

### `apps/ui/src`: the limit sentences (2026-12-18)

- `agents.ts`, `AgentsCard.tsx`, `chat/Cards.tsx`: the limit sentences share `limitName` (the chat's
  limit card had its own copy): "codex has reached its 5-hour limit" for the sidebar card and the
  notification, where they said "used up its 5 hours".

### `apps/ui/src`: line comments in Changes (2026-12-10)

Comments on a diff's lines, gathered as the chat's pending review and sent to it as one message
(`features/review/`, ours; styles in `styles/features/review.css`, ours).

- `panel/Changes.tsx`: `Diff` takes the file's name and calls `useLineComments(file)`; each line
  is drawn in a `Fragment` with what goes under it, its number is our button when the line takes
  a comment (else his `span`, unchanged), and a picked line gets `data-picked`; comments whose
  lines are no longer drawn go after the last line. `ChangesPane` draws `ReviewBar` between the
  list and `CommitBox`; its count opens the files the comments are on. Why: the user asked for
  line comments in the diff, as other apps have them. Without a chat on the card nothing
  changes.
- `styles/features/review.css` (ours) styles `.yl-diff__line[data-picked]` (a shade over the
  line) and `.f-review-n` beside his `.yl-diff__n`; his rules are not changed.

### `apps/ui/src`: keep or undo a hunk in Changes (2026-12-18)

Leon's item 7 of 17 December, "Accept or reject single hunks in Changes", answered by the
server's review (`features/review/hunks.tsx`, ours; `styles/features/hunks.css`, ours; the
engine's `engine/chat/review.ts`; the messages in `packages/host-contracts/src/review-extra.ts`).

- `panel/Changes.tsx`: `ChangesPane` reads the chat on the card (`useCurrentChat`, `useSummary`)
  and calls `useHunkReview`, draws `HunkNotes` (what was undone, with Put back, or why nothing
  was) at the top of the pane's body, and hands each `ChangeRow` its file's review. `Diff` draws
  `FileActions` over the diff (also over a binary file's line), keeps each hunk header's own
  `@@` line (`raw` on his `Line`) to find the server's hunk by its numbers, draws `HunkActions`
  at the end of that header line, and folds the lines under a kept hunk until Show. His
  markup, classes and words are unchanged; without a chat on the card, or without the server,
  nothing is drawn.
- `styles/features/hunks.css` (ours) sizes his quiet `.yl-set__btn` to sit in a header line and
  uses his text colours; his rules are not changed.
- Polish (2026-12-18): a disabled Keep, Undo or Put back hides its hover card, as a disabled
  `.yl-set__btn` in the chat does (`chat.css`); it stayed grey while the action ran.

### Plans (2026-12-11; plan mode taken out 2026-12-26)

A plan an agent hands over is a card with Build it and Revise. The chat box could also ask for
one (a Plan row in the Mode menu and `/plan`); the designer had that taken out on 2026-12-26
("remove plan mode"), so no message goes with `plan: true` from here and no chat opens in plan
mode. The server and the contracts keep it: other clients share them. Ours: `chat/plan.ts` (the
card's words), `chat/PlanCard.tsx` (his wrap-up box holding a plan), `styles/features/plan.css`.

- `packages/host-contracts/src/index.ts`: `ChatSetup` is `{…} & ChatSetupExtras` (`plan?`) and
  the text `ChatItem` is `({…} & ChatTextExtras)` (`plan?: 'native' | 'plain'`), both from
  `chat-extra.ts`; the import names them. Why: a turn's plan, and chats of other clients.
- `chat/ChatView.tsx`: a text row with `plan` is a `PlanCard`; `readyPlan`, the newest plan with
  nothing said since, looked for only while the chat is at rest, and `early` says for a plan
  whether it is not that one. Why: the card offers Build it and Revise on the plan to build.
- `chat/commands.ts`: an agent's own `/plan` is hidden. Why: it would start a mode the chat box
  neither shows nor ends.

### A message sent while the agents load (QA round 8, 2026-12-12)

- `Composer.tsx` (bug 3): one import and one call, `useHeldSend` (`features/composer/held.ts`,
  ours), and `send` calls its `hold()` where it used to return when the box can't send yet. In
  a chat the held message waits for the chat's info too, so it goes with the chat's own model.
  Why: for the first seconds after start (until the first full roster is in) Enter did nothing
  and said nothing; now the message goes as soon as its agent is known.

### Remove from sidebar (2026-12-13)

- `ChoiceMenu.tsx` lets an action with a confirmation title use the whole menu for its
  question. `styles/desktop.css` gives the text and buttons the full width of that menu.
  `features/sidebar/ProjectMenu.tsx` uses this for Remove from sidebar so Delete chats is
  out of the way until the user confirms or cancels.

### Plan limit display (2026-12-13)

- `Settings.tsx` adds Used and Remaining to General › Usage. `ProfileMenu.tsx` and the Agents
  section share `features/usage/LimitBar.tsx`. The account picker in `Composer.tsx`, the status
  rings in `OverCards.tsx` and `panel/Info.tsx` use the same choice from
  `features/usage/limitDisplay.ts`. Each account still shows its tightest shared limit.
  Warnings still start at 80% used.

### Computer use (2026-12-11)

An agent can use this computer's screen, mouse and keyboard through TasteCode's own tools
(`computerUse.*` on the server); ours: `packages/host-contracts/src/computer-extra.ts`,
`engine/computer/service.ts`, `features/computer/`, `settings/ComputerUse.tsx` (shown from
`settings/AgentGroups.tsx`, ours).

- `packages/host-contracts/src/index.ts`: imports and re-exports `computer-extra.ts`;
  `| ComputerClientMessage` in `ClientMessage`, `| ComputerHostMessage` in `HostMessage`. Why:
  the window turns computer use on and off and stops it.
- `chat/ChatView.tsx`: `<ComputerRow chat={id} />` (`features/computer/ComputerRow.tsx`, ours)
  between the working row and the goal. Why: while the chat's agent uses the computer, the chat
  says so over its box, with Stop.

### `apps/ui/src`: fixes after QA round 8 (2026-12-12)

- `panel/Browser.tsx` (bug 1, a page that closes itself): the view's `close` and `destroyed`
  events run `closePage()` while that view is still the tab's, so the tab goes back to its start
  page as Close page leaves it, and the next address, chat link or agent page mounts a new view.
  Why: Electron destroys a page that calls `window.close()` but keeps its `<webview>` with the
  last picture, so every later address or Reload went to a page that no longer existed ("Invalid
  guestInstanceId") and the tab was dead until it was closed; Leon chose the start page over the
  last picture (2026-12-13, A2).

### A word for people updating from the classic interface (2026-12-14)

A one-time card for installs that ran 0.5.1 (`features/upgrade/NewLook.tsx`, ours, with its test;
`styles/features/upgrade.css`, ours; it reuses his agents card's classes from `desktop.css`).

- `pages/NewDesign.tsx`: `<NewLook />` in the sidebar above `<AgentsCard />`, and its import.
  It renders nothing on a fresh install. Why: after the update the app looks different and
  nothing said so (w10 gap G-11).

### Account names (2026-12-14)

- `packages/host-contracts/src/index.ts`: `AgentAccount` is `{…} & AgentAccountExtras`
  (`agents-extra.ts`, ours: an optional `label`), and its import. Why: the name a user gave an
  account (0.5.1's "Work", "Ultra2") reaches the window; the engine fills it from
  `accounts.list`, leaving out the server's own "Default" and "Account <n>".
- `agents.ts`: `nameOf` returns the label first. Why: an account is called by its name
  wherever one is named (Settings > Agents rows, the account chip, the limit notes).
- `Settings.tsx` (`AccountRow`): Rename in the row's detail (with the default account's note
  too, for an agent that has further accounts), an inline field over the row as the sidebar's
  rename has (`.f-agentset-rename`, `styles/features/agentset.css`, ours) calling
  `renameAccount`; a named account's e-mail as a note in its detail. Why: there was no way to
  name an account, and the e-mail would otherwise leave the row once a name stands there.

### Changes when git is missing, and starting a repository (2026-12-14)

Ours: `packages/host-contracts/src/changes-extra.ts`; `startRepository` in
`apps/desktop/src/host/panel.ts` (answers `git.init` with `fs.done`).

- `packages/host-contracts/src/index.ts`: imports and re-exports `changes-extra.ts`;
  `git.changes` is `({…} & ChangesExtras)` (`git?: 'missing'`); `| ChangesClientMessage`
  (`git.init`) in `ClientMessage`. Why: without git every folder read as "Not a git repository".
- `apps/desktop/src/host/panel.ts`: `readChanges` adds `git: 'missing'` when git isn't found;
  `apps/desktop/src/host/index.ts`: one `case 'git.init'`.
- `apps/ui/src/host.ts`: `Changes` carries `git?`; new `startRepository(path)`.
- `panel/Changes.tsx`: "Git isn't installed." with the install line (as Settings shows the one
  for gh) when `git` is `'missing'`; the "Not a git repository" empty state gets the action
  "Start a repository here" and shows its error in place of the detail. Why: a folder without git
  had no way to start one from the app (G-03).

### `apps/ui/src`: Settings without Claude Code's own lists (2026-12-14)

- `Settings.tsx` (S07-03): `Connections` and `Skills` render only `McpServers` and `SkillList`
  (ours); his host-backed "MCP servers" and "Skills and commands" groups above them (with
  `ServerRow`, `SkillRow`, `MenuChip`, `NewCard`, `Note`, `SCOPE_NAME`, `serverState`) are
  removed. Why: the host answered them by starting the `claude` on PATH on its default
  configuration (`~/.claude`), whatever agent or account the chats use, so a Codex-only user
  read "Claude Code isn't installed" at the top, and "Add a server" wrote into a configuration
  the chats may not load. The per-agent lists cover each agent and account.
- `Settings.tsx` and `workspace.ts` (2026-12-18): `useFolder` reads `settingsProjectOf`, the
  picked project or, with No folder picked, the first project listed. Why: Skills and
  Connections asked to "Pick a project in the sidebar first", but clicking a sidebar project
  only folds it, and every window that never opened a folder itself starts on No folder.

### `apps/ui/src`: the agents card and the chat box agree (2026-12-14)

- `AgentsCard.tsx` (S01-03): "Connect your agents" shows only while no agent passes
  `canRun` (`models.ts`, the chat box's rule), not while none reads signed in for sure.
  Why: Leon decided the card hides when any chat source can run.

### `apps/ui/src`: a 100 % zoom is kept (2026-12-14)

- `zoom.ts` (S07-10): `zoomTo` keeps every level in `yolren.zoom`, 1 included (it removed
  the key for 1), and `startZoom` opens at `DEFAULT_ZOOM` (110 %) while nothing is kept (was
  1, which the desktop shell then turned into 110 %). The shell no longer sets a zoom on load.
  Why: Leon decided 100 % chosen with Ctrl+0 is kept like any level.

### `apps/ui/src`: opening a chat reads it (2026-12-14)

- `chat/store.ts` (S01-11): `seen()` sends `chat.read` for a chat just opened
  (`setCurrentChat`, or the chat put back at start once the list brings it) without asking
  `document.hasFocus()`; list changes still need the focus. Why: Leon decided opening a chat
  counts as read, as in 0.5.1; a chat opened in an unfocused window stayed new.

### `apps/ui/src`: the Latest pill above the box's note (2026-12-14)

- `chat/ChatView.tsx` and `styles/chat.css`: the Latest pill (`.yl-thread__jump`) gets
  `--yl-note-room` (the reach `useNoteRoom` already measures) and adds it to its `bottom`.
  Why: scrolled up while the box showed a note, the pill sat on the note at 905 and 1003 px.

### `apps/ui/src`: a chat cut by quitting reads Stopped (2026-12-14)

- `packages/host-contracts/src/index.ts`: `ChatSummary.stopped?: boolean`.
- `chats.ts` (S01-09): `ChatStatus` has `stopped`; `listed` gives it to a resting chat
  with `stopped` ahead of the unread mark; Activity lists it under Earlier.
- `ChatList.tsx`: `SAID.stopped = 'Stopped'`; no mark of its own.
  Why: Leon decided a chat whose turn was cut by quitting reads as stopped, the chat page's
  word, and does not come back as new.

### `apps/ui/src`: the Browser's address field (2026-12-14)

- `panel/Browser.tsx` (`submit`): the field is left before the address opens, not after. Why:
  leaving it put back the address of the render before, so after Enter on a typed address that
  opened a new view, the field showed the previous page's address (an agent's, over a page in
  the user's session) until the new view navigated, and for good when its load failed.
- `panel/Browser.tsx` (`shownIn`, S05-16): the address field shows nothing for the empty page an
  agent's new view starts on (`AGENT_BLANK`, in the agent's session) until the shell has loaded
  the agent's address, also on focus, leaving the field and Escape. Why: it flashed
  "about:blank" while the agent's page started. The user's own about:blank still shows.
- `panel/Browser.tsx`, `styles/panel.css` (`.yl-address__box`, `.yl-address__rest`, S05-06): at
  rest, the page's own address is drawn over the (then transparent) field as its host and its
  path; the path is cut at its end, the host never (when even the host doesn't fit, its start goes
  and its end stays). Focused, the field shows the whole address as before. Why: the input cut a
  long host at its end, so "accounts.google.com.example…" could hide the real site; pop-up titles
  already keep the end of the host (apps/desktop browser-popups.ts).
- `panel/Browser.tsx`, `styles/panel.css` (`.yl-address__session`, S05-03): while the page on
  screen runs in the agent's session, the address field starts with the word Agent in
  `--nd-text-2`, outside the input (not editable or selectable with the address), with a tooltip
  and the same words in the field's name and description. Why: since #2878 the user can stay and
  sign in on an agent's page, which the agent can then use, and nothing said whose session it was.

### `apps/ui/src`: Ask first on an agent that can't ask (2026-12-14)

- `Composer.tsx` (S03-09): `composerNote(...)` gets `cantAsk` (from `askLost` in
  `chat/composerNote.ts`, ours), and the note line has one more branch that says
  `cantAsk(runner.name)` (`engine/agents/words.ts`, ours). Why: a chat set to Ask first that
  moved to an agent whose declared modes leave Ask first out showed Auto-approve with no word.

### The server could not start (2026-12-14)

- `Composer.tsx`: `useHeldSend` returns `{ hold, unsent }` and gets `failed` from
  `features/sidebar/server-start.ts` (ours); a note "This message wasn’t sent: … server isn’t
  running." above the box while `unsent`. Why: a message typed while the app's server could not
  start (its port taken) was held silently for good (QA round 10, qa10c bug 5).

### pps/ui/src: focus after New chat opens and Settings closes (2026-12-14)

- pages/NewDesign.tsx (qa10c bug 3): ocusBox skips the box while the first-run sheet is up
  (shownChatBox, pages/focusReturn.ts, ours); the sidebar's New chat, a chat's New chat and
  New project's Done call it too; Settings keeps what opened it and, when it closes, gives the
  focus back to that or to the shown page's chat box (fterSettings, mayMoveFocus).
- Welcome.tsx: onDone, called after Done (New chat puts the focus in its chat box).
  Why: the focus fell to the page body, so the next Tab started at the sidebar's first button.

### `apps/ui/src`: the box's note in a darker grey (2026-12-14)

- `styles/desktop.css`: `.yl-chat__note` is `--nd-text-2` (was `--nd-text-3`). Why: its 13 px
  text had 3.43:1 on white, below WCAG AA's 4.5:1; `--nd-text-2` has about 5.3:1. The git
  error note keeps its red (`.nd .f-git-error`).

### `apps/ui/src`: a chat on an agent this build leaves out (2026-12-14)

- `packages/host-contracts/src/agents-extra.ts`: `AgentsStateExtras.offered?: string[]`.
- `agents.ts` (QA round 10, bug 4): the store keeps `offered` from `agents.state`.
- `Composer.tsx`: `composerNote(...)` gets `notInBuild` (from `notInBuild` in
  `chat/ownModel.ts`, ours, which also keeps such a chat's own agent and model in the chips),
  and the note line has one more branch that says `notInBuildNote(name)`
  (`engine/agents/words.ts`, ours). Why: an OpenCode chat in the release edition said "Claude
  Code doesn't list Opus 5.5 now" under an Opus 5.5 chip.

### `apps/ui/src`: the box says when no agent is set up (2026-12-14)

- `Composer.tsx` (QA round 10, bug 2): `composerNote(...)` gets `noAgent` (the full roster is
  in and no agent that can run lists a model, `usable`), and the note line has one more branch that says `NO_AGENT`
  (`engine/agents/words.ts`, ours). Why: with no agent installed, Enter on New chat did nothing
  and said nothing.

### `apps/ui/src`: the chat box's foot at a narrow width (2026-12-14)

- `styles/desktop.css` (QA round 10, qa10a bug 2): the tray's groups and chips shrink (the
  folder chip first, by a large weight), each chip down to its icon (`min-width: 33px`), their
  words cut with an ellipsis and laid out as a block at rest; `.yl-chat__model` gets a
  `max-width` that keeps it out of send's column, and the model's name gives way inside it.
  Why: at a 900-905 px window the folder name ran into Local and the effort chip into Send.
- `Composer.tsx` (same): the project chip's `title` is the chat's folder or the project's name
  (was the chat's folder only); the branch and place chips get a `title` with their word.
- `styles/desktop.css` (QA round 10, recheck 2): a tray chip wraps, so a word with less room
  than about four letters drops to a cut-off second line (icon alone); the model and effort
  buttons do the same with their chevron first in the flow and drawn last (`row-reverse`), the
  effort giving way first; below a 300 px box the model's line takes the whole row
  (`margin-right: 0`, `max-width: 100%`) and the row gets 3 px more at its foot so the line
  ends above Send. Why: at a 900 px window with the right panel the model read "Op…".
- `styles/chat.css` (same): the head's title keeps about four letters
  (`min-width: calc-size(...)`); its folder and branch chips give way first and wrap their
  name out the same way, leaving the icon. Why: the head read "Live tu…" and "al…".

### `apps/ui/src`: two unnamed accounts on one plan (2026-12-14)

- `agents.ts` (QA round 10, qa10b bug 2): `nameOf` numbers the second and later accounts of
  one agent that would read alike without a label or an address ("Max", "Max 2"), in the
  order of the agent's accounts. Why: two such accounts both read "Max".
- `Settings.tsx` (same): the rename field's placeholder asks `nameOf` (label left out) instead
  of its own `email ?? plan ?? agent name`, so one place decides the name.

### `apps/ui/src`: a new project made without git says so (2026-12-14)

- `packages/host-contracts/src/index.ts`: `project.made` gets `note?: string`.
- `connect.ts`: `createProject` passes the host's `note` on (`Made.note`).
- `NewProject.tsx`: a `note` state; a project made with a note stays in the sheet with the note
  in the error row (`data-note`), the button reads Done and closes it, the kind chip is off.
- `styles/desktop.css`: `.yl-np__error[data-note]` in `--nd-text-2`. Why: with Set up git on a
  computer without git the folder was made as a plain one and nothing said so (gaps G-03); the
  host (`apps/desktop/src/host/projects.ts`, ours) now returns "Git isn’t installed, so
  <folder> was made without a repository."

### The designer's dark mode (yolren `551b32f`, 2026-12-17)

His repository `itsluneri/yolren` carries his history under other SHAs: `14aa60ec5` here has the
same tree as yolren's `af9d962` (and `1df529d`). His push imported here is `551b32f` "Dark mode,
the profile page and the Liquid Glass icon" (head `9898674`, his PR #14), applied as the change
`1a6e64e..9898674`. The interface's files were merged three ways (`git merge-file`, his
`1a6e64e` as the base); the three style sheets were ported rule by rule, keyed by selector,
because many of our rules sit elsewhere in the file than in his `1a6e64e` (his change to a rule
was applied where the rule is here; 25 changed rules belong to his unfinished pushes below and
have no counterpart here). Taken: `theme.ts` (new), the Appearance choice in General, the
palette's Dark or Light appearance, his colour roles and their dark values, every literal he
turned into a role, the terminal's dark set, the editor's `light-dark()` colours, the
`DesktopBridge.theme` contract line and, in the desktop shell, what `app:theme` does.

- `index.html`: his inline start script is `public/theme-start.js` (ours), loaded by a plain
  `<script src>` after the policy. Why: the page's Content-Security-Policy has
  `script-src 'self'` and would block an inline script.
- `Settings.tsx`: our backdrop page is imported as `Backdrop` (`Appearance as Backdrop`), so his
  new `Appearance` (the theme choice, first in General) keeps its name; `import { WINDOWS }`
  from `./system` (his line also names `SHOW_IN` and `TRASH`, which this file does not use).
- `pages/NewDesign.tsx`: his palette item `appearance` and its imports; his Profile parts are
  listed under "The designer's profile page" below.
- `styles/desktop.css`: his roles block, `:root[data-theme='dark']`, the theme-swap and
  view-transition rules at the top as in his file; his dark `.nd.nd` block after
  `:root[data-theme='light'] .nd`; his `.yl-look*` rules after `.yl-set__state-text`. Our own
  rules in his files (`.yl-seg__pill`, `.yl-set__form …`, `.yl-md__copy`) use his roles for the
  literals he gave roles (`#fff` → `--yl-paper`, `rgb(0 0 0 / N%)` rings → `rgb(var(--yl-fg) /
N%)`). `.yl-view img` keeps its white ground (a picture's).
- `apps/desktop` (ours, his `main/index.ts` and `preload/index.ts` carried over by step 6):
  `luneri-channels.ts` `theme`, `luneri-bridge.ts` `theme(source)`, `luneri-ipc.ts`
  `parseLuneriTheme` and the handler, `luneri-window.ts` `luneriBackground(dark)` (his
  `groundColour`: `#090909` or `#f3f4f6`), `main.ts` `applyLuneriTheme` (his `themeSource`
  switch, also kept in `interface-theme.json` so a window opens in the chosen colour; his shell
  starts on `system` every launch) and a `nativeTheme` `updated` listener that recolours the
  interface's windows. The interface's windows no longer force `themeSource = 'light'`.
- Our own style sheets (`styles/features/*.css`) and `features/backdrop/DitherField.tsx`: the
  same literals on his roles, and the background field's ground follows the shown theme.

### The designer's @ mentions of files (yolren `9898674`, 2026-12-17, draft)

His @ mentions came from the same push (`MentionMenu.tsx`, the `mention` attachment in
`message.ts`, `useFiles`/`filesFor` in `panel/QuickOpen.tsx`, the box's part in `Composer.tsx`).
`MentionMenu.tsx` is his file unchanged under a header comment; his `.yl-mention__list` rule
went into `styles/desktop.css` before `.yl-dd__me`, where his file has it.

- `message.ts`: his `mention` attachment, `mentionFor` and the chip's `mention` branch, plus
  `mentionWords` and `mentionTyped` (ours): the words a mention goes as and his `@` trigger as
  functions, so the box, the draft and the tests share them. The chip also carries
  `data-words`. Why: his engine sends a mention as a `file` part with `mention: true` (a field
  in his contracts that ours do not have) and his host writes it into the agent's words as the
  path in the project; here the window writes the same words itself, so nothing in
  `packages/contracts` changes and every agent reads it the same way.
- `chat/outgoing.ts`: a mention goes as those words, run on with the text around it (his
  `outgoing` pushed a `file` part).
- 2026-12-18 (`fix/mention-sends-path`): `mentionWords` writes `@` before the path, and
  `@"path"` instead of backticks when the path holds a space. Why: a real Claude Code agent
  got a file at the top of the folder as the bare word `numbers.txt` and did not take it for
  a file; `@path` is the reference Claude Code's own box writes. The chip is unchanged.
- `panel/QuickOpen.tsx`: his `readFiles`, `useFiles`, `filesFor`, `Found` and `Marked` exports;
  `readFiles` also forgets a read that failed, so the next @ asks again.
- `Composer.tsx`: his mention state, keys, `putMention` and sheet. The folder is our `cwd`
  (his `root`), `found` is memoised on the list and what is typed, and his chip placing
  (`setIn`) is ours split out of `attach`. A typed `@` that the + menu's MCP servers row put in
  lists servers, not files (`extras.serving()`).
- `ResourceMenu.tsx` (ours): a typed `@` no longer lists MCP servers; only the + menu's MCP
  servers row does. Why: his `@` is the file sheet.
- `features/drafts/kept.ts` (ours): a kept draft writes a mention as its words (`wordsOfBox`).
- Not taken: his transcript's `FileChip` for a mention (it needs the `mention` field on the
  shown message); a sent mention shows as its path in the words.

### `apps/ui/src`: a skipped theme transition (2026-12-17)

- `theme.ts` (his, new in `551b32f`): `paint` keeps the view transition it starts, catches the
  rejection of its `ready` and ends the swap with `finished.then(done, done)` instead of
  `finished.finally(done)`. Why: switching the theme again within about a second and a half
  makes Chromium skip the running transition, which rejects `ready` with "AbortError: Transition
  was skipped"; nothing handled it, so every quick second switch left an uncaught error in the
  window's console. The look and its timing are unchanged.

### The product's logo at the top left, and the app icon's small sizes (2026-12-17)

Leon, after the first install of the build with the designer's icon: the app's top left showed
the designer's own picture instead of the product's logo, and the taskbar icon was not clean
along its top and bottom.

- `assets/logo.png` (his profile picture, 1000 px): replaced by the product's logo, a 256 px
  square made of his icon's background (`Yolren.icon/Assets/background.png`) with his icon
  (`apps/desktop/assets/icon.png`) on it, without the light on the icon's outer edge. It is the
  picture beside the product's name in the sidebar's top left (`.nd-workspace__avatar`) and in
  the profile menu (`.yl-dd__avatar`); no code changed. A later push of his that touches this
  file must not bring the portrait back.
- `apps/desktop/assets/tastecode-app-icon.ico` (his `apps/desktop/assets/icon.ico`): the frames
  of 16 to 64 px are his frames with one change, the outermost ring of pixels takes the colour of
  the pixel next to it on the inside (alpha untouched). The frames of 96, 128 and 256 px and
  `tastecode-app-icon.png` are byte for byte his. Why: his icon carries a light on its outer
  edge that reads as glass at 256 px and as a hard bright line along the top and bottom at the
  taskbar's size.

### `apps/ui/src`: offering the sessions already on the computer (2026-12-18)

Leon's item 6 of 17 December: offer the Claude Code and Codex sessions already on the machine
on first start. Ours: `features/imports/` (the store and the sidebar card, with its test),
`settings/ImportChats.tsx` (with its test), `engine/imports/` (answers `imports.*` from the
server's `chatImport.*`), `packages/host-contracts/src/imports-extra.ts`.

- The first-start step and Settings also offer the entire T3 Code workspace. The separate
  action includes archived chats, pins and projects with no chats. It leaves individual
  selection and other sources alone.
- `pages/NewDesign.tsx`: `<ImportOffer />` in the sidebar after `<NewLook />`, and its import.
  It renders nothing except on a first start with sessions to offer. Why: the offer is drawn as
  his agents card is, at the same place.
- `Settings.tsx`: an Import chats section (`'import'` in `SettingsSection`, its `SECTIONS` entry
  after Agents with `ImportNavIcon`, only with the engine; one render line; the import). Why:
  the place the offer leads to, and the way back to it later.

### `apps/ui/src`: Settings fixes (2026-12-18, settings/1218)

- `Settings.tsx` (`AccountRow`): no Sign in or Use while the account's sign-in is still being
  checked (`signedIn === null` without a problem). Why: both acted on a state not known yet.
- `Settings.tsx` (`Agents`): reads the limits once as the page opens when a signed-in account on
  a plan shows none (`limitsUnread`, engine). Why: Claude Code's limits are read only for a view
  that shows them, so the page said "Its limits haven't been read yet" until refreshed.
- `Settings.tsx` (`General`): Send a test names the bottom right on Windows. Why: Windows shows
  its notifications there.
- `pages/NewDesign.tsx` (`openSettings`): opened anew without a section, Settings starts on
  General (`settingsSectionFor`, engine). Why: it reopened on the section another place last
  asked for. And the Ctrl+Alt keys skip a press that types a character (`typesCharacter`). Why:
  AltGr+E (€) hid the chat on Windows.
- `GitHubSignIn.tsx` and `connect.ts`: the sign-in under way lives in `connect.ts`
  (`startGitHubSignIn`, `cancelGitHubSignIn`, `useGitHubSignIn`), not in the button. Why:
  unmounting the button (leaving Settings, its section or its tab) cancelled the sign-in.

### The designer's profile page (yolren `551b32f`, 2026-12-17)

His page as he built it, on this app's data: the name and picture kept by the desktop shell, the
figures counted by the server over its own chats. What his page shows that the server cannot
count is left out (see "Not imported"). Imported files:

- `PictureCrop.tsx`: byte-identical to his.
- `Profile.tsx` (edited): `AGENT_LOGO[agent.id]` is `logoFor(agent)`; `modelLook` finds the
  model by id in the agents' own model lists (else shows the id, as his did); the Totals tiles
  are Chats, Turns, Tokens and Since (his Time worked, At API prices, Files changed and Pull
  requests are left out) and the note keeps its first sentence; no Share button and no Share
  section; "Yolren" reads `PRODUCT_NAME` (three sentences); `hours`, `MONEY` and
  `SHARE_WEEKS` went with the figures and the card that used them. Why: the server's store
  holds no time worked, prices, changed files or pull requests, and his Share does nothing.
- `me.ts` (edited): `readStats()` asks the engine (`host.engine`) and answers null where there
  is no server or it failed, instead of his `profile-demo.ts` figures; `shownName` falls back
  to `PRODUCT_NAME`. Why: no example figures outside his demo; the product's name.
- `ProfileMenu.tsx`: his `me` row (picture and name, opens the page) and his Profile row,
  `onProfile`; the name is `shownName(me)` (was `PRODUCT_NAME`).
- `pages/NewDesign.tsx`: his lazy `Profile`, `openProfile`, the profile tab closing back to
  the tab before it, the page's render, the sidebar's picture and name from `useMe()`; not his
  palette item. `PageTabs.tsx`: unchanged; the tab is a page kind in `pageKinds.tsx` (ours:
  `PROFILE`, his `yl-ptab__face` picture as the tab's icon, not kept mounted, like Settings).
- `icons.tsx`: his `ProfileIcon`. `host.ts`: `profile.watch` is sent again after a host
  restart (his `WATCHES`).
- `styles/desktop.css`: his rules from `.yl-dd__me .yl-dd__name` to the end of his file
  (`.yl-ptab__face`, `.yl-prof*`, `.yl-heat*`, `.yl-crop*`, their reduced-motion rules),
  appended at the end, without the Share rules.
- `packages/host-contracts/src/profile-extra.ts` (ours): his `Profile` and the
  `profile.watch`, `profile.save`, `profile.state` and `profile.stats` messages; `ProfileStats`
  has only the figures the server counts, and `profile.stats` may carry an `error`.
- `apps/desktop/src/host/profile.ts` (his, rewritten): kept in the app's data folder
  (`HARNESS_HOST_DATA_DIR`, set by `main.ts` to the shell's data folder; on Windows
  `%APPDATA%TasteCodeprofile.json`), never `~/.yolren`; the picture must be a PNG, JPEG or
  WebP data URL of at most 600 000 characters whose bytes start like that kind of picture;
  every window the host serves hears a change. `host/index.ts`: the `profile.watch` and
  `profile.save` cases.
- `apps/ui/src/engine/profile/service.ts` (ours): `profile.stats` from the server's
  `profile.stats` (days in the window's time zone; sources and accounts named as `Agent.id` and
  `AgentAccount.id`).

### The limit card's ways forward (yolren `9898674`, 2026-12-17)

From his `chat/Cards.tsx` (`LimitCard`), `chat/resume.ts`, `ResetButton.tsx`, `icons.tsx`
(`LimitIcon`), `agents.ts` (`spendReset`, `isOut`, `resetsLeft`), the `.yl-reset` rules of
`styles/desktop.css`, and in his contracts `agents.reset` with `AgentAccount.resets` and
`resetting` (added to `packages/host-contracts` as optional fields and one message). His host's
`spendReset` is the engine's `agents.reset` (`engine/agents/service.ts`), which asks the
server's `usage.consumeReset`; the count comes from the limit row that declares it can be spent
(`action: 'consume-reset'`). His words and layout are kept. Ours, for Leon's rule that no
account is ever switched by itself:

- `chat/resume.ts`: an armed turn also remembers its agent, account and setup; `decide` (pure,
  clock as input) sends it once on that account or drops it; it goes out from the main window
  (`chat/resumeWatch.ts`), not from the card, so it does not need the chat on screen; a Web Lock
  and a fresh read of the storage make it go once across windows. An arming whose time passed
  while the app was closed is dropped and the card asks (his card sends it late).
- `ResetButton.tsx`: a confirming click before a reset is spent (his spends on the first click),
  and one spend per account a minute across windows.
- `chat/items.tsx`: the server marks no turn as stopped at a limit, so the newest failed turn
  whose account is full by the readings gets the card.
- `chat/store.ts`: sending, stopping, deleting or moving the chat drops its armed turn.

### `apps/ui/src`: the top row's height (2026-12-18)

Leon, 17 Dec: the top of the window has no spacing. His row is 40 px (`--nd-head-h` in
`desktop.css`, the same in yolren `9898674`), which puts the sidebar's buttons, the tabs and
the window buttons 6 px under the window's upper edge.

- `styles/panel.css`: `.yl-on`, `.yl-ptab` and the strip's `+` / more button take their top
  offset from `--nd-tab-top` (half the row less half a 28 px pill; 6 px in a 40 px row) instead
  of a literal 6 px, and the side chat window's header (`.yl-sidewin > .yl-pane__head`) is
  `--nd-head-h` high instead of 40 px. Same pixels at 40 px.
- `styles/desktop.css`: `--nd-head-h` is 44 px (was 40), `--nd-tab-top` added beside it. Every
  part of the row stays on its middle line; the tabs still rise into the card. Two other
  heights were built for Leon to choose from: 40 px (his, unchanged) and 48 px (the lab's own
  value in `new-design.css`). `apps/desktop/src/luneri-window.ts` moves the macOS traffic
  lights with the row (`LUNERI_HEAD_HEIGHT`).

### Scheduled chats (2026-12-18)

Leon's item 8 of the last-day plan: a chat that starts by itself at a set time.

- `Settings.tsx`: a `schedules` section between Skills and Browser (`SettingsSection`,
  `SECTIONS` with `HistoryIcon`, and the section's line in the content). The section itself is
  ours (`settings/Schedules.tsx`, `features/schedules/schedules.ts`), built from his sheets,
  rows, forms, `Segments`, `Field` and the chat box's `ModelPicker`.
- `packages/host-contracts`: `schedules-extra.ts` (ours) and its two lines in `index.ts`.
- `engine/chat/service.ts` (ours): `serverSetup`, so a schedule's setup reaches the server as a
  new chat's does; `engine/schedules/service.ts` (ours) answers `schedules.*`.
- A project's menu (`features/sidebar/ProjectMenu.tsx`, ours) has Schedules…, which opens that
  section with the project's schedules alone. The narrow-form rules are ours too
  (`styles/features/schedules.css`, `f-sched-*`); none of his rules changed.

### Ship in the foot of Changes (2026-12-18)

None of his files changed. Ship (commit, push and open the pull request in one go) lives in
the foot of Changes, which is ours: `panel/Commit.tsx` (a Ship button beside Commit), the form
`panel/Ship.tsx`, the chain `features/commit/ship.ts` and its rules in
`styles/features/commit.css` (`f-ship-*`), all ours. The window message `repo.branch` and
`RepoState.defaultBranch` are in `packages/host-contracts/src/git-extra.ts` (ours).

### `apps/ui/src`: notes on the page in the Browser (2026-12-18)

Leon's item 4 of 17 December ("click an element in the preview, write a note, and the agent gets
it with a picture"). The mode itself is ours (`features/browser/PageNotes.tsx`, `notes.ts`).

- `panel/Browser.tsx`: one more tool in the toolbar, Notes on the page (`PencilIcon`, in the same
  folding slot as Open in a tab and Close page, shown while a page is up and answering); the
  notes' bar (`NotesBar`) under the agent's bar; the notes' layer over the page; `endNotes`
  called when an address is opened, the page is closed, navigates to another document, fails
  or crashes; `BrowserTab` gains `chat`, the chat a tab's notes go to. Why: the notes are about
  one page and go into one chat's box.
- `pages/NewDesign.tsx`: a Browser tab is given `chat: lastChat`, the chat of the card tab last
  in front. Why: a top Browser tab belongs to no chat of its own.
- `panel/Browser.tsx` (Leon's item 5, Critique): one more tool after Notes on the page, Critique
  (`ReviewIcon`, same folding slot), which puts the visible page's picture and a request naming
  the bundled taste skill into the same chat box (`features/browser/critique.ts`, ours); for a
  chat whose agent takes no pictures its label and the notes' bar say so instead.

### `apps/ui/src`: no 0 tokens beside a cost in Chat info (2026-12-18)

- `panel/Info.tsx` (D3 of the first real-agent run): Tokens in and Tokens out read through
  `usedTokens`, which gives a dash, as Worked does, while no turn has reported a count. Why: a
  stopped or steered Claude Code turn reports its cost and no counts, and Used read "0" beside
  the cost. (The approvals' and the Browser rows' words of the same pull request are in the
  engine, `engine/chat/items.ts`, `mirror.ts`, `waiting.ts`, `words.ts`, all ours.)

### `apps/ui/src`: Settings that did not work (2026-12-18, settings2)

Leon, 17 Dec: "think through every thing in the settings make it work". The new parts are ours
(`settings/SignInScreen.tsx`, `settings/Looking.tsx`, `settings/escape.ts`).

- `Settings.tsx`: an account whose agent signs in through its own CLI shows that terminal under
  its row while it runs (`SignInScreen`, loaded only then); Escape closes an open Remove
  confirmation or form before Settings (`closeInnermost`); Remove's sentence says the folder and
  sign-in stay on the computer (it said "and its settings"); Agents says why the agents never
  come when the server isn't reached (`Looking`) instead of "Looking for your agents…" for good.
  Why: each said or did something untrue.
- `Terminal.tsx`: `THEMES` and the font are exported for the sign-in terminal. Same look.
- `agents.ts`: `typeSignIn` and `sizeSignIn` send keys and size to that terminal.

### `apps/ui/src`: the app leaves you where you were (2026-12-18, stay)

Leon, 18 Dec: "if you leave settings for a moment it doesnt switch to another tab". The scroll
place is ours (`settings/place.ts`).

- `Settings.tsx`: `onSection` tells the shell the section the user picks; drawn afresh, it is put
  back where it was scrolled (`putBack`, until the rows are there or the user scrolls). Why: its
  tab's page is not kept while another is up, so coming back showed another section at its top.
- `pages/NewDesign.tsx`: `settingsAt` keeps the section Settings shows (it held only the last one
  asked for); Ctrl+, and the profile menu no longer start on General; the limit card's Accounts
  opens Agents. Why: the same.
- `ProfileMenu.tsx`: Connect your agents opens Agents. Why: it opened whatever was last shown.

### `apps/ui/src`: All chats makes only the rows near the view (2026-12-18)

- `ChatList.tsx` (qa2 F10): Organize › All chats draws its one flat list through `WindowedRows`
  (ours): only the rows near the sidebar's visible part are made, a spacer keeps the place of the
  others, and the focused, dragged, renamed and menu rows are always made. `moving()` adds the
  places of the rows not made to the FLIP snapshot. Why: with 2,000 chats the list made 2,001
  rows, took about 2 s to appear and froze the window for about 5 s on the way back to Projects.
  Same rows, order, keys and look.

### `apps/ui/src`: the focus after Ctrl+W (2026-12-18)

- `pages/NewDesign.tsx` (qa2 F6): Ctrl+W and the palette's Close tab go through `closeShown`,
  which gives the tab that comes to the front the focus (`shownField`, `pages/focusReturn.ts`,
  ours: its chat box, else its Browser's address field; a Terminal takes it itself). Why: the
  focus fell to `<body>` and what was typed next went nowhere.

### `apps/ui/src`: a Terminal kept the tab keys (2026-12-18, fix4)

- `Terminal.tsx`: `leftToApp` and xterm's `attachCustomKeyEventHandler` leave Ctrl+Tab,
  Ctrl+Shift+Tab and Ctrl+1-9 to the window, so they switch tabs from a Terminal tab or pane.
  Why: xterm took every key it knows for the shell, and a keyboard user could not leave a
  Terminal tab (QA w15-qa2 F1).
- `Settings.tsx` (Keyboard shortcuts): Search, the sidebar, the right panel, Hide the chat, New
  tab and Close tab say "(not in a Terminal)" on Windows and Linux. Why: the list said
  "Everywhere", and a Terminal's shell takes those Ctrl keys.

### `apps/ui/src`: a signed-out agent's failed turn (2026-12-18, fix4)

- `chat/items.tsx` (`Turn`): a failed last turn whose account reads signed out
  (`useAccountSignedOut`) shows Accounts beside Try again, opening Settings › Agents as the limit
  card's Accounts does (the engine, ours, reads that account's sign-in again when a turn of it
  fails). Why: the turn said "Please run /login" and offered only Try again (QA w15-qa2 F2).
- `agents.ts`: `useAccountSignedOut` for that.

### `apps/ui/src`: a picture as the New chat background (2026-12-18)

- `host.ts`: `background.watch` is sent again after a host restart, as `profile.watch` is. The
  picture itself (`features/backdrop/picture.ts`, `PictureBackdrop.tsx`), its Settings section and
  `apps/desktop/src/host/background.ts` are ours.

### `apps/ui/src`: a chat's own checkout, and a project folder that is gone (2026-12-18, folders)

- `panel/parts.tsx` (`useFolder`): a chat's folder is `chatFolder(summary)` (`chat/folder.ts`,
  ours): its own checkout (`ChatSummary.checkout`) before its project folder; `display` names the
  checkout; `gone` says the folder is a project folder the server lists as gone. Why: a chat in a
  private worktree showed the project folder in Changes, Files and the terminal.
- `chat/ChatView.tsx`: `FilesRoot` is `chatFolder(summary)`, so links to files resolve in the
  checkout. `panel/Commit.tsx` (ours) matches its chat by the same folder.
- `Composer.tsx`: @ mentions, commands and skills read the chat's checkout; the project chip's
  tooltip names it; a project whose folder is gone gets the note `folder-gone`
  (`chat/composerNote.ts`, `goneFolderNote`: the server's own sentence) before a send.
- `panel/Changes.tsx`: a gone project folder says "This folder is gone" instead of "Not a git
  repository".
- `ChatList.tsx`: a gone project's name says so on hover (`title`); no new look on the row.
- `workspace.ts`: New chat and Ctrl+T move off a project whose folder is gone, as off a removed
  one.

### `apps/ui/src`: the box with no agent signed in points at Settings (2026-12-18, firstrun)

- `Composer.tsx`: `noAgent` is computed once before `composerNote(...)` and also handed to
  `cantRun(...)` (`engine/agents/words.ts`, ours) as `alone`. Why: on a first start with every
  agent signed out the note said "… which you're not signed in to. Pick another model to send."
  while the model picker had no model to pick; with `alone` it says where to sign in instead.

### `apps/ui/src`: search across Settings (2026-12-18, search)

- `Settings.tsx` (`Settings`): `SettingsSearch` (`settings/SettingsSearch.tsx`, ours) sits in the
  title row between the title and Done; the list of section ids is now `SETTINGS_SECTION_IDS`
  (the type is derived from it, so a test can see every page). Why: search across every
  section (gap 74).
- `styles/desktop.css`: `.yl-set__find`, `.yl-set__search`, `.yl-set__found`, `.yl-set__group`
  and `[data-found]`, built from the existing tokens (`--yl-card-line`, `--yl-menu-tray`,
  `--yl-menu-hover`, the nav row's focus ring).

### `apps/ui/src`: the window's keys from inside a Browser page (2026-12-18, keys2)

- `Settings.tsx` (Keyboard shortcuts): the "Everywhere", "Tabs" and "Right panel" rows come from
  `appKeys.ts` (ours), which holds each row with its key presses and whether a Browser page gives
  it up (`fromPages`: only the tab keys and Settings). Same rows, same words.
- `RightPanel.tsx`: `panelTools()` also gives each tool's press (`chord`). `onPick` is a tool the
  person picked there: an empty Browser's address takes the typing (`pickTool`, `pages/NewDesign.tsx`).
- `pages/NewDesign.tsx`: one effect hands those presses to the desktop shell
  (`windowKeysFromPages`, `features/browser/shell.ts`). Why: a focused Browser page took every
  key, so Ctrl+Tab, Ctrl+1-9, Ctrl+T, Ctrl+W and Ctrl+, did nothing there.

### Settings tab (2026-12-13)

- `pages/NewDesign.tsx` keeps Settings in a React Activity so a tab switch preserves the
  selected section and drafts and pauses its listeners while hidden (`pageKinds.tsx`: the
  Settings kind stays mounted). `Settings.tsx` restores the scroll position when the same
  section returns, from `settings/place.ts`. `pages/NewDesign.test.tsx` covers switching tabs,
  Escape and opening a specific section with a shortcut.

### Tabs' close button, left or right (2026-12-24)

- `Settings.tsx` adds Tabs › Close button (Left or Right, Right by default) to General.
  `features/tabs/closeSide.ts` (ours) keeps it and marks the root `data-tab-close="left"`;
  `main.tsx` starts it before anything is drawn. The rules are in `styles/features/tab-pages.css`
  (ours) and cover the window's tabs, the right panel's and the terminals', so `PageTabs.tsx`,
  `RightPanel.tsx`, `panel/Terminal.tsx` and `panel.css` are unchanged. Active and inactive page
  tabs have the same padding. With Left selected, the icon and label move 18 px together only
  when the close button appears on hover. Terminal tabs keep their own fixed spacing.

### Sidebar chat visibility (2026-12-13)

- `chats.ts` keeps the unread flag even when a chat shows an error. `foldChats` groups adjacent
  quiet chats beyond the first rows. `ChatList.tsx` folds those groups in place so running,
  waiting, unread and selected chats stay visible and Show more preserves the sort order.

### Chat focus (2026-12-13)

- `pages/NewDesign.tsx` passes the active tab to `chat/ChatView.tsx` and the New chat box.
  `Composer.tsx` focuses the field after restoring the draft, except when Find is open or the
  chat is hidden. If the tab is still hidden during the switch, it tries once on the next frame.

### `apps/ui/src`: speed pass (perf, 2026-12-18)

Files already counted above. Nothing is drawn differently.

- `chat/ChatView.tsx`: `Stuck` keeps its own start time (it is told `pulse` and the steps the
  agent waits for, and counts from their last change) and is mounted only while the chat runs (`quietSince` and its effect are gone); the follower sets `away` only when it
  changes (`awayNow`); the chat box's fork turn is worked out while rendering (`forkLast`), so
  `onCommand` no longer reads `data.items`. Why: with every streamed batch the chat drew three
  times and the chat box with about 14 of its children once; now the chat draws once and the box
  not at all, and an idle chat runs no 5-second timer.
- `Composer.tsx`: the two lines that read and clear the module variable `sentFrom` moved out of
  the layout effect into `takeSentFrom()`, the same statements in the same order. Why: a module
  variable reassigned inside the effect made the React Compiler skip the whole component (since
  #2775); typing rendered 25% more.
- `panel/QuickOpen.tsx`: `shownKey` moved above the ResizeObserver effect; with nothing typed,
  only the paths no deeper than the 50th shallowest are sorted (`shallowest()`). Why: with the
  hook between them the compiler cached nothing from the query to `shownKey`, so each arrow key
  sorted every file again (35-49 ms at 20,000 files, now about 3 ms); the shorter sort gives the
  same list. Its test is in `panel/QuickOpen.test.ts` (ours).

### `apps/ui/src`: another agent checks a turn's changes (2026-12-22, w27)

- `chat/Check.tsx` with `styles/features/check.css` (ours): the button on a turn's line, its
  menu of agents and the card under the turn. `chat/items.tsx`: `Act` takes `menu` (the button
  a menu hangs from) and hands its click on; `Turn` takes `checks`, drawn after its line.
  `chat/ChatView.tsx`: a turn's `more` is `flow.turn(...)` and it gets `checks`; `say` marks
  what a check found as another agent's words (`passedOn` on a `ChatPart`).
- `agents.ts`: `useAgentsSay`, a yes or no about the agents, for rows that draw only when it
  changes.

### `apps/ui/src`: working until a command passes (2026-12-22, w27)

- `chat/Until.tsx` with `styles/features/until.css` (ours): `/until` and its card over the box,
  drawn as his goal card. `OverCards.tsx`: `Close` is exported. `chat/ChatView.tsx`: the card
  under the goal's. `chat/commands.ts`: `/until` in `OWN`. `Composer.tsx`: one branch in
  `runOwn`.

### `apps/ui/src`: the project's scripts (2026-12-22, w27)

- `panel/scripts.ts` (ours): the folder's scripts, and the one the palette asks a terminal for.
- `panel/Terminal.tsx`: Run in the head with its menu, a terminal that runs a script and is
  named after it, Stop and Run again. `Terminal.tsx`: `id` and `run`. `panel/parts.tsx`: `Tool`
  takes `ref` and `menu`. `icons.tsx`: `PlayIcon`.
- `Palette.tsx`: `quiet` items come only once you type. `pages/NewDesign.tsx`: "Run <script>"
  among its actions.

### `apps/ui/src`: themes people write themselves (2026-12-22, themes)

A theme's sheet (`@harness/themes`, ours; `features/themes`, ours) sets the `--yl-*` and `--nd-*`
tokens. A colour a rule wrote out is now `var(--th-<name>, <his value>)`; without a theme nothing
sets a `--th-*` name, so every value is still his (`features/themes/syntax-look.test.ts`). A new
fixed colour of his gets the same treatment.

- `styles/desktop.css`, `chat.css`, `panel.css`, `effort.css`: fills, lines, hovers, knobs, picture
  grounds, the main surface's 24px corner and the prompt bar's edge and tray. Solid buttons and
  switches that stood on `--nd-text` and `--yl-on-ink` ask for `--th-action`, `--th-on-action` and
  `--th-action-hover` first; the send button does not.
- `Terminal.tsx`: `terminalLook` gives the engine a theme's colours and code font, `followLook` keeps
  an open terminal in them. `settings/SignInScreen.tsx` uses both.
- `chat/Mermaid.tsx`, `chat/mermaid-engine.ts`: a drawing is kept by look and theme.
- `panel/CodeEditor.tsx`: the highlight colours ask for `--th-code-*` first.
- `theme.ts`: `onLookChoice` and `repaintLook`, for whoever draws by hand. `main.tsx`:
  `startThemes()` after `startTheme()`. `public/theme-start.js` puts the kept sheet on the page.
- `chat/items.tsx`: the Undo row names a theme when that is what an agent changed.

### `apps/ui/src`: small comforts (2026-12-22)

- `chat/items.tsx`: `Question` takes `keys` (a ref `Waiting.tsx`, ours, answers it through from
  the keyboard); `ToolRow` ends in `ServedPage` (`chat/ServedPage.tsx`, ours) where the command
  serves a page on this computer. `styles/chat.css`: `.yl-tl__page` and the two rules that put it
  beside the row, since a button can't stand inside the row's own. Of several questions answered
  from the keyboard, the one the digits go to stands out (`aria-current`, one rule in
  `styles/chat.css`), and one that takes several answers keeps them until A. Why: requests are
  answered without the mouse, and a dev server's address is one click away.
- `Composer.tsx`: `canSteer` and the words of `chat/whileWorking.ts` (ours) in the empty box and
  in the send button's title while the agent works; saved prompts among the commands of the
  slash menu (`features/prompts/prompts.ts`, ours), put into the box instead of sent. The box and
  its button look as before. `chat/ChatView.tsx` passes `canSteer`.
- `SlashMenu.tsx`: whose a saved prompt is, that Enter puts it into the box, and that it is found
  by its name alone (a word of its text would match a path like "/api"). `chat/commands.ts`: the
  saved prompts after his own commands.
- `ChatList.tsx`: a row reads its chat after the pointer has rested on it (`features/sidebar/rest.ts`,
  ours), and its menu has Mute (`features/sidebar/muted.ts`, ours) with `BellIcon`.
- `chat/store.ts`: reads a chat ahead (`readAhead`), and its notifications say what was asked or
  answered, stay quiet for a muted chat and for a turn the agent began itself that changed
  nothing. `pages/NewDesign.tsx` lets go of the chats read ahead when the server keeps stopping,
  and of the chat a start leaves out (`leaveChatsAhead`, `leaveCrashedChat`).
- `chat/accountRoom.ts`: of the accounts with room, the one whose week ends first.
- `AgentsCard.tsx`: a word when the account in use nears its limit and no other has room, once for
  each time the limit fills (`yolren.agents.near`). The card of an account at its limit has a cross
  (`.yl-agents__close` in `styles/desktop.css`, drawn as `.yl-wrap__close` is) that closes it until
  that limit starts over, kept in the same place.
- `Settings.tsx`: Saved prompts under General (`settings/SavedPrompts.tsx`, ours), the Waiting
  group among the shortcuts, and a row for sending into the running turn.

### `apps/ui/src` compact controls with the recent chat features (2026-12-24)

- `chat/ChatView.tsx` keeps the title in the header, next to the file count and the running
  agent. `chat/items.tsx` uses the original action tray. Keep word-level diffs, review comments,
  second checks and the end state of a turn. In `chat/KeepPlace.tsx` preserve the scroll anchor
  when a chat loads more history.
- `ChatList.tsx`, `PageTabs.tsx`, `pages/NavIcons.tsx`, `WorkingMark.tsx`, `icons.tsx`,
  `chats.ts` and the running worker use the original marks and tab layout. Keep the notification
  controls, preloading, waiting status and project removal confirmation.
- `PullRequests.tsx` uses one row per PR. The detail tray has the agent actions. `panel/Files.tsx`
  keeps the original tree and the optional Changed list. Preserve the folder's file draft.
- `Settings.tsx` restores the appearance options in General. `features/themes/ThemePicker.tsx`
  uses the existing menu to select a theme for the current look. Keep the per-look choices and
  wallpaper loading. The window no longer starts a theme editor or restores editor drafts.
  `settings/SettingsSearch.tsx` indexes the remaining settings. The default chat text is 14 px.
- Keep the original layout in `styles/chat.css`, `desktop.css`, `panel.css` and `new-design.css`.
  Preserve the size choices, prompt recovery, keyboard focus and the long-chat performance fixes.

### `apps/ui/src`: a mode at the effort slider's end (2026-12-24, remade 2026-12-26)

- `pages/EffortPicker.tsx`: the mode a model offers (Ultracode) is the end of the slider's track:
  its name on a seat past the highest level, from `features/agentset/ModeButton.tsx` with
  `styles/features/models.css` (both ours). The slider's measures come from `trackOf`; without a
  mode they are his. Why: Karol asked for the modes to be apart from the levels; as a pill, then a
  button beside the slider, they came late and looked randomly placed to the designer.
- `Composer.tsx`, `models.ts`: Codex's Persistent has that same seat, and is not the slider's last
  level (`useEffortScale` in `features/agentset/modes.tsx`, ours). Codex takes it in the level's
  place, so while it is on the chip reads "Persistent" alone and the thumb stands on its name
  (`EffortPicker.tsx`, `data-empty`); the level before it comes back when it is turned off, picking
  a level turns it off, and carrying the top level over from another model never lands on it. Where
  a tier of the model already has the seat (GPT-6.2 Sol's Ultrafast) it stays the last level. Why:
  Karol asked for Persistent to be a switch of its own, never shown together with a level.
- `pages/EffortPicker.tsx`: the level's tab goes before the slider draws back, and a control hidden
  under the open slider fades back in. Why: both were cut off or back in one frame.

### `apps/ui/src` chat reliability changes (2026-12-24)

- `Composer.tsx`, `SlashMenu.tsx` and `chat/commands.ts` wait for the chat and its checkout.
  The command list follows the selected agent and account. A sentence can end with a slash word.
- `chat/store.ts`, `chat/again.ts`, `chat/resumeWatch.ts`, `chat/PlanCard.tsx`, `chat/ErrorActions.tsx`,
  `panel/Commit.tsx` and `panel/Info.tsx` carry the selected settings into follow-up messages.
  `chat/Queued.tsx`, `chat/composerNote.ts` and `chat/refill.ts` show unsent messages and retries.
- `chat/ChatView.tsx`, `chat/FindBar.tsx`, `chat/KeepPlace.tsx`, `chat/rows.ts` and `chat/window.ts`
  keep text matches and the reader's place when only part of the chat is on screen.
  `chat/items.tsx` keeps approvals tied to their requests, an approval card says a long reason
  once, and a turn whose changes were undone offers no Commit (`undone`, from `ChatView.tsx`). `chat/Restore.tsx` keeps earlier Undo steps.
- `styles/desktop.css`: `.yl-edge::after` rests clear and its fade ends at full. Why: a box too short
  to scroll has no scroll timeline, so the fade lay over the first message of a short side chat.
- `chat/ChatView.tsx`, `Composer.tsx`, `pages/NewDesign.tsx`, `panel/SideChat.tsx`, `panel/parts.tsx` and
  `PullRequests.tsx` name a folder with `placeName` (`workspace.ts`). Why: a renamed or imported project
  had its name in the sidebar and the folder's in the head of its chats.
- `pages/NewDesign.tsx` keeps embedded pages mounted in the same order. `Terminal.tsx`,
  `RightPanel.tsx` and `panel/Terminal.tsx` keep focus and folders tied to the selected chat.
  `panel/Browser.tsx` and `panel/AgentBrowser.ts` retain notes and console output and cancel late
  actions. `chat/escape.ts`, `ZoomPill.tsx` and `panel/Simulator.tsx` separate notices from menus.
- `chat/Lightbox.tsx` and `chat/ReplyPicture.tsx` scope images to the message. They share
  `ImageMenu.tsx` with `ImagePeek.tsx` and `panel/Files.tsx` to copy images without a native menu.
  `PullRequests.tsx`
  distinguishes reviews from follow-up comments. `Settings.tsx`, `agents.ts`, `AgentsCard.tsx`,
  `OverCards.tsx` and `ProfileMenu.tsx` show sign-in problems and refresh expired limits.
- `ImagePeek.tsx` and `message.ts`: a pressed chip opens our `PictureViewer.tsx` in place of his
  `.yl-view` (its styles are gone from `styles/desktop.css`), and carries the picture's name
  (`data-peek-name`). Why: there were two viewers, and both were drawn before the picture's size was
  known, so each flashed as it opened. The hover preview is still his.

### `apps/ui/src`: the side panel polished (2026-12-25)

- `panel/Changes.tsx`, `styles/panel.css`: a tick before each file and hunk says what the next
  commit takes (`features/commit/Pick.tsx`, `foot.ts`, ours). A file with one hunk has its
  Keep and Undo once. A folder that can't be read says why and offers Try again.
- `panel/Files.tsx`: a file without text always has one way to open it, a folder that can't be
  read says so, and the breadcrumb gives way before the file's name does.
- `panel/Browser.tsx`: Critique, Find on the page, Open in a tab and Open in your browser moved
  into a More menu. A failed page covers the white of the one under it.
- `panel/Terminal.tsx`, `Terminal.tsx`: a terminal that ended says how to start it again and
  takes Enter for it. Tab names, the head's words and the terminal's text start on one line.
- `panel/Tasks.tsx`: a task without output leads to its chat instead of opening an empty box.
- `panel/Agents.tsx`: a failed helper's reason has its own line.
- `ModelPicker.tsx`: with nothing pinned or recent it opens on the models of the agent in use.
- `ChoiceMenu.tsx`, `menuPlace.ts`: a menu keeps 16 px from the window's right edge, clear of
  the panel's own.
- `agents.ts`, `PullRequests.tsx`, `RightPanel.tsx`, `panel/CodeEditor.tsx`: numbers, days and
  months are written in English like the rest; the clock stays the computer's.
- `places.ts`, `Composer.tsx`: where a chat runs is said without "checkout".
- `panel/SideChat.tsx`: a deleted side chat can be brought back for ten seconds
  (`features/sidechat/later.ts`, ours); Stop stays while something is typed.
- `panel/Info.tsx`, `styles/chat.css`: a changed file opens from its row.
- `panel/Runs.tsx`: Keep asks under its run, and an empty list offers to start some.
- `tasks.ts`, `panel/Tasks.tsx`: nothing is said to be running or not before the list came.
- `Segments.tsx`: counts are written as in the rest.
- `styles/desktop.css`: a header's shade stays away where nothing scrolls.

### `apps/ui/src` editor, context and quotes (2026-12-25)

- `chat/ChatView.tsx`: the folder in the header is `FolderChip` (`features/editors`, ours), a small
  menu with the code editors on this computer, the file manager and Copy path, in place of a press
  that showed the folder. It opens the chat's own checkout. After the header's changes comes
  `ContextChip` (`features/context`, ours) once the context is 70% full, and beside the transcript
  `Quote` (`features/quote`, ours) over words selected in a reply.
- `panel/Files.tsx`: a row's menu and an open file have "Open in" with the editor used last.
- `pages/NewDesign.tsx`: Ctrl+O (Cmd+O) and a palette item open the folder in view in that editor.
- `host.ts`: `editors.list` and `editor.open` are answered with a failure when the host is gone.

### `apps/ui/src` what waits and what is left behind (2026-12-25)

- `panel/Terminal.tsx`: a shell nobody used ends once two other folders were gone to since.
- `MentionMenu.tsx`, `Composer.tsx`, `panel/QuickOpen.tsx` (`useFilesReading`): the @ list says that
  the files are being read when their first list takes a while (`features/composer/slowFiles.ts`, ours).
- `chat/items.tsx` (`PromptWords`): words under a picture or file start at the edge.

### `apps/ui/src` keyboard shortcuts a person can change (2026-12-25)

- `Settings.tsx`: the page Keyboard shortcuts is `ShortcutsPage` (`features/shortcuts`, ours): the
  same rows and key caps, and the keys of the window, the tabs and the right panel can be pressed
  to change them. `appKeys.ts` gives its rows an `id` and turns a chosen press into the one the
  window's handler knows (`ownPress`).
- `pages/NewDesign.tsx`: the handler reads `ownPress(event)`; its hints, and those of `PageTabs.tsx`,
  `RightPanel.tsx`, `ProfileMenu.tsx` and `chat/ChatView.tsx`, go through `useKeys`, which gives the
  key chosen or the one written there.
- `Terminal.tsx`: `leftToApp` also leaves a chosen key to the app, unless it is a plain Ctrl and a
  letter.
- `pages/NewDesign.tsx`: a press the Mac's own menu would take (⌘W) is kept from it once its key is
  given to something else. `Settings.tsx`: "(not in a Terminal)" stands
  on the Mac as well.

### `apps/ui/src` a new project and a new branch in fewer steps (2026-12-25)

- `NewProject.tsx`: what is put in to clone may be `owner/name`, a page of the repository or a whole
  `git clone` line (`features/projects/address.ts`, ours); something else says why it is none. The
  folder the last project went to is offered for the next.
  When that folder is gone, the usual one is taken and a line says so (`noPlace` in
  `project.made`, `packages/host-contracts` and `connect.ts`).
- `NewProject.tsx`, `projectDialog.ts`: choosing "Existing folder" asks for the folder at once, the
  keyboard then stands on Add, and New project opens on the kind used last.
- `Composer.tsx`: the Branch menu of a new chat makes a branch with TasteCode's server too
  (`startBranch`, `features/git/where.ts`), not where a private checkout starts.
- `ChoiceMenu.tsx`: in a menu that can make something new, Enter takes the best match first.

### `apps/ui/src`: one look for the settings and the lists (2026-12-25, polish-a)

- `Settings.tsx`: General is one page of shared rows (`settings/parts.tsx`: `SettingRow`, `Pick`),
  light or dark moved to the Appearance page, `Toggle` may have no second line, `Field` takes a
  date or a time. `Segments.tsx`: `data-many` for more than four choices, so they take a line of
  their own in a narrow card.
- `styles/desktop.css`: `--nd-text-2` and `--nd-text-3` with more contrast, one text edge and one
  type scale for every Settings page and the profile, `.yl-set__option` and `.yl-set__pick`.
  `styles/panel.css`: a tab's name goes before only a sliver of it is left.
- Dates in English (`locale.ts`; the clock still follows the system) and plan names with a capital
  (`planName` in `agents.ts`): `agents.ts`, `Composer.tsx`, `OverCards.tsx`, `Profile.tsx`,
  `ProfileMenu.tsx`, `PullRequests.tsx`. The profile's list of agents is headed Agents.
- `Segments.tsx`: `data-four` for four choices, which take a line of their own only in the narrowest
  card (Settings beside the right panel).
- `styles/desktop.css`: Settings' title stands where every page's does, its search looks like the
  one of Pull requests, and a heading's tools are 24 px targets that end where the rows end.
- `Profile.tsx`: the fourth figure is the active days, and the title starts at the cards' text edge.
- `GitHubSignIn.tsx`: `more` puts a plus before a row that adds an account.
- `IconMenu.tsx`, `NewProject.tsx`: "color" in one spelling.
- `styles/new-design.css`: the same two greys as `desktop.css`.

### `apps/ui/src`: work nobody sees (2026-12-25)

- `chat/ChatView.tsx`, `chat/store.ts` (`useChat` takes what to read and whether it is in front):
  a chat in a tab out of sight keeps what it drew while its agent works (`chat/heldChat.ts`, ours)
  and has no moving mark and no clock. It draws everything at once when you come back.
- `running.ts`, `running.worker.ts`, `.yl-working` in `styles/desktop.css`: while the window isn't the
  one in use, the working marks draw about 20 times a second and the logos breathe in steps.
- `pages/SwapText.tsx`, `.nd-swap__ch[data-unseen]` in `styles/desktop.css`: spaces, and with `room` the
  letters past the end of their place, don't move in a swap. `PageTabs.tsx` gives the 200 px of a tab's name.
- `flip.ts`: a still picture is made only of a row that left, not of every row beforehand.

### `apps/ui/src`: nothing appears, goes or jumps at once (motion, 2026-12-25)

Ours: `linger.ts` (what has gone stays drawn, unreachable, until it has faded), `Fold.tsx` (one
thing, or each row of a list, in a room that opens and closes), `Flipping.tsx` (rows that change
from outside glide), `Gliding.tsx` (a box whose parts change glides to its new height),
`settings/Acts.tsx` (an action's question in the place of its button).

His files use them, with no other change to what they show:

- `styles/desktop.css`, `new-design.css`, `panel.css`, `chat.css`, `tokens.css`, `effort.css` and
  `swap-text.css`: the page and
  view tokens (`--dur-page-*`, `--dur-view-*`), `yl-arrive` for what comes in where it stands,
  `.yl-room`, soft edges where a list goes on, one pace for the large surfaces.
- `pages/NewDesign.tsx`: pages fade over each other, and the panel slides over the chat where there is
  no room for both. `RightPanel.tsx`: tools, tool list and tab strip fade.
- `Settings.tsx`, `Feedback.tsx`, `NewProject.tsx`, `GitHubSignIn.tsx`, `ModuleNav.tsx`,
  `PullRequests.tsx`, `Avatar.tsx`, `ModelPicker.tsx`, `flip.ts`, `panel/Browser.tsx`, `Files.tsx`,
  `Info.tsx`, `SideChat.tsx`, `Tasks.tsx`, `Changes.tsx`, `Runs.tsx`, `QuickOpen.tsx`, `Profile.tsx`,
  `PictureCrop.tsx`, `ImagePeek.tsx` and `tabs.ts`: exits, rooms and arrivals. A fold keeps its last
  words while it closes.

### `apps/ui/src`: snooze a chat, and Undo after putting one away (2026-12-25)

- `ChatList.tsx`: Snooze in a chat's menu, under Archive's rule (`archivable`), with the times that
  make sense at the hour (`features/sidebar/snooze.ts`, ours); a Snoozed group before Archived whose
  rows say when they come back; Wake now. Archive and Snooze go through one `putAway`, which offers
  to take it back on the sidebar's line (`features/sidebar/ConnectionLine.tsx`, ours). Pinning a
  snoozed chat wakes it. Why: the server could snooze, but this interface had no way to ask.
- `ChoiceMenu.tsx`: an action's options may have no `value`. They are then things to do: a chevron
  without a pill, and no room kept for a check mark.
- `chats.ts`: `snoozed` on a chat, `isPutAway`, and the snoozed ones from `organize`.
- `desktopMenu.ts`: `archivable` is false for a snoozed chat.
- `appKeys.ts`: Undo Archive or Snooze, Ctrl/⌘ Z outside a text field while the notice stays.

### `apps/ui/src`: a chat carried on in another project (2026-12-25)

- `ChatList.tsx`: Continue in project… in a chat's menu, with the other projects in a picker of their
  own (`features/carry/CarryMenu.tsx`, ours). It opens New chat there.
- `Composer.tsx`: the message over the box, last in line, may be the chat a new one carries on
  (`features/carry/CarryNote.tsx`, ours, through `features/composer`), and the first message names it.
  Why: people start a chat in the wrong project, or want the same done in the next one.

### `apps/ui/src`: fewer dead ends (2026-12-25)

- `Composer.tsx`: the note over the box has the button that helps: set up an agent, open a folder in
  place of one that is gone, ask git again. Where it runs says why Worktree is not offered.
- `NewProject.tsx`: a click beside the sheet no longer calls off a clone, Tab stays inside, and the
  keyboard goes back where it was; the new project's chat box takes it once the sheet has closed.
- `ChatList.tsx`: the arrow keys, Home and End walk the rows of every list, not only All chats. The
  times to snooze until stand at the ends of their rows (`ChoiceMenu.tsx`: an option may have an
  `end`).
- `RightPanel.tsx`: each tool is drawn in a `RecoverPart` (`Recover.tsx`, ours), so an error in one
  no longer takes the window.
- `pages/NewDesign.tsx`: Ctrl+O (Cmd+O) with no folder in view asks for one. `appKeys.ts`: New tab's
  row says that it is a new chat.

### `apps/ui/src`: small gaps on the first day (2026-12-25)

- `ChoiceMenu.tsx`: the press that opened a question under a row does not answer it while it is
  held, and Tab reaches Cancel and the confirming button instead of closing the menu.
- `chat/items.tsx` and `panel/Info.tsx`: Commit and Create PR say on hover that they ask the agent
  (`features/commit/hints.ts`), and Chat info leaves both out for a folder that is no repository.

### `apps/ui/src` faults found before the first release (2026-12-25)

- `Composer.tsx`: a chat keeps its own access level when its agent is changed while the chat still
  loads. The level under Persistent is the chat's own (`levelUnder` in `models.ts` takes the chat).
- `OverCards.tsx`, `ProfileMenu.tsx` and `Settings.tsx` read the limits again once an account's
  window has reset, and show no share from before the reset.
- `ChatList.tsx`: a chat name that is cut says itself in full on hover.
- `panel/Files.tsx`: a new file opens in the chat it was made in. `panel/Changes.tsx` tells the
  commit form which folder its list is of, so that a drafted message outlives a change of chat.

### `apps/ui/src` phone and desktop changes since `58588b5d8` (2026-12-26, local)

- `Palette.tsx` and new `features/phone/palette.tsx` open pairing without replacing
  a live code. `features/phone/phone.ts` reports a new pairing. `features/phone/qr.ts`
  keeps QR squares on whole pixels for scanning.
- `settings/Phone.tsx` and `styles/features/phone.css` fit pairing, route, last seen,
  local names and removal warnings in a narrow window, in the rows of the rebuilt Settings:
  pairing first, then the switch, then where phones reach this computer. New `features/phone/Phone.test.tsx`
  checks the palette, codes, aliases and removal. `engine/phone/service.ts` carries the
  route and keeps warnings after removal. `engine/phone/service.test.ts` covers both.
- `engine/index.ts` starts new `engine/preferences.ts` in desktop windows. It imports
  missing settings and follows changes without echoing writes. New `engine/preferences.test.ts`
  covers import, pushes, writes and older servers. `Settings.tsx` and `chat/store.ts` keep
  alerts, send behavior and bullets current. `chat/thoughts.ts` and `features/usage/limitDisplay.ts`
  share thinking visibility and used or remaining limits.
- `engine/agents/service.ts` refreshes agents and accounts. `engine/agents/setup.ts`
  follows agent settings, notes and helpers. `engine/agents/defaults.ts` ignores stale
  reads after a push. `features/defaults/choices.ts` and `features/defaults/choices.test.ts`
  apply and check remote composer defaults, and share what is picked here (`shareChoices`), so
  a new chat starts on the last pick on the desktop and on a phone. `Composer.tsx` calls it from
  `choose` and leaves a new chat's box alone once you picked in it (`pickedHere`).
  `features/agentset/fast.tsx` gains `isFast` and `onFast`.
- `chat/VisualKinds.tsx`: a choices card answered on another device marks no option when two have the
  same title (it marked the first). `chat/Visual.test.tsx` covers it.
- `chat/visualKit.ts`: `lookup`, `number`, `pairs`, `toNumber` and `words` moved to new
  `chat/visualWords.ts` (re-exported here). `chat/visualSpec.ts` reads them there. Why: the phone
  turns visuals into text with `visualsAsMarkdown` and has no React DOM.
- `chat/Queued.tsx` puts move buttons on the queue card. `chat/ChatView.continue.test.tsx`
  checks them after a remote move. `engine/chat/mirror.ts` and `engine/chat/mirror.test.ts`
  replace edited rows with the same ID while keeping unchanged previews.
- `chat/Restore.tsx` and `engine/chat/checkpoints.ts` carry the restore preview version.
  `panel/Commit.tsx`, `features/commit/ship.ts` and `engine/git/write.ts` pass the branch
  and commit ID so a push cannot silently switch targets.
- `engine/chat/service.ts` and `engine/helpers/service.ts` refresh after another device
  answers first. `engine/chat/service.waiting.test.ts` checks that a stale decision
  reloads the chat without showing a spurious failure.

### `apps/ui/src`: dates in the chat list (2026-12-27)

- `chats.ts`: in a project whose chats you moved, a chat that isn't in your order lands by the
  date the list sorts by (`features/sidebar/order.ts`, ours), not always by when it was made.
  Date groups count calendar days, so the days the clocks change are right too.

### `apps/ui/src`: menus and shortcuts (2026-12-27)

- `Composer.tsx`, `ChoiceMenu.tsx`, `menuPlace.ts`: New chat's folder menu opens down from its
  button, which keeps what is typed in sight without standing away from the button, over the whole
  box (`placeOver` is gone). It settles for a shorter list there (`listMin`); in a window too low
  even for that it opens above the button.
- New `menuKeys.ts` (ours), used by `ChoiceMenu.tsx`, `ModelPicker.tsx`, `AttachMenu.tsx`,
  `ProfileMenu.tsx`, `IconMenu.tsx` and `pages/EffortPicker.tsx`: an open menu closes once a
  shortcut did something elsewhere in the window. It stayed on top of Settings or the new tab. Ctrl+Tab
  goes to the next tab from an open menu instead of only closing it.

### `apps/ui/src`: a compaction is a line, not a message (2026-12-28)

- `chat/compaction.ts` (ours) makes one row of a `/compact`, the agent's words about it and its
  turn's end, and of a compaction the agent did by itself. `chat/rows.ts` builds its rows from that.
  `chat/Compacting.tsx` (ours) draws it, with `.yl-compact` in `styles/chat.css` beside `.yl-note`:
  "Compacting context 12s", then "Context compacted in 44s" in the same place.
- `chat/ChatView.tsx`, `panel/SideChat.tsx` and `panel/Agents.tsx` draw the row. While one runs, the
  working line gives way to it.
- One the agent did by itself keeps its place as a notice (`of`), so that several become one line
  and only the last stays in sight when the turn folds (`chat/rows.ts`); `Notice` in `chat/items.tsx`
  draws it the same way through `compactionOf`, with how many tries it stands for.
- `chat/navigator.ts` leaves it out of your messages, and `chat/copy-markdown.ts` copies it as a note.
- Why: the chat read as if you had said "/compact" and been answered "Compacted", with a time over it
  and a Copy under it. A `/compact` an agent answers in prose is still a message.

### `apps/ui/src`: voice messages (2026-12-28)

- New `features/voice/` (ours: the setting, the recordings, how one looks in a chat) and
  `styles/features/voice.css`; `engine/chat/voice-messages.ts` reads one back and names it in words.
- `Composer.tsx`: the microphone's slot takes the model's `audio` and the box's `attach`, Send stands
  ready while something is recorded (also in place of Stop), a note when the model can't listen to
  what is in the box, and what went wrong with a recording among the box's notes.
- `message.ts`: a voice message's chip has a microphone and its length. `chat/items.tsx`: it plays in
  your message. `chat/ChatView.tsx`: its chip in the queue. `chat/outgoing.ts`, `chat/store.ts`,
  `models.ts`: it goes as the recording, names a new chat "Voice message", and a model's `audio`.
- `Settings.tsx`: the Voice messages switch under Chats.

### `apps/ui/src`: the Mode menu, and a question nobody answers (2026-12-26)

- `ChoiceMenu.tsx`: `hint` is gone; a `numbered` row's digit stands where the chosen row has its
  check; a tray action with a switch takes `tune` (a pill before the switch that unfolds a setting
  under the row, also with Arrow Right, and has the keys while it is open; a field in it can be
  clicked into), and the menu glides (`data-moves`) when what unfolds
  would leave the window. `styles/desktop.css`: `.yl-cm__num` without its keycap, `.yl-dd__hint`
  gone, `.yl-dd[data-moves]`.
- `Composer.tsx`: the Mode menu is `numbered width={288}` with no heading and no line on what a
  mode does (`short` is gone from `places.ts` again); `wait` is kept,
  stamped and sent with the chat's setup as `questions` is, and Ask me questions gets `WaitRuler`
  as its `tune`. The folder menu opens under its button (`over` and `menuPlace.ts`'s `placeOver`
  are gone).
- `chat/outgoing.ts`: `Choices.wait` (minutes, or null for no limit).
- `chat/items.tsx`: `Question` shows the time left in its tray, starts it over while someone is
  on the card, and says in the chat when nobody answered. `chat/rows.ts` (ours) keeps that line
  in sight when the turn folds; `chat/copy-markdown.ts` writes it.
- Ours: `features/questions/`, `styles/features/questions.css`, `engine/chat/questions.ts`.
- Why: the menu did not look like the others; the switch had gone because the engine told every
  agent's chats that questions can't be turned off, which the server now can
  (`thread.setQuestions`).

### `apps/ui/src`: the model picker's card and colour, Waiting, corners (2026-12-26)

- `ModelPicker.tsx`, `models.ts`: the card beside the list has the designer's bars and one-word rows
  again, on facts (`Model.facts`, from `features/agentset/about.ts`, ours): Effort, Cost, Context,
  Also, Released, each only where known; its height glides. The cost is the API list price the
  server keeps (`apps/server/src/model-prices.ts`, sent as `price` on a model). Why: the ratings he
  drew are reported by no agent, so the card stood empty.
- `ModelPicker.tsx`: the model in use, dots and the card's logo and bars take a `data-tint`
  (`features/agentset/tint.ts`, ours), as do the effort chip and slider in
  `pages/EffortPicker.tsx`. `settings/Models.tsx` (ours) chooses it. The highlight stays grey.
- `styles/desktop.css`: the line beside Older models' rows fades as they fold. Why: it was cut off
  in one frame.
- `ModuleNav.tsx`: Waiting is a row only while something waits; it keeps its place in the saved
  order (`withAway`), opens and folds, and its icon is wrapped for the ring that leaves it.
- `styles/desktop.css`, `styles/chat.css`, `menu.ts`: the corners of `.yl-dd`, `.yl-slash__card`,
  `.yl-slash__about`, `.yl-plan`, `.yl-edit`, `.yl-queue` and its card, and of the highlight in a
  menu's rows, never add up to more than the box is high. Why: in a menu with one row or none the
  app's Chromium cut a corner off in a straight line.

### `apps/ui/src`: the Mac's menu bar (2026-12-26)

The rows are ours, in `features/menubar/`: `bar.ts` gathers what the parts of the window say and
sends it, `windowMenus.ts`, `chatRows.ts` and `BoxMenu.tsx` are the rows themselves. The shell
draws them (`apps/desktop/src/mac-menu.ts`). In his files:

- `pages/NewDesign.tsx`: draws `MenuBar` with what the window does itself; closing a tab or a tool
  (⌘W) is `closeOne`, which the menu shares.
- `ChatList.tsx`: draws `ChatMenu` for the chat that's up. What a row's menu does moved from
  `pickForChat` into `doForChat(choice, chat)`; `onReveal` opens the sidebar for Rename.
- `Composer.tsx`: draws `BoxMenu`. The model's, the mode's and the questions' handlers got names
  (`pickModel`, `pickMode`, `flipQuestions`, `settleWait`), used by both.

### `apps/ui/src`: the right panel's Browser, Chat info and Files (2026-12-26)

- `RightPanel.tsx`, `pages/NewDesign.tsx`, `PageTabs.tsx`, `styles/desktop.css`, `styles/panel.css`:
  the panel has a second width, for Browser (`PANEL_WIDTH.browser`, `paneWidth`), and glides to it
  and back. `yolren.panel` keeps it as `browser`, only once it was dragged.
- `panel/Info.tsx` is laid out anew; its styles moved from `styles/chat.css` to
  `styles/features/info.css` (ours). `modelShown`, `usedTokens` and what Commit and Create PR send
  are as they were. `features/editors/FolderChip.tsx` (ours) can be a row.
- `styles/panel.css`: `.yl-button` is a soft grey fill without an edge or a shadow, and wears
  `yl-hov` (`panel/parts.tsx`, `Recover.tsx`, `chat/Nothing.tsx`, `chat/ChatView.tsx`).
- `panel/Files.tsx`, `panel/parts.tsx`: the name field's timer ends with its field, New folder turns
  an open New file field into its own, and what gave way to the field or came back at once goes
  through `flip.ts` (`flip` on `Empty`). The open folders are read again as a turn ends and as the
  window comes back.

### `apps/ui/src`: colour, and how menus open (2026-12-26)

- `styles/desktop.css`, `chat.css`, `panel.css`: the logo's violet (`--yl-accent` and its three
  others on `:root`, a theme's own accent first) on Send, the chat's main buttons, switches that are
  on, chosen answers, the unread dot, New project's Create, the agents card and the caret. The
  other ink stays. Why: the designer asked for more colour where it is needed, Send first.
- `Composer.tsx`: Send takes the `data-tint` of the model in use, as the effort slider beside it
  does. Stop stays ink, and its sign comes in as Send's goes.
- `styles/desktop.css`: `yl-dd-in`, `yl-dd-show` and `yl-dd-out` fade every menu while it grows the
  last 4% out of what opened it, instead of a fade and a 4px slide; none has its own. Why: the
  designer asked for something different, then, of a first one that ran a `clip-path` along the
  sheet, for a normal one that doesn't stutter.
- `glide.ts` (`atRest`, `heightOf`), used in `menu.ts`, `ModelPicker.tsx`, `ChoiceMenu.tsx`,
  `IconMenu.tsx`, `ImagePeek.tsx`, `SlashMenu.tsx`, `panel/QuickOpen.tsx`: sizes and places are read
  as they are once the menu has opened. Why: they were measured on its first, smaller frame.

### `apps/ui/src`: the first start (2026-12-26)

The steps are ours, in `features/onboard/`: `Onboarding.tsx` draws them, `QuestionSteps.tsx`,
`AgentsStep.tsx` and `ChatsStep.tsx` say what each asks, `Rows.tsx` is the menus' rows. On a Mac
they stand in a window of their own (`SetupWindow.tsx`, at `#setup`), on Apple's Liquid Glass
(`apps/desktop/src/setup-window.ts`, `apps/desktop/native/glass.m`), while the main window waits
hidden; elsewhere, and where that window can't be had, in the main one. In his files:

- `Welcome.tsx`: asks the shell for that window. `App.tsx` draws the page at `#setup`.
- `main.tsx`, `agents.ts`, `chat/store.ts`: what one window of the app does for all asks
  `isMainWindow()` (`windowKind.ts`, ours) instead of looking for the side chat's address. Why: the
  setup's window would have done it as well.
- `menu.ts`: the light on a menu's row goes from as far as it had come. Why: left before it was all
  there, it shone on to its end and was then gone from one frame to the next.
- `ChoiceMenu.tsx`: a choice without an icon leaves no empty column for one. Why: the import's
  time menu, and three more, stood indented by a column nobody used.
- `styles/desktop.css`: the chat list scrolls down only (`overflow: hidden auto`). Why: with only
  the one direction set the other scrolled as well, and a bar stood along its foot.
- `styles/tokens.css`: the page of the setup's window has no ground of its own.
- Why: the four steps looked like a page of Settings, and an agent took two presses, one to install
  it and one to sign in.

### `apps/ui/src`: Settings as a pop-up (2026-12-27)

- `Settings.tsx`: a sheet over the window instead of a page. `SECTIONS` stay as they were (search,
  commands and the server's words still name them); `PAGES` puts them on eight pages, `PageBar`
  draws the pages' pictures (`settings/PageIcons.tsx`, ours), `keepInside` keeps Tab in it. Its
  layout is `styles/features/settings-sheet.css` (ours); what that replaced in
  `styles/desktop.css` is gone (the list of sections, the title row, the search in it).
- `Settings.tsx`, agents: one line per agent with one account (`AccountRow`'s `alone`), the ones
  not installed under a heading of their own with `InstallAct`. A page's tools stand beside its
  tabs (`PageTop` in `settings/parts.tsx`, ours).
- `pages/NewDesign.tsx`: Settings is a state of the window (`settingsOpen`), kept hidden in an
  Activity while closed. The close key closes it before a tab; a page asked for from it closes
  it as well.
- `pageKinds.tsx`: no kind for Settings. A Settings tab saved before is left out at the next start.
- Settings' own pages (`settings/*`, `features/backdrop/Appearance.tsx`,
  `features/themes/ThemePicker.tsx`, `features/sidebar/ArchiveSetting.tsx`,
  `features/agentset/TintChoice.tsx`, `features/imports/ImportPicker.tsx`) lost the sentences that
  only explained, and their cards.
- Why: the user found the old page overloaded and unlike the rest of the app, and wanted a pop-up
  with its own pictures.

### `apps/ui/src`: Settings with a sidebar, and Usage (2026-12-27)

- `Settings.tsx`: the pictures along the top and the tabs in a page are gone. `GROUPS` puts the
  sections in a sidebar (`PageList`), the page stands beside it on a card of its own. General is
  regrouped (Notifications, Chats, Saved prompts, Window), agents share one field per group.
- `settings/PageIcons.tsx`, `styles/features/settings-icons.css` (ours): an icon per section, one
  plain colour a tile. `styles/features/settings-sheet.css` (ours) gives every page the same
  groups, rows and controls; `settings-pics.css` is gone.
- `settings/Usage.tsx`, `features/usage/UsageChart.tsx`, `styles/features/usage.css`: remade.
  "Show plan limits as" moved here from General; `settings/limits.ts` (ours) reads limits that
  have run out again, for Agents and for Usage.
- `settings/{McpServers,SkillList,Schedules,Phone,Models}.tsx`: a page with nothing on it shows
  `Nothing` (`settings/parts.tsx`) instead of a bare line.
- Why: the user found the pictures on top and the pages under them inconsistent, and wanted a
  sidebar with coloured icons and Usage's history remade.

### `apps/ui/src`: Settings as one surface with outlined cards (2026-12-27)

- `Settings.tsx`: the page stands on the window's own ground, no longer on a card. General says
  what each row does in its name and has no group names; Look is called Appearance again; the
  sidebar's groups are what is changed most, Tools and Syntax. `Foot` is the blurred bottom edge.
- `settings/parts.tsx` (ours): `Pick` is a value with arrows; new `Info`, `GoRow` and `Arrows`;
  `SettingRow` and `Toggle` take `info`.
- `ChoiceMenu.tsx`: `toEnd` lets a menu end where its button does.
- `settings/PageIcons.tsx` (ours): one white line drawing per tile, without movement.
- `settings/About.tsx`, `settings/DotBoard.tsx` (ours): the wall of dots, and rows for the help
  pages.
- `features/backdrop/Appearance.tsx`, `features/reading/ReadingSetting.tsx`,
  `settings/{Usage,Schedules}.tsx`, `features/mcp/AgentPicker.tsx`: `Pick` in place of segments
  and chips.
- Why: the user sent a Mac browser's settings window as the reference and found the last version
  confusing, its icons weird and moving for no reason.

### `apps/ui/src`: Settings on one set of sizes, from the app's own parts (2026-12-27)

- `Settings.tsx`: the page's name as plain words; options of one line each; solid row icons.
- `settings/PageIcons.tsx`, `settings/RowIcons.tsx`, `settings/Cover.tsx`,
  `styles/features/about.css` (ours): one-tone page icons, solid row icons, About's cover.
  `settings/DotBoard.tsx` is gone.
- `settings/{About,AgentGroups,ComputerUse,Phone,SavedPrompts,SkillList,Usage,parts}.tsx`,
  `features/agentset/TintChoice.tsx`, `features/backdrop/Appearance.tsx`,
  `features/reading/ReadingSetting.tsx`, `features/sidebar/ArchiveSetting.tsx`,
  `features/themes/ThemePicker.tsx`, `features/imports/ImportPicker.tsx`: rows have their icon.
- `styles/features/{settings-sheet,settings-icons,usage,reading}.css`: rewritten on one set of
  sizes (`DESIGN.md`).
- `ChoiceMenu.tsx`, `styles/desktop.css`: a menu that ends with its button has its checks under
  the button's arrow; one without a foot has no line and no shadow under its rows.
- Why: the user found the last version copied from the reference and inconsistent, its dropdowns
  unlike the chat box's and its icons hard to see.

### `apps/ui/src`: plain forms in Settings (2026-12-27)

- `settings/Schedules.tsx`, `styles/features/schedules.css`: a new schedule is one field and a row
  each for project, repeat, time, model and mode. It is named by its words
  (`features/schedules/schedules.ts`, `nameOf`).
- `settings/parts.tsx`: `Words` (a field for a prompt) and `useInSight`.
- `settings/{SavedPrompts,McpServers,ApiConnection,DevicesShare,DevicesParts,HeadlessForm}.tsx`,
  `styles/features/settings-sheet.css`: forms are rows; rows with a menu in place of segments; a
  connection's kind is read from what is typed.
- `Settings.tsx`: the page's top fades only while it is scrolled.
- Why: the user found making a schedule horrible, the fade ran over boxes that weren't scrolled, and
  they want simple settings.

### Settings rebuilt, chat info, reviews and slow starts (2026-12-27)

- `Settings.tsx`, `settings/*`, `features/backdrop/Appearance.tsx`, `features/themes/ThemePicker.tsx`,
  `features/agentset/TintChoice.tsx`, `features/reading/ReadingSetting.tsx`,
  `features/sidebar/ArchiveSetting.tsx`, `styles/features/settings-sheet.css`: nine pages instead of
  thirteen, made with the pull request page's boxes; an agent has a page of its own with its
  account, models, connections and skills; every row says in a line what it does; Appearance opens
  on New chat, live. Out: `settings/Cover.tsx`, `styles/features/about.css`, `Crossfade.tsx`, the
  `.yl-look*` tiles.
- `panel/Info.tsx`, `styles/features/info.css`, `features/editors/FolderChip.tsx`: chat info as named
  groups of labels and values, with every limit of the plan.
- `engine/chat/service.ts`, `engine/chat/words.ts`: a message that has waited 4 s for its agent says
  "Starting Claude Code" (the agent's own name). `packages/adapter-claude-code/src/adapter.ts`: Claude
  Code gets three minutes to start, not one.
- `chat/ChatView.tsx`, `styles/chat.css`: "esc to stop" is out; Escape and the chat box's button stop.
- `styles/desktop.css`: a chat row's time is gone before Pin and Archive come in.
- `ChoiceMenu.tsx` (`near`), `pr/Details.tsx`, `pr/Review.tsx`, `styles/features/git.css`: a pull
  request's Details menus open where the row was pressed, and once, with their options read ahead;
  a review is a card with Comment, Request changes and Approve.
- `features/agentset/ModeButton.tsx`, `styles/features/models.css`: Ultracode has a bolt, a fill that
  grows stronger toward it and one light as it comes on.
- Why: the user found Settings hard to use, chat info poorer than before, and named each of the rest.

### Settings, second round, and Claude Code's skills (2026-12-27)

- `settings/Slide.tsx`: a page behind a row, and a tab, come in from the side.
- `Settings.tsx`, `settings/SettingsSearch.tsx`, `styles/features/settings-sheet.css`: names over the
  sidebar's groups, a small search field, tiles with an edge.
- `settings/Accounts.tsx`, `settings/SigningIn.tsx`, `settings/InstallCard.tsx`,
  `features/agentset/setUp.ts` (from the onboarding's AgentsStep): signing in, and Set up as install and
  sign-in in one press.
- `settings/Usage.tsx`, `features/usage/UsageChart.tsx`, `styles/features/usage.css`: one column of bars,
  models under their agent, periods beside each other, no card at the pointer.
- `settings/Schedules.tsx`, `features/shortcuts/ShortcutsPage.tsx`: three schedules to begin with; keys as
  a Mac's caps.
- `packages/adapter-claude-code/src/local-commands.ts` (`listClaudeSkills`),
  `apps/server/src/{provider-controls,provider-capabilities}.ts`: the server lists Claude Code's skills from the
  folders it loads them from (project, user, plugins that are on, and the signed-in claude.ai
  account's copy). `engine/skills/service.ts`: Skills shows the user's own beside the project's.
- Why: the user's review of the round before.

### Settings, third round, and what flickered (2026-12-27)

- `settings/Slide.tsx`: a page no longer flashes after it slid in. `ChoiceMenu.tsx`: a menu stays as it
  was while it closes (it said "Nothing matches" and lost its field).
- `places.ts`, `apps/desktop/src/{main,preload}.ts` (`keepStorage`): a project's icon and colour go to the
  disk at once; they were lost when the app ended soon after.
- `apps/server/src/update-check.ts`: a build from the source is compared with its own branch, and work of
  its own on top of the newest commit is up to date. `settings/About.tsx`: one button from the check to
  Update now.
- `features/browser/history.ts`, `settings/BrowserHistory.tsx`, `panel/Browser.tsx`: the pages opened in
  the Browser, on this computer only, without an agent's session and this computer's own pages.
- `Settings.tsx`, `settings/{Accounts,Phone,Schedules,Usage,PageIcons}.tsx`, `features/usage/LimitRing.tsx`:
  About at the foot, an account's menu, rings, ideas for schedules, a phone's first row, livelier icons.
- `pr/Details.tsx`: the arrow stands beside the value it changes, its menu under it.
- `styles/chat.css`, `styles/desktop.css`: the marks at a chat's right edge swell under the pointer; the
  scroll bars of the chat and of the chat list fade in and out.
- `apps/desktop/src/setup-window.ts`, `styles/features/onboard.css`: a stronger tint on the first start's
  glass.
- Why: the user's review of the round before.

### New chat without a background (2026-12-27)

- Out: `features/backdrop`, `assets/backdrop` (3.9 MB of pictures), `styles/features/backdrop.css`,
  `scripts/backdrop-logo.mjs`, `features/composer/BarLens.tsx`, `features/home/FaceMini.tsx`, and of
  `features/themes` what drew a wallpaper (`ThemeBackdrop`, `stage`, `wallpaper*`). The setting Behind chats
  too went with them.
- `settings/Appearance.tsx` is new: colors, text size, the headline, and Edit the headline
  (`features/home/askEdit.ts`). `features/home/{picture.ts,Range.tsx}` came over from the old folder.
- `docs/THEMES.md`, `packages/themes/src/{guide,css}.ts`, `apps/server/src/agent-tools-mcp.ts`: a theme's
  `wallpaper` is still read and has no visible effect; agents are no longer told to write one.
- Left alone: the host's `background.*` messages and the picture a person kept through them, and the themes
  that come with the app, whose files still name a wallpaper.
- Why: the user is taking the backgrounds out of the product.

### `apps/ui/src`: a small window (2026-12-29)

- `styles/desktop.css`, `Composer.tsx`, `pages/EffortPicker.tsx`, `pages/SwapText.tsx`: the chat box's
  buttons stay on one row at every width (`features/composer/row-fit.ts`, ours, measures the words;
  the stylesheet decides at which width each gives way). The rules of 14 December that put the model
  on a line of its own under 300, 256 and 460 px are gone. Why: with the right panel open the box
  broke into two rows.
- `pages/NewDesign.tsx`: the sidebar folds by itself where the window has no room for it, or none
  beside the right panel (`pages/room.ts`, ours), and comes back as the person had it; until then its
  button brings it over the page. The least window is 560 x 480 (`luneri-window.ts`, was 900 x 560).
- `styles/desktop.css`: a panel that lies over the chat (Hide chat, or any in a small window) no longer
  makes the page under it narrower. Why: its rows were laid out for no width at all, twice each time.
- `chat/follow.ts`, `chat/window.ts`: a chat laid out for another width stays at its end, or at the
  message at the top of the view (`chat/place.ts`, ours). Why: it lost its place, or stood empty.
- `SlashMenu.tsx`, `styles/desktop.css`: the sheet's side card stays inside the chat's column, narrower
  where it must be. Why: in a small window it stood outside of it.
- `styles/desktop.css`: the side chat's fade ends at its list's padding (the list scrolled 9 px
  sideways); the profile menu's Usage heading has its rule again.
- `Composer.tsx`, `styles/desktop.css`: the Mode menu is 304 px wide (was 288: "Ask me questions" was
  cut beside its time limit); a row on Waiting keeps its chat's name in a narrow window, without the
  folder.
- `styles/chat.css`: the mark of the message in view is 12 px long where the column reaches to it
  (was 16 at every width: 2 px off the cards); the changes chip's icon stands on the others' line
  when its words are gone; in a window under 500 px high the working line scrolls with the chat (it
  stood on the question of the card that waits).

### `apps/ui/src`: Memory (2027-01-01)

- `ChatList.tsx`, `styles/desktop.css`: a project's row has his three dots (`yl-crow__act
yl-cproj__more`) before its plus, and both stand in the room the plus had alone
  (`openProjectDots`, `data-menu`). Why: what a right-click opens was nowhere to be seen, and Memory
  is found there.
- `Settings.tsx`, `settings/SettingsSearch.tsx`: the page `memory` (ours, `settings/Memories.tsx`) in
  Workspace after Agents, left out where the server keeps none.
- `panel/Info.tsx`: one row at the end of its first part leads there (`.yl-info__to`,
  `styles/features/info.css`, ours).
- `chat/items.tsx`: `Notice` takes the chat it stands in and draws a line with `memory` by our
  `chat/Remembered.tsx`; `chat/ChatView.tsx` and `panel/SideChat.tsx` pass it on.

### Removed here (13)

- `apps/desktop/src/host/chat/**` (6 files: `describe`, `index`, `reader`, `session`, `store`,
  `tools`) and `apps/desktop/src/host/agents/**` except `cli.ts` (6 files: `claude`, `codex`,
  `driver`, `index`, `policy`, `store`), deleted in the desktop step. Why: chats and agent
  accounts are the TasteCode server's, and nothing may write `~/.yolren`.
- `apps/desktop/src/host/agents/cli.ts`, moved to `apps/desktop/src/host/tools.ts` in the
  desktop step and since then ours: `.cmd` shims start through `spawnCli`
  (`@harness/proc/cli`), direct tools through `spawnOwned`; `runTool` is rewritten on spawn with
  a timeout and tree kill; `JsonLines.close` stops the tree; new `stopTool`. Why: AGENTS.md
  forbids hand-built `cmd.exe` lines, and stopping a shim left its program running.
  `host/seat.ts` (`claudeSeat()`, ours) replaces `agents.seat('claude')` for MCP and skills.

## Not imported

From yolren `551b32f`: `profile-demo.ts` (his example figures), his `ShareIcon`, the Share
button and Share section of `Profile.tsx` with their `.yl-prof__share` and `.yl-prof__card*`
rules (his Share does nothing yet: "Coming soon"), the Totals tiles Time worked, At API prices,
Files changed and Pull requests and the note's price sentence (the server's store does not hold
those figures), his host's `chat/stats.ts`, `readChatRecord` and `profile.stats` case (his host
read its own chat files; here the server answers), the `ProfileStats` fields `worked`, `cost`,
`files`, `added`, `removed`, `prs`, `messages` per day and per-account `cost`, his family
mapping of model ids to names in `modelLook` (`MODELS` is gone here), and his palette item
`profile` in `NewDesign.tsx` (the page is reached from the profile menu only). The profile page
itself is imported: see "The designer's profile page" above. The desktop shell's icon files of
the same commit (`apps/desktop/assets`, `Yolren.icon`, `scripts/icons.js`, the
`electron-builder.yml` icon line, `dockIcon`) are brought in separately.

From yolren's history between `af9d962` and `1a6e64e`: his merged `unfinished/*` pull requests
#3 to #13 (eleven commits, 170 files). Much of them came here earlier as his tastecode pull
requests #2773 to #2800; the rest is not here (among others `FilePeek`, `Integrations`,
`LinkMenu`, `MentionMenu`, `PullRequestActions`, `Sessions`, `chat/FileChip`,
`chat/SitePreview`, `chat/worktree`, `drafts`, `links`, `repo`).

`packages/mac-glass` (his macOS Liquid Glass addon, 6 files) is not in this repository: the
scaffold imported it and the desktop step removed it. His own switches leave it off, and on
Windows `@electron/rebuild` failed compiling it against AppKit.

His root `package.json`, `README.md`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`,
`.prettierrc.json`, `.prettierignore`, `.oxlintrc.json`, `.npmrc`, `.gitignore`,
`.gitattributes`, `tools/dev.js`, `apps/desktop/src/main`, `apps/desktop/src/preload`,
`apps/desktop/scripts`, `apps/desktop/electron-builder.yml`, `apps/desktop/package.json` and
`apps/desktop/tsconfig.json` (20 files). His prettier settings equal dev's. His oxlint config
enables no extra rules, so the root `.oxlintrc.json` turns dev's `anti-slop` rules off for the
imported paths instead of rewriting his code.

## Applying a later push

It was run once, for yolren `551b32f` (2026-12-17). His repository is not a remote here: the
three-way merges took his blobs with `git -C <his clone> show` and `git merge-file` instead of
`git apply -3`, and his style sheets needed a port keyed by selector (above). `<old>` is the last
imported commit (top of this file), `<new>` the commit of his to import: use its SHA, not the
moving branch name.

1. **Start clean.** Work on a new branch from the integration branch with a clean working tree:
   `git apply -3` works on the index as well, stages what it applies, and refuses a file whose
   working copy differs from the index.
2. **Fetch and look.** `git fetch origin luneri-dev`, then `git log --stat <old>..<new>` and
   `git diff --name-status <old> <new>`. Compare the files he touched with the lists above:
   a file that is unchanged here applies cleanly; one under "Edits to his files" may conflict;
   one under "Removed here" or "Not imported" is handled by hand (steps 5 and 6).
3. **Apply per mapped folder.** From the repository root, in Git Bash (its pipes and `>` pass
   bytes unchanged):

   ```
   git diff --binary --relative=apps/web/ <old> <new> | git apply -3 --directory=apps/ui/
   git diff --binary --relative=packages/contracts/ <old> <new> | git apply -3 --directory=packages/host-contracts/
   git diff --binary <old> <new> -- apps/desktop/src/host/ ':!apps/desktop/src/host/chat/' ':!apps/desktop/src/host/agents/' | git apply -3
   git diff --binary <old> <new> -- apps/desktop/native/sim-input.m | git apply -3
   ```

   - `--relative=<his folder>/` drops his folder from the paths and `--directory=<ours>/` puts
     ours in front; the desktop paths are the same on both sides.
   - `--binary` is needed for his pictures (`src/assets/**/*.png`): without it they come as
     "Binary files differ", which `git apply` can't apply.
   - `-3` merges three ways, with his `<old>` version as the base (the fetch brings its blobs):
     where his change and ours touch the same lines, the file gets `<<<<<<< ours` /
     `>>>>>>> theirs` markers and stays unmerged.
   - A folder he didn't touch gives an empty diff, and `git apply` says
     `No valid patches in input`: nothing to apply.
   - If a command stops with `error:` (`patch does not apply`, `does not exist in index`), it
     applied nothing, not even the conflicts. Leave that file out with `':!<his path>'` after
     the `--` (add `--` to the first two commands), run the command again, and handle the file
     by hand (step 5).

   His `CLAUDE.md` and `tsconfig.base.json` have other names here, so merge them file by file,
   with `<tmp>` a folder outside the repository:

   ```
   git show <old>:CLAUDE.md > <tmp>/design-old.md
   git show <new>:CLAUDE.md > <tmp>/design-new.md
   git merge-file -L ours -L his-old -L his-new apps/ui/DESIGN.md <tmp>/design-old.md <tmp>/design-new.md
   git show <old>:tsconfig.base.json > <tmp>/tsconfig-old.json
   git show <new>:tsconfig.base.json > <tmp>/tsconfig-new.json
   git merge-file -L ours -L his-old -L his-new tsconfig.luneri.json <tmp>/tsconfig-old.json <tmp>/tsconfig-new.json
   ```

   `git merge-file` leaves conflict markers in the file and exits with the number of
   conflicts. Copying his `CLAUDE.md` over `apps/ui/DESIGN.md` would drop our edit to it.

4. **Resolve conflicts.** In his files they arise only in the files listed under "Edits to his
   files": everything else of his is byte-identical to `<old>` here (add/add conflicts with our
   own files: step 5). For each one, keep his change and
   apply our edit again as its entry describes; `git diff <old> <new> -- <his path>` shows his
   change, and `git diff <old>:<his path> HEAD:<our path>` shows our whole edit (`HEAD` is still
   the commit you started from until you commit). Then `git add` the file. Where his change
   makes our edit unnecessary, drop the edit and its entry.
5. **Files he adds, deletes, or changes where we removed them.**
   - A file he adds comes in as a new file. One at a path that is already ours (see "Path
     mapping") comes in as an add/add conflict: rename ours, then take his.
   - A file he deletes is deleted when it is unchanged here. One we edited stops the command
     with `patch does not apply`: leave it out as in step 3, delete it by hand, and move our
     edit to wherever his code went.
   - His `host/chat/**` and `host/agents/**` are left out above. Read
     `git diff <old> <new> -- apps/desktop/src/host/chat/ apps/desktop/src/host/agents/`. His
     `agents/cli.ts` lives on as `host/tools.ts`: port his change there by hand and keep its
     process handling (`spawnCli`, `spawnOwned`, tree kill). The rest has no counterpart here,
     because the server owns chats and agent accounts. A new `chat.*` or `agents.*` message in
     his contracts goes to the engine (`apps/ui/src/engine/index.ts` routes those families by
     prefix; the host never sees them), so the engine has to answer it from the server.
6. **Files that are not imported.** Read `git diff <old> <new>` for each of them. Changes in his
   `apps/desktop/src/main` or `preload` that his interface depends on (for example something
   new on `window.yolren`) are carried into our desktop shell (`apps/desktop/src/main.ts`,
   `preload.ts`, the `luneri-*` modules) by hand.
7. **Dependencies.** His `apps/web/package.json` and `packages/contracts/package.json` come with
   the patches (conflicts there sit next to our name, version, scripts and dependencies). Bring
   dependency changes from his root and `apps/desktop/package.json` into ours by hand (for
   example, the desktop keeps the server's `node-pty` `1.2.0-beta.15` where his had
   `1.2.0-beta.18`). Then run `pnpm install` with pnpm 11.8.0 to update `pnpm-lock.yaml`. A
   package with an install script runs it only when listed under `allowBuilds` in
   `pnpm-workspace.yaml`. A new runtime dependency of `apps/ui` also goes into
   `licenses/direct-runtime-dependencies.json` and `THIRD_PARTY_NOTICES.md`
   (`pnpm licenses:verify` checks them).
8. **Check.** `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm build`, then exercise the
   interface with `pnpm dev`. A change to his contracts can show up as type errors in
   `apps/ui/src/engine/`.
9. **Record.** Put `<new>` in "Last imported commit" at the top of this file and in
   `apps/ui/CLAUDE.md`, and update "Edits to his files": entries whose edit changed, new edits,
   removed ones, and the counts.
