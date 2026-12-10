# Release notes draft: the release after 0.5.1

Draft for Leon, written 2026-12-10 from `dev` at `1036fae8d`. Every word users see is Leon's
to change. The repository had no release-notes file: until now the notes were written straight
into the GitHub release body (see `gh release view v0.5.1`). This file follows the form of the
0.5.1 notes (New, Fixes, Update, Downloads, Verification) so its first part can be pasted into
the release body.

- The version number is not chosen (Leon's call; 0.6.0 is proposed). It is written `<version>`.
- The product's new name is not decided. The text uses "TasteCode", as today.
- Only merged pull requests are described. The second part, "For Leon", is not for the release
  page: it lists what was not seen working in a packaged app, and where each claim comes from.

---

## New

- **A new interface.** TasteCode looks and works differently: a new sidebar, chat, chat box,
  right panel and Settings. Your chats, projects, accounts and limits are the same ones, read
  from the same place on your computer.
- **Chats.** Code in replies is coloured by language, with Wrap and Copy. Pictures an agent
  names in its reply show in the chat and open in a viewer. Messages waiting for the running
  turn can be sent now, edited, moved or removed. A chat can be restored to before a message,
  with Undo. What you typed in a chat box stays with that chat, also after a restart. A chat
  can be copied as Markdown from its menu in the sidebar.
- **Chat box.** Type `$` for skills and `@` for MCP servers. Creatify and voice dictation are
  in the chat box.
- **Agents and accounts.** Add, install and update agents from Settings, hide models you don't
  use, and pick the Fast tier where an agent offers it. A failed chat can carry on in another
  agent, or as another signed-in account of the same agent. Helpers (sub-agents) an agent starts
  show in its chat and in a Helpers panel (Ctrl Shift H, ⇧⌘H on Mac); they can run on another
  account of the same agent, with a switch in Settings.
- **Projects and Git.** Switch a folder's branch from the chat box, start a chat in a private
  checkout, and commit, push and open a pull request from Changes. Pull requests can be merged
  and reviewed from TasteCode. Chats can be archived; pins are kept with your chats, and
  projects have their own menu with Rename.
- **Settings.** Every agent's MCP servers and skills in one place, with sign in, sign out,
  reconnect and remove per server. A usage page by agent, model and account over a period you
  choose. Feedback from the app.
- **Browser.** The chat's agent can use the Browser in the right panel, and you can stop it
  from the bar above the page.
- **While agents work**, your computer does not go to sleep (the screen still may). This ends
  a minute after the last agent stops.
- **Faster start.** The chat box is ready sooner when TasteCode starts.

## Fixes

- A turn cut off by quitting TasteCode ends as stopped, with its real duration.
- Codex says why it refused to start instead of only an exit code.
- Grok keeps its full model list when a check runs while Grok is signed out.
- Cursor turns no longer show twice, and Cursor's tool calls show in the chat.
- A Claude Code chat whose background tasks were lost when its process ended tells the agent
  about them with your next message.
- The window no longer grows a few pixels on every start.
- The recovery screen's Reload works.
- A project in a folder named like a temporary folder is treated as a normal project.
- The helper script for MCP servers is written again when the system removed it.

## What changes when you update from 0.5.1

Kept: every project and chat with its full history, your accounts and their sign-ins, each
chat's own model, effort and permission choice, pinned chats, the models you hid, the defaults
for new chats, unsent text in chat boxes, the code-wrap choice and which chats notify you.

Not kept, set again once: the dark theme (the new interface is light only for now), font size
and code font, accent colour and window background, your display name and picture, the order
of projects in the sidebar, the effort you picked per model and the permission you picked per
agent, terminal height and panel widths. The names you gave your accounts in 0.5.1 are not
shown.

## Known problems

- The note "not signed in" can cover the last line of a chat.
- With the right panel open and a narrow chat, the chat box's buttons can overlap.
- A chat you already read can show as new again after a restart.
- Search (Ctrl+K) can find text inside an agent's tool calls and open a chat where the find
  bar then shows nothing.
- A server shared through a project's `.mcp.json` is labelled as Claude Code's own in "Every
  agent's servers".
- Rarely, a program an agent started keeps running after TasteCode quits.

## Update

Existing installations update on their own: TasteCode checks shortly after start and every
hour, downloads in the background and installs when you quit, unless a chat is still running.
You can also use **Settings > About > Check for updates** and **Restart to update**.

## Downloads

- [Windows x64 installer](https://github.com/Leonxlnx/tastecode/releases/download/v<version>/TasteCode-<version>-win-x64.exe).
  This build is unsigned, so Windows may show an unknown-publisher warning.
- [macOS Apple Silicon installer](https://github.com/Leonxlnx/tastecode/releases/download/v<version>/TasteCode-<version>-mac-arm64.dmg),
  signed and notarized.
- [macOS Intel installer](https://github.com/Leonxlnx/tastecode/releases/download/v<version>/TasteCode-<version>-mac-x64.dmg),
  signed and notarized.

## Verification

All installers were built from `<full commit SHA>`.

SHA-256:

```text
<sha256>  TasteCode-<version>-win-x64.exe
<sha256>  TasteCode-<version>-mac-arm64.dmg
<sha256>  TasteCode-<version>-mac-x64.dmg
```

---

# For Leon (not for the release page)

## Not yet verified

QA ran on unpacked Windows builds (`dist:dir`, the dev edition, which offers every provider)
with copies of real data. Nothing below was seen working in a release-edition installer
(`dist:release`), nor after a real update of an installed 0.5.1 through its updater. macOS was
not tested at all. Drop a line from the notes if it is not seen working by Monday.

- Not seen in any packaged app: Helpers on another account and its switch (#2729, #2757; fake
  server only), carry on as another account (#2756; fake server only, 5 of 6 flow checks),
  the agent reading its plan limits (#2750), Copy as Markdown (#2753), keeping the computer
  awake (#2561), the lost background-task note (#2591), the MCP bridge rewrite (#2710), the
  temporary-folder project (#2468), Grok's model list fix in its new path (#2771: symptom gone,
  the new code path not reached).
- No real Claude Code or Codex turn in QA (Claude at its weekly limit, Codex not signed in):
  everything about those two agents in the new interface (models, approvals, questions,
  helpers, Fast, restore) is unverified with a live agent. Grok, Cursor and OpenCode had real
  turns; OpenCode is not in release builds.
- Agent browser (#2725): passed with Grok and Cursor only; with Claude Code or Codex not run.
- Dictation, the usage page, feedback (needs the inbox key in the build), branch switch with a
  real repository's PRs, commit/push/PR from Changes, PR merge and review: built and covered by
  the packaged flow script (78 flows), no real-use QA verdict.
- Phone pairing (#2717) is left out of this list on purpose: phone access is off unless
  `HARNESS_PHONE_ACCESS=1` is set, so a normal user does not see Settings > Phone. Whether that
  stays so for the release is your call.
- "Kept / not kept" is from QA run 2 (pure 0.5.1 data) plus the fix verdicts of round 2
  (#2726, #2731, #2733 partly, #2745, #2746, #2752). #2733 (new chats start on the saved
  defaults) and the hidden-model part of #2731 in the picker were NOT checkable (Claude signed
  out in the copy).
- Going back: the official 0.5.1 binary read data written by the new build (QA run 2 and Part
  2, server only). Not a promise for the notes; the updater never downgrades.

## Where each line comes from

| Line                                                                    | Source                                                                                     |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| New interface; same data                                                | #2712; qa.md "Upgrade-safety verdict", run 2 numbers                                       |
| Code colours, pictures, viewer                                          | #2713                                                                                      |
| Waiting messages, restore with Undo                                     | #2722; #2751 QA round 2 PASS                                                               |
| Typed text kept per chat                                                | #2752 QA round 2 PASS                                                                      |
| Copy as Markdown                                                        | #2753 (in #2801)                                                                           |
| `$` / `@` pickers, Creatify, dictation                                  | #2715                                                                                      |
| Add/install/update agents, hide models, Fast, continue in another agent | #2723                                                                                      |
| Carry on as another account                                             | #2756 (in #2801)                                                                           |
| Helpers panel; helpers on other accounts                                | #2714; #2729, #2727, #2757 (in #2801)                                                      |
| Branch switch, private checkout, PR merge/review                        | #2718; #2764 QA round 4 FIXED                                                              |
| Commit, push, PR from Changes                                           | #2720                                                                                      |
| Archive, pins, project menu                                             | #2719                                                                                      |
| MCP servers and skills of every agent                                   | #2721; #2557, #2558, #2621                                                                 |
| Usage page, feedback                                                    | #2716                                                                                      |
| Agent uses the Browser                                                  | #2725, #2741 (QA T14-T16 3 of 3)                                                           |
| Computer stays awake                                                    | #2561                                                                                      |
| Faster start                                                            | #2744 QA round 2 and 5 PASS                                                                |
| Turn cut off by a quit                                                  | #2761 QA round 5 FIXED                                                                     |
| Codex says why                                                          | #2763, #2769 QA round 5 FIXED                                                              |
| Grok model list                                                         | #2771                                                                                      |
| Cursor shown twice, tool calls                                          | #2743 QA round 2 PASS; #2739                                                               |
| Lost background tasks                                                   | #2591                                                                                      |
| Window growth                                                           | #2765 QA round 4 FIXED                                                                     |
| Reload on the recovery screen                                           | #2766 QA round 4 FIXED                                                                     |
| Temporary-folder project                                                | #2468 (in #2801)                                                                           |
| MCP helper script                                                       | #2710 (in #2801)                                                                           |
| Kept on update                                                          | #2726, #2731, #2733, #2745, #2746, #2752, #2719; qa.md bug 3 server-side per-chat settings |
| Not kept on update                                                      | qa.md bug 3 (rest after #2746), bug 8                                                      |
| Known problems                                                          | qa.md bugs 5, 22/39, 16, 33, 37; decisions.md section 7 13:39 (quit leftovers)             |

## Wording choices left to you

- Whether to name Luneri as the designer of the interface.
- Whether to list the "not kept" settings at all, and whether the light-only interface needs
  its own line for users of 0.5.1's dark theme (dark mode PR #2755 is closed, not merged).
- Whether the known problems belong on the release page.
