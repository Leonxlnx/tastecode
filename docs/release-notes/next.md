# Release notes draft: 0.6.0

Draft for Leon. Written 2026-12-10 from `dev` at `1036fae8d`, brought up to date on 2026-12-12
(`05ef2bb2f`, `7dde4e57a`, `49cf5ba88`) and on 2026-12-14 for version 0.6.0 from `dev` at
`24e34cc0a`, then checked line by line against `dev` at `7fdef8d92` (the 42 pull requests of
the night to December 14 included) and brought to `dev` at `68c9adceb` with QA round 10's
findings, then to `dev` at `9c49d68c4` (the second fix round, #2959 to #2968), and on
2026-12-15 its known problems checked against `dev` at `d2dd694e9` (the night to December 15,
#2979 to #3011). Every word
users see is Leon's to change. The release is cut from `dev` with the new interface
(`apps/ui`); the latest public release before it is v0.5.1. Until 0.5.1 the notes were written
straight into the GitHub release body (`gh release view v0.5.1`); this file keeps their form
(New, Fixes, Update, Downloads, Verification), so everything above the line "For Leon" can be
pasted into the release body of v0.6.0.

- The version is 0.6.0 (PR `chore(release): 0.6.0`, chosen by the coordinator).
- The product is called Syntax since #2836. The text says "TasteCode" only where it names the
  0.5.1 app that updates, the old taskbar name, or the download file names.
- Only merged pull requests are described, but for the work on a tester's feedback of 2026-12-30:
  it has no numbers yet, and its source reads "tester feedback, 2026-12-30", and for the round
  after it, "round of 2026-12-31", with its second part and the night to 2027-01-01 as "round of
  2027-01-01". Fixes of things that are new in this release are folded into
  their feature's line, not listed as fixes: 0.5.1 users never met those bugs.
- The second part, "For Leon", is not for the release page: it lists what was not seen working
  in a packaged app, and where each line comes from.

---

## New

- **Syntax.** TasteCode is now called Syntax. Your chats, projects, accounts and settings stay
  where they were, and updates keep coming from the same place.
- **A new interface.** Syntax looks and works differently: a new sidebar, chat, chat box,
  right panel and Settings. Your chats, projects, accounts and limits are the same ones, read
  from the same place on your computer.
- **A first start that sets you up.** Syntax asks a few short questions, one at a time: which
  agents you use, how it should look, when to notify you and which chats to bring along. One press
  installs an agent and goes on to its sign-in. On a Mac it is a small window of Liquid Glass that
  grows into Syntax. Skip it whenever you like; Settings › General replays it.
- **Chats.** Code in replies is coloured by language, with Wrap and Copy. Pictures an agent names
  in its reply show in the chat and open in a viewer. A chat shows that it is working from the
  moment you send, and Stop works from then on, also while you write. A message you send while your
  computer is busy or the connection drops goes on by itself. Messages waiting for the running turn
  can be sent now, edited or removed. A chat can be restored to before a message, with Undo; only
  the files that chat changed are put back. What you typed in a chat box stays with that chat, also
  after a restart or a crash. A chat can be copied as Markdown from its menu in the sidebar. Web
  links in replies open in the app's Browser, and file names open in Files at their line. Agents
  can draw charts, steps and comparisons in the chat. Answers stream in at an even pace, and read
  from the right in Arabic, Hebrew and Persian. A finished turn is your message, one line for the
  work and the answer: open the line for the story, a step for its command. A step says what its
  command is for, and every agent's tools read as plain words. Agents answer in a sentence
  or two and draw the rest where that says more: several small tiles at once, a countdown, a
  headline, and buttons that answer for you. You understand it without reading anything above it.
  An agent may think for as long as it needs: the
  chat says that something is wrong only when that is known, a command past its time limit, with
  Stop beside it, or no internet connection. A Grok Build turn that loses its connection goes on by
  itself, also after hours of work. A turn cut off by closing Syntax can be continued with
  one click, and work that goes on after a restart reads as one turn. So does work an agent goes
  on with by itself, when a command or a subagent it left running is done: one Worked for per
  message of yours, with all of the time, and the newest answer under it. While an agent works,
  one line says for how long and after how many steps, and opens to what it did before; only its
  newest steps are in sight. Its tasks over the chat box are one line, too: the one it is on and
  how far it is. Tasks that were finished for an earlier message are no longer listed. Chats that a crash or an
  update cut off go on by themselves when Syntax is open again within 12 hours, but not after you
  quit, and not a chat you stopped. So Update now no longer has to stop your chats: it says how
  many go on and how many wait for you. Settings › Agents › Continue after a restart turns that
  off. Point at a message to see when it was sent, or at an answer to see when it ended. New chat
  says when no agent is set up yet, and a chat of an agent this version doesn't offer stays
  readable and says so.
- **Chat box.** Type `$` for your skills and MCP servers, in one list that also searches a
  server's tools. What you pick stands in your message as a small chip with its logo, and it works
  with every agent, not only Codex. A server that needs a sign-in or is turned off says so, with
  the button that helps. Type `/` for commands, in groups: Syntax's own, your saved prompts, yours
  and the agent's. Voice dictation is in the chat box. `/status` shows the chat's account, limits
  and context, and `/goal` keeps a goal in sight. Pick the account a chat runs on right in the
  chat box, also while its agent works, and the `/` menu lists that account's own commands. The
  box stays on one row in a small window.
- **Memory.** Say "from now on, no semicolons" in a chat, and every agent is told so from then on,
  in this project or in all of them. Only your own words are kept, and the chat says what was, with
  Undo and a way to have it hold in every project or only in this one. Settings > Memory has all of
  it, each project under its name: add a sentence, change it, move it, take it away, or turn it all
  off. A project's menu and a chat's info lead there. Projects have their menu behind three dots as
  well now, not only behind a right-click.
- **Folders in the sidebar.** Put projects into folders, and folders into folders, up to four deep.
  Drag them there, or use Move to folder in their menu. New project inside makes one right there,
  and folders dropped from Explorer or Finder onto a folder go into it. A folder has a name, an icon and a color,
  and says when something runs in it while it is closed. Deleting one deletes no project and no chat:
  what was in it moves up.
- **Context.** Write down once what agents should know about a project: what it is, who it is for,
  what to watch out for, and which files matter. Do it for a folder, and it holds in every project in
  it. Every agent gets it with your next message, also in chats that are already going. Context in a
  project's or a folder's menu opens it, and a chat's info says what holds there.
- **Questions.** The Mode menu turns an agent's questions off or on, and sets how long one waits
  for you. With no answer by then, the agent is told so, decides and carries on, and the chat
  says so. Without a time set, it waits as long as it takes.
- **Models.** Rest on a model in the picker to see how far it can think, what it costs beside the
  others, its context window and its extra modes. Ultracode is the end of the effort slider, and
  Settings › Appearance has a color for the picker, the slider and Send, or one for each model.
- **Agents and accounts.** Settings has an Accounts page: every sign-in with its name, plan and
  limits. Agents keeps versions, models, connections and skills. The + there lists the agents you
  can add, those on your computer first, and an install from Settings shows what it will run
  before it does. Update all brings every agent up to date with one press, and waits for chats
  that are still working. Hide models you don't use, and pick the Fast tier where an agent offers
  it. Name your accounts, and switch a chat's account from the chat box, also while the agent
  works. A failed chat can carry on in another agent, or as another signed-in account of the same
  agent. An agent can hand a part of its work to your other agents, until you switch that off in
  Settings. When a turn stops at a usage limit, a card says in large figures how long it takes
  until the account is back, beside its agent's logo in dots that fill as the time passes. Switch
  account goes on in the same chat, also with another agent, and Syntax lets you know when an
  account runs out. A chat says when it is still starting its agent, and an agent gets the time it
  needs to start on a busy computer.
- **Subagents, workflows and commands.** Everything that works beside a chat is in one list, the
  Tasks tab (Ctrl Shift T, ⇧⌘T on Mac). You see at a glance what is a subagent, a workflow, a
  command or a scheduled chat, on which model it runs, what it does now and how it ended. What
  needs you comes first. A workflow opens to its phases and its single agents. One you stopped says
  so and isn't called failed. Go to one's place in the chat, or stop one or all where the agent can
  do that (Claude Code and Codex). They can run on another account of the same agent, with a switch
  in Settings. What runs now stands on top, then the chat's to-do list, then what ended by day,
  also after a restart. A task that failed says so, with the reason where there is one, whichever
  chat it belongs to; where an agent doesn't say how a task ended, it has no check mark. Open a
  task to see what it printed last. A command is named by what it does, such as Dev server, with the
  exact line one press away. What goes on after an answer stands under it as a small card that opens
  to each one's name.
- **Projects, Git and pull requests.** Switch a folder's branch from the chat box, start a chat
  in a private checkout, and commit, push and open a pull request from Changes. Changes says
  when Git isn't installed, and offers Start a repository here in a folder without one. A new
  project made on a computer without Git says it was made without a repository. A
  commit Git refuses for want of your name and e-mail shows the two commands that set them. Pull
  requests can be merged and reviewed from Syntax. Changes shows a pull request's checks and
  review, and Fix CI hands a failed check to the chat's agent. Comment on lines in Changes and
  send the comments to the chat. Chats can be archived; pins are kept with your chats, and
  projects have their own menu with Rename. Changes and Files stand as you left them when you come
  back to a project, and Files shows what an agent makes while it still works. A side chat and
  what you typed in it are there again after a restart.
- **Chat info.** The right panel lists what a chat runs on, where it works, how full its context
  is, what is left of your plan, what it used, its tasks and the files it changed.
- **Settings.** Settings opens as a window over the app, with its pages in a sidebar, and every
  setting says in a line what it does. Start typing to find one. General sets what every new chat
  starts on: model, effort and permissions, each the last you used until you choose one, and
  whether it works in your folder or in a copy of its own. Each agent has a page with its models,
  connections and skills, Claude Code's too. Write a prompt or a schedule on one sheet and choose
  the rest in one line. Set up installs an agent and signs you in. Schedules has a few ideas to
  begin with. Browser lists the pages you opened, kept on this computer only. A project keeps the
  icon you gave it. Connections and Skills list the agent's own MCP servers and skills, with sign
  in, sign out, reconnect, turn off and remove per server. Add Notion, Linear, Supabase and
  other known servers with two clicks, and switch one off without losing it. New skill and Move to
  Trash are not there yet. Browsers, connections and code editors carry
  their real logos. Usage shows what is left of your plans, and what you used over a period you
  choose, by agent, account and model, in tokens where a model's price isn't known. Feedback from
  the app. About can keep a diagnostics log on this computer and open its folder, and opens the
  folder of the open-source licences. Over the chat box stands a large clock: double-click it to
  change its letters, size and color, or to have words there in dots or between Syntax's braces
  instead, your own or ones your agent suggests. Or let your agent draw something for it: say what
  you want, a sleeping pixel cat or the days until New Year, choose the model that draws, and it
  shows up there.
- **Your own look.** Settings › Appearance shows the app in small, with everything you choose.
  Light and dark are pictures to press. Switch on Picture behind the app for clouds, by day and by
  night, or use a picture of your own, behind New chat or behind your chats and the sidebar. The
  words stay readable by themselves; you can dim it, blur it and move it. Glass lets what is
  behind the window shine softly through the sidebar (Windows 11 and macOS). Choose the font for
  code. Reset puts the whole page back, with Undo.
- **Notifications that arrive.** Syntax tells you inside the window when another chat is done or
  needs you. An agent can ping you when something is ready or it needs you. On Windows 11, a ping
  or a question also comes up while Do not disturb is on, once you allow it. If your system still
  keeps one back, Syntax tells you and opens the right page. Choose what you hear about: done,
  needs you, errors, with a sound or without.
- **Skills that come with Syntax.** tasteskill is now 2.6.0 (design-taste-frontend, for
  websites) and cinetic 3.0.0: the cinetic Remotion kit (needs Node 22 and ffmpeg) and the new
  cinetic-studio, for launch films and motion graphics with their music and sound (its tools
  need Python 3.10 and ffmpeg). earshot, sound effects made in code, is new.
- **Browser.** The chat's agent can use the Browser in the right panel, and you can stop it
  from the bar above the page. The Browser keeps your sign-ins, runs Chrome extensions, asks
  before a site uses the camera, microphone or notifications, saves downloads, and can find
  and zoom. Clear browsing data also forgets what you allowed sites to do. Pages the agent
  opens run in a browser session of their own, without your sign-ins, site data or extensions,
  and empty at every start; the address bar says Agent on such a page, and pressing Enter on
  its address keeps it there. A pop-up a site opens when you click, such as a sign-in window,
  opens as a small window of its own, and a page that asks for a window without a click gets
  none. A page that crashed or stopped responding says so, with Reload, and a page that fails
  to load says why in plain words.
- **The Mac's menu bar.** It now has what the app can do, with the keys that work and a check mark
  on what is on: your last chats under Go, everything a chat's own menu does under Chat, the
  model, effort and mode under Agent, the right panel's tools under View, and the open tabs under
  Window. ⌘W closes a tab and ⇧⌘W the window.
- **Tabs.** A tab at the top can also be a Browser or a Terminal. Open one from the palette
  (New Browser tab, New Terminal tab), or move the Browser pane's page up with Open in a tab.
  The + still opens a new chat. Tabs come back after a restart in their order. With the focus on
  the tabs, Ctrl+Shift+PageUp and PageDown move a tab, and Escape puts a dragged tab back.
  Ctrl+Alt+T (⌥⌘T on Mac) brings back the tab you closed last.
- **Sidebar order.** What works or waits for you stands on top, then the chats used last, and no
  row moves away as you reach for it. The chat you open is brought into sight. Drag a chat to a
  new place in its project, or a project to a new place; Alt+Up and Alt+Down do the same. The
  order stays after a restart. Pinned chats, and every chat in Activity, Timeline and All chats,
  show their project under their name: press it to start a new chat there or to go to another one.
  A project leaves the list while its only chats are pinned.
- **Several chats at once.** Select several chats and pin, archive, mark, snooze or delete them
  together, with one Undo. Ctrl click (⌘ on Mac) now selects a chat; the middle mouse button opens
  it in a new tab. Rename a chat from its title, its tab or with F2. Drop folders anywhere in the
  window to open them as projects.
- **Your other computers.** Let one computer work for another: turn it on with one switch in
  Settings › Devices, paste the code on the other one and choose what it may run there. It works
  on the same Wi-Fi, anywhere else with Tailscale on both, and changes over by itself.
- **Computer use (Windows).** An agent can look at your screen and click, type and scroll, once
  you turn it on in Settings › Agents; it is off until then. An agent asks before it first uses
  the computer in a turn, unless you chose Always for that chat, and only the window on your
  computer can allow it, not a paired phone. While an agent uses the computer, a small pill at
  the top of the screen says so, and Ctrl+Alt+Esc or Stop ends it. If another app holds
  Ctrl+Alt+Esc, computer use is off for that turn and the chat says so. A message that reaches
  the chat from somewhere else ends the action under way and asks again.
- **While agents work**, your computer does not go to sleep (the screen still may). This ends
  a minute after the last agent stops.
- **Faster start.** The chat box is ready sooner when Syntax starts.
- **Many small things.** Long names and long prompts have room in the chat box. In a small window a
  waiting message can be read, and notices show while the sidebar is closed. Settings says what
  went wrong next to where it did, and Escape leaves the form you are in before it closes Settings,
  and asks first when you have written something. Lists, menus and wide tables fade out softly
  where there is more to see. Times read the same in every list, and shorter in the sidebar, so
  that names have room. The next schedule stands first, and Search says while it is still looking.

## Fixes

- A turn cut off by quitting Syntax ends as stopped, with its real duration, and after the
  restart its chat reads Stopped in the sidebar, not failed or new.
- A chat whose project folder was moved or deleted says so and names the folder, instead of
  sending you to check the agent's installation.
- When another program holds the port Syntax's server needs, the window says so, with Retry,
  instead of trying to connect for ever. A message typed meanwhile stays in the chat box.
- Codex says why it refused to start instead of only an exit code.
- When Claude Code or Codex can't start, the chat says which agent, its exit code and the last
  line the program wrote, if it wrote one, and points to Settings › Agents. If the agent isn't
  installed, it says that.
- When Claude's service refuses a Claude Code request (for example a rate limit or an
  overload), the chat shows it once, as an error in a sentence, instead of as Claude's answer.
- Grok keeps its full model list when a check runs while Grok is signed out.
- Cursor turns no longer show twice, and Cursor's tool calls show in the chat.
- A Claude Code chat whose background tasks were lost when its process ended tells the agent
  about them with your next message.
- The window no longer grows a few pixels on every start, and it shows up even when its page
  never reports that it is ready.
- The recovery screen's Reload works.
- A press on an older notification opens its chat, also after a restart. A notification goes once
  you have seen the chat. Stopping a chat yourself no longer says it finished.
- Rows in Settings and in the panel no longer melt together when you hover beside the chosen one.
- A project in a folder named like a temporary folder is treated as a normal project.
- The helper script for MCP servers is written again when the system removed it.
- A chat on a second account lists that account's skills, MCP servers and commands, not the
  default account's.
- A server shared through a project's `.mcp.json` is no longer labelled as Claude Code's own.
- A side chat with no model picked starts on the agents' default.
- One broken connection to a program, or another error nobody expected, no longer ends every
  running chat at once.
- A Codex session that ran for weeks, with a file of many gigabytes, no longer fills the memory
  until everything stops. Syntax reads it in parts until all of it is in the chat, and a message
  you send meanwhile doesn't wait for that.
- Codex sessions that Codex has compressed, which it does with those nobody used for a week, can
  be brought in, read, continued and moved to another account. In a project whose sessions
  you chose in an earlier import, they wait in the next import's list.
- Runs that other programs start through Codex no longer show up as chats. They can still be
  brought in from Settings, Import chats.
- Going back to before a message in a very long chat holds up your other chats far less. Moving
  such a chat to another agent, or opening a side chat from it, no longer takes all of it into
  memory: the agent gets the newest part, and what you asked first.
- While an answer comes in, Page Up, Home, the arrow keys and the middle mouse button scroll the
  chat up, and it keeps to the end while you type a long message.
- A new chat's name says what it is about, instead of repeating how the name was asked for.
- A session you forked in the terminal shows in a project you imported before.
- Stop also ends an agent that doesn't react to it and can't open its saved sessions; the chat
  goes on with your next message.
- On a Mac, agents are found in folders that only your terminal knew, such as those of MacPorts
  and Nix or one of your own.
- Agents, terminals and scripts no longer get Syntax's own variables, such as its data folder and
  its port.
- On Windows, black console windows no longer pop up while agents work, also when an agent's
  background script starts programs of its own. Ask an agent to open a terminal, and it shows.
- Searching a very large history for a common word no longer holds up everything else.
- Claude's plans go by their new names: Ultra, which was Max 20x, and Max, which was Max 5x.
- Usage knows what GPT-6.3 Astra and the Gemini 4 models cost, and that GPT-5.6 Sol is back at its
  full price since December.

## What changes when you update from 0.5.1

Kept: every project and chat with its full history, your accounts with their names and
sign-ins, each chat's own model, effort and permission choice, pinned chats, the models you
hid, the defaults for new chats, unsent text in chat boxes, the code-wrap choice, which
chats notify you, and the order you dragged projects and chats into in the sidebar.

Different: an agent may now hand a part of its work to your other agents by itself, also if you
never chose. If you had switched that off, it stays off, and in Ask first it still asks each time.

Not there yet: a setting for the font of the app's own words and an accent colour for the whole
app. The size of the text in chats and the font for code are under Settings › Appearance. Ctrl
click (⌘ on Mac) on a chat in the sidebar selects it instead of opening a new tab. Not taken over:
your theme, your display name and picture, the effort you picked per model, the permission you
picked per agent, terminal height and panel widths.

After the update, a card at the foot of the sidebar says once that the app has a new look,
with a link to these notes.

On Windows, a taskbar pin made before the update keeps the old name "Taste Code" and still
starts Syntax. To see the new name, unpin it and pin Syntax again.

## Known problems

- A waiting message with a picture may offer no Edit when the chat's agent takes no pictures.
  Remove it and send it again.
- Rarely, a program an agent started keeps running after Syntax quits. When Syntax itself is ended
  by force on a Mac, its agents and their commands can run on until it starts again.
- The first time Syntax reads a very long Codex session can take some minutes. Until then its chat
  shows what it had, or its oldest part, and closing Syntax meanwhile can make the reading start
  over.
- Going back very far in a very long chat, or its Undo, can still hold up the other chats for some
  seconds. After the Undo the messages can take some seconds to show again.
- Turning computer use on reaches chats started after that, not a chat whose agent is already
  running.
- Cursor can't ask first. With Ask first chosen, the chat box says so: Cursor runs without asking.
- Uninstalling Syntax keeps your chats, projects and settings on the computer.
- Computer use is for Windows only. There is no Linux build.

## Update

Existing installations update on their own: TasteCode 0.5.1 checks shortly after start and every
hour, downloads in the background and installs when you quit, unless a chat is still running.
You can also use **Settings > About > Check for updates** and **Restart to update**. After the
update the app opens as Syntax.

## Downloads

- [Windows x64
  installer](https://github.com/Leonxlnx/tastecode/releases/download/v0.6.0/TasteCode-0.6.0-win-x64.exe).
  This build is unsigned, so Windows may show an unknown-publisher warning.
- [macOS Apple Silicon
  installer](https://github.com/Leonxlnx/tastecode/releases/download/v0.6.0/TasteCode-0.6.0-mac-arm64.dmg),
  signed and notarized.
- [macOS Intel
  installer](https://github.com/Leonxlnx/tastecode/releases/download/v0.6.0/TasteCode-0.6.0-mac-x64.dmg),
  signed and notarized.

## Verification

All installers were built from `<full commit SHA>`.

SHA-256:

```text
<sha256>  TasteCode-0.6.0-win-x64.exe
<sha256>  TasteCode-0.6.0-mac-arm64.dmg
<sha256>  TasteCode-0.6.0-mac-x64.dmg
```

---

# For Leon (not for the release page)

## Not yet verified

QA ran on unpacked Windows builds (`dist:dir`, the dev edition, which offers every provider) with
copies of real data. Nothing below was seen working in a release-edition installer
(`dist:release`), nor after a real update of an installed 0.5.1 through its updater. macOS was not
tested at all in that QA; what was seen on it since stands below under 2026-12-30. Drop a line
from the notes if it is not seen working before the release.

- Added on 2026-12-14 from what merged into `dev` in the nights to December 13 and 14 (#2866
  to #2880, #2882, #2884 to #2889, #2895, #2896, #2899, #2900, #2878): the Browser's
  permissions forgotten with browsing data (#2869), no window without a click (#2871), Enter
  on an agent page's address (#2878), computer use ending an action when input comes from
  elsewhere (#2880), the `/` menu per account (#2875, #2886), the window showing without
  ready-to-show (#2885), the cut-off chat not listed as failed (#2884), the side chat's model
  (#2888), the Claude error shown once (#2868), the name Syntax and the taskbar line (#2836,
  #2872; taskbar from the A8 research, reports\w9-polish.md, not tested on a real pin). QA
  round 9 ran on `dev` at 07:00 on 2026-12-13 (packaged Windows copy, fake agents); the fixes
  after it were checked one by one in their PRs, not again together. Fixes for things new in
  this release (Changes' extra diff line, review paths, comment boxes, the Browser tab after
  its page closed, pop-up keys, the quit crash with an extension, computer-use control,
  `/goal`'s full stop, Enter while agents load, the Delete confirm) are not listed: 0.5.1
  users never had those.
- Checked line by line on 2026-12-14 against `dev` at `7fdef8d92` (42 pull requests of the
  night to December 14: #2899, #2878, #2892, #2902, #2893, #2908, #2904, #2883, #2907, #2905,
  #2912, #2906, #2910, #2898, #2921, #2913, #2914, #2915, #2911, #2917, #2920, #2919, #2933,
  #2918, #2928, #2937 with #2927, #2929 to #2932, #2935, #2936, #2938 with #2922 to #2924 and
  #2934, #2945 with #2940 to #2944, #2926). Added from them: working from the first send
  (#2933), Edit and Remove on waiting messages (#2920; Move is not on the card), account names
  and Rename (#2936), Git missing and Start a repository here (#2919), the diagnostics log in
  About (#2915), Connections and Skills per agent and what went with the old lists (#2921),
  the background on by default (#2928), the skills' versions (#2905, #2910; earshot was not
  in 0.5.1), "Agent" in the address bar (#2922), the stop key held by another app (#2914),
  the computer-use asking rule (#2913, broker unchanged), the moved project folder (#2911),
  the cut-off chat reading Stopped (#2935), the one-time card for people updating (#2926).
  The release-edition build of this `dev` and QA round 10 run after this pass; nothing added
  here was seen by the notes' author in a running app.
- Known problems, all removed on 2026-12-14 as fixed: the chip overlap (#2892), the note over
  the last line (#2893, #2927), the agent status in a narrow Settings window (#2898), the
  cut-off chat shown as new (#2935), the Browser not showing a tab's session (#2922), search
  finding tool-call text (#2917). Added: computer use switched on mid-chat (w9-inventory
  S06-03; `apps/server/src/agent-tools-mcp.ts:589` declares `listChanged: false`; decided for
  after the launch), Grok's Ask first (`packages/adapter-grok/src/capabilities.ts:10`
  `approvals: false`; the note from #2940), uninstall keeping data
  (`apps/desktop/package.json:161` `deleteAppDataOnUninstall: false`; w10-gaps LATER). Kept:
  the program left running after quit (w9-inventory S01-01, no change in `packages/proc`),
  Windows only / no Linux build.
- QA round 10 (release-edition build of `dev` at `7fdef8d92`, packaged Windows copies, fake
  agents; reports\w10-qa10a.md, w10-qa10b.md, w10-qa10c.md) confirmed every line added on
  2026-12-14 except two it could not or not always see: account names in limit notes (not
  checkable with the fake agent; the notes do not claim it separately) and Edit on a waiting
  message with a pasted picture (missing once in four tries; the general sentence stays).
  Known problems added from round 10, not fixed tonight: the held message after a Stop
  (qa10a BUG 1, 1 of 3, not reproduced in 10 more rounds; log lines #2955), the foot labels
  at 905 px with a panel (qa10a BUG 2), `$` in a custom agent's chat (qa10b BUG 4), two
  unnamed accounts on one plan (qa10b BUG 2), the empty Browser address (qa10b BUG 1, as
  round 9). Not listed, for Leon's list: File › Switch Project opens the chat search (qa10c
  BUG 6; the window menu shows on macOS only), an agent that cannot start reads "process
  exited with code 1" (qa10c BUG 2). Added from what landed after round 10's build: the port
  line (#2953), the no-agent and not-in-build notes (#2949, #2950, in #2954). Focus returning
  to the chat box (#2947) got no line. The commit without a Git identity (qa10c BUG 7) is
  fixed by #2957 (`apps/ui/src/engine/git/write.ts:33-40`) and has its line under Projects.
- Second fix round (dev `9c49d68c4`, #2959 to #2968): three known problems removed as fixed,
  each checked in the code: the foot labels at 905 px (#2967: the model name gives way with an
  ellipsis, `apps/ui/src/styles/desktop.css`), `$` in a custom agent's chat (#2963: the skills
  that come with the app, `apps/ui/src/engine/resources/service.ts`), two unnamed accounts on
  one plan (#2959: "Max", "Max 2", `nameOf` in `apps/ui/src/agents.ts`). Added: the start
  failure of Claude Code or Codex (#2962, `apps/server/src/agent-start.ts:59-68`; only those
  two adapters mark it), a new project without Git (#2965,
  `apps/desktop/src/host/projects.ts:69`), the licences folder in About (#2960). No line for
  #2964 (File › Switch Project opens the project picker; the window menu shows on macOS only)
  or #2961 (Edit on a waiting message with a picture; the general sentence covers it). None
  of these was seen running by the notes' author.
- QA round 11 (release-edition build of `dev` at `49aed8af2`, packaged Windows copies, fake
  agents; reports\w10-qa11a.md, w10-qa11b.md) and reports\w10-stop11.md changed three known
  problems. The held message after a Stop (qa10a BUG 1, qa11a BUG 2) is not what happens: the
  message was sent in 12 of 12 runs, 2.5 to 5 s after Enter (w10-stop11.md). What is wrong is
  the card's note: it follows whether a turn runs (`apps/ui/src/chat/ChatView.tsx:813-815`),
  so between two waiting messages, 0.5 to 1.2 s each, it says they wait until you send again.
  The line now says that. Added: no Edit on a waiting message with a picture when the chat's
  agent takes no pictures (qa11a BUG 1; `editable` in `apps/ui/src/chat/Queued.tsx` needs the
  picture's saved path; a picture row that was first in the card had Edit). Made exact: the
  empty Browser address (qa11b BUG 1; `submit` and `onBlur` in
  `apps/ui/src/panel/Browser.tsx`). Removed on 2026-12-15 as fixed: Enter on an emptied field
  now puts the page's address back and loads nothing, as Escape does (`submit` in
  `apps/ui/src/panel/Browser.tsx`, tests "Enter in an emptied address field").
- Known problems checked on 2026-12-15 against `dev` at `d2dd694e9` (the 13 pull requests of the
  night to December 15) and reports\w11-browser.md, w11-browser2.md, w11-qa12.md. Added: a
  crashed or hung Browser page gives no sign (w11-browser.md BUG 2; w11-qa12.md BUG 2, in the
  final build of `d82bc5d4e` and in final build 4 of `581195cd5`), and Reload never reloads a
  page in a busy loop (w11-browser.md BUG 3); both are fixed only in the draft #3005. Not added:
  a page that floods the app with requests. After #3008 the window's round trip in such a flood
  was 34 ms median of medians against 3 ms idle in w11-browser2.md's pairs (about ten times
  slower), and 4 to 18 ms medians at about 773 requests a second in w11-qa12.md's recheck of the
  final build of `d2dd694e9`; a page sending hundreds of requests a second is rare, and at those
  delays the window stays usable. Not added either: a page flooding its console, which froze the
  app before (w11-qa12.md BUG 1) and is fixed by #3009 and #3010 (the recheck: the window
  answered in 3 to 5 ms through 60 s of flood, quit with exit code 0). None of tonight's other
  landings made a line false; the empty Browser address was already removed with #2979.
- Checked again on 2026-12-15 against `dev` at `c2ad3e9bc` (#3014) and reports\w11-flood3.md.
  Corrected: #3009 and #3010 fixed the console flood of a page that logs from a timer, not of a
  page that logs in a loop that never ends, which no slow-down reaches. On the final build of
  `d2dd694e9` such a page froze the window and the main process grew by about 260 MB a second
  to 15 GB. #3014 ends that page's process about 2 s after the slow-down was asked for; the
  check on the final build of `c2ad3e9bc`: the window answered again from 11 s on, the main
  process peaked at 532 MB, and 4 of 4 quits ended with exit code 0. A page ended this way looks
  as a crashed page does, a grey pane without a word: the known problem named above, fixed only
  in the draft #3005.
- Brought along on 2026-12-15 with Leon's decisions of that evening (the integration of #2978,
  #2988, #2989, #2997, #2980, #2991, #3005, #2973 and #2975). Added under New: Browser and
  Terminal tabs with the tab keys, the sidebar order by drag, the Browser's page states; the
  sidebar order moved from "not taken over" to "kept" (0.5.1's orders are read once). Removed
  from Known problems as fixed: the crashed or hung Browser page without a word (#3005) and the
  waiting card's note between two waiting messages (#2975). Not added, as Leon said no: a menu
  on the tabs' +, rename by a double click or F2 on a project, the context reading with Compact
  now.

- Added on 2026-12-30 from the work on a tester's feedback, which has no pull request numbers yet.
  Seen: its tests, pictures of demo builds, and packaged test builds with stand-in agents, started
  as unpacked folders: on Windows, and on GitHub's hosted Macs with macOS 26, Apple silicon and
  Intel. Not seen when this was written: a real agent, a real sign-in, a signed Mac build, an
  installer that updates an app in use, a Retina screen, older versions of macOS. No banner of a
  notification was seen on a Mac (the hosted ones show none), and its sound was not heard on a
  real Mac or a real Linux desktop. The errors the server goes on after were made in tests, and
  the 5 GB history of the search line was a stand-in. The prices were read from the makers' pages
  on 2026-12-30; that GPT-5.6 Sol's went up with December is from a reported mail to customers,
  the page says no date.
- Chats that go on by themselves (2026-12-30) were seen in packaged test builds with stand-in
  agents, on Windows and on hosted Macs: the server ended by force, the whole app ended by force,
  a quit. On Windows also an older build replaced by a newer one, as folders, not by the
  installer. A real shutdown, a power cut and a real update were not tried. On a Mac an update
  could hang at Restarting until a small window was closed; the repair was seen with a stand-in
  for the updater only. 0.5.1 leaves no mark that it was updated, so after the update from it the
  chats it cut off wait with Continue.
- Very long chats (2026-12-30): the built server, without Electron and without the window, read a
  copy of a very long real Codex chat. Where the chat was in Syntax already, the whole reading
  took about a minute, and about four on the same afternoon before what one part knows was kept
  for the next; brought in from nothing it took two instead of four. All rows were the same as
  before, no turn was missing or doubled, and up to 1.6 GB of memory were in use, about 1.3 GB
  still right after it. The server before this night's work ran out of memory on that chat after 3
  minutes. A message sent during the reading, or after a restore and its Undo, reached a stand-in
  agent after 2 to 3 s. Going back, moving and side chats were measured with made-up chats of up
  to 700 MB only.
- That programs no longer get Syntax's own variables (2026-12-30) was seen with stand-in programs,
  and in the Terminal of a packaged test build on a hosted Mac. A copy of Syntax started without
  any variables still takes the usual data folder and port.
- What changed in the chat, the chat box, the sidebar, the right panel and the pages late on
  2026-12-30 was seen in demo builds in a browser on Windows, with made-up chats. No real agent
  was asked: stopping a subagent of Claude Code or Codex, a Claude Code workflow at work, a Codex
  turn that runs its tools from a script and a command past its limit are stand-ins. A real
  sign-in, a real merge and a real loss of the network were not tried. The repairs of the same
  evening (stopped subagents, steps nobody allowed, a fast answer followed to its end, shorter
  times in the sidebar) have tests, and the last two were seen in a demo build.
- The round of 2026-12-31 was seen in demo builds in a headless browser and in tests only, most of
  it on Windows; the notifications also in an installed test app on Windows and, but for a banner
  on the screen, on macOS. No real agent was started: whether agents end with a summary that stands
  alone, the 23 added agents known from their makers' pages alone, the lines that install them, a
  real update beside a working chat, how long a switch of the account takes, and the single agents
  of a Claude Code workflow at work are still to be seen; the saved records of 13 real ones were
  read right. So are a real HEIC picture and folders dragged from the real Explorer or Finder. The
  packaged Windows app was then driven from start to quit with stand-ins, and updated from the
  testers' build of 2026-12-30 with a filled data folder: chats at work, accounts with names,
  prompts, schedules, open tabs, and an own picture over a restart.
- The round of 2027-01-01 (running work as a card, the limit card in dots, names for commands, going
  on with another agent, the one list under `$`, MCP servers in two clicks, clouds and glass, the
  project under a chat's name, phones and other computers) was seen in demo builds in a headless
  browser and in tests. No real agent was asked: whether each one follows the note that says what a
  picked skill or server is, and a real move from Claude Code to Codex with real sign-ins, are still
  to be seen. A server that needs a key, a header or a variable still goes through the agent's own
  settings, which is why GitHub is not among the known ones.
- Phones and other computers (2027-01-01): no packaged build before could link, as the encryption
  they used is missing in the packaged app; it is another one now (#3148, #3149), so both sides
  must be updated together. The phone's whole way was driven with a stand-in phone made of the
  phone app's own code. No real iPhone has been linked to a packaged build. Settings › Phone is
  offered in every build now, off until turned on, but there is no iPhone app to install yet, so
  New has no line for it.
- The form for API connections (2026-12-31) shows in the demo only: the server has had no part for
  them since 2026-10-20 (71c1d4f57), and the window hides them where the server does.
- How a background task ended (2026-12-30) was seen in tests and demo builds with made-up tasks,
  for Claude Code, Codex and Grok; Cursor reports no background tasks. No end of a command that a
  real Claude Code left running was recorded, and no live message of Grok's with one. If the real
  words differ, the exit code is missing, not that the task failed.
- The soft edges (2026-12-30) were seen in a built demo in Edge on Windows, dark and light. The
  lists of the start page and the side chats, macOS and the app itself were not looked at.
- Known problems and settings read again on 2026-12-30 against the code. Removed: the start that
  froze on a Browser tab whose page floods its console, as such a tab waits for Enter since
  December 17 (`apps/desktop/src/browser-page-state.ts`, `apps/ui/src/panel/Browser.tsx`).
  Changed: Grok asks first since December 23 (`packages/adapter-grok/src/capabilities.ts`), Cursor
  still can't (`askFirst: false` in `packages/adapter-cursor/src/capabilities.ts`). Your name,
  your picture and the text size in chats have their settings now; the name, picture and theme of
  0.5.1 are not read (`apps/ui/src/features/upgrade/classic-settings.ts`). None of the three was
  tried in a running app for these notes.
- Agents from folders only the terminal knew (2026-12-30) were seen on hosted Macs with stand-ins
  for Claude Code and Codex, found and started. Compressed Codex sessions were made-up ones,
  packed the way Codex does it by its source; one of a real Codex was neither read nor continued.
- Left out of the notes on purpose, as they are in the developer edition only: the 19 agents
  through ACP and "Add your own" in Settings › Agents. They were walked in a packaged test build on
  Windows with stand-ins: install, sign in, chat, approve, stop, restart. What that found is
  repaired, such as chats that could not go on after a restart, and was walked again there, but for
  the last repairs of the evening. No real one was started for it, and eight of them (Cline, goose,
  Junie, Kiro, Muse Code, GitLab Duo, Poolside, Stakpak) were never asked for real. In the
  developer edition only, so not in the notes above: since 2026-12-31 the + offers 35 such agents,
  34 on Windows, with their makers' logos. The public build leaves out every agent through ACP and
  the API connections (`apps/server/src/provider-edition.ts`); once it offers them, New needs a
  line for them.
- Added on 2026-12-12 from what merged into `dev` on 2026-12-10 and 2026-12-11 (#2805 with
  the designer's #2773 to #2800, #2823 to #2835, #2839, #2841, #2844). These lines are
  written from the pull requests' descriptions, not from a QA run: none of them was checked
  in a packaged app for these notes.
- Added on the morning of 2026-12-12 from what merged in the night (#2644, #2836, #2837,
  #2838, #2842, #2843, #2855). Also written from the pull requests, not from a QA run.
  Computer use: no real agent turn has used it; the real-input test ran only on the hosted
  Windows runner; the pill, the stop key and the close button were not seen on a real desktop;
  macOS has no driver. The agent's own browser session: Electron runs of the PR only, no
  installed app, no real sign-ins. Claude API errors: the tests follow the SDK's type
  definitions, not a captured frame from a real refused request.
- Console windows of agents on Windows (2027-01-01): measured with stand-in agents on a hidden
  desktop, never with a real agent. On GitHub's Windows desktop a console has the focus for 2 to
  10 ms before the window in front gets it back, up to 56 ms if a key is pressed in just that
  moment. Where Windows Terminal is the default terminal its window is not hidden reliably: in 10
  of 16 runs with the real one it stayed, as Windows did not say which program it shows.
- Added after #2856 merged (dev `49cf5ba88`): pop-up windows. Electron runs of the PR only; no
  real sign-in through a pop-up, no installed app, no macOS or Linux.

- Not seen in any packaged app: subagents on another account and its switch (#2729, #2757; fake
  server only), carry on as another account (#2756; fake server only, 5 of 6 flow checks), the
  agent reading its plan limits (#2750), Copy as Markdown (#2753), keeping the computer awake
  (#2561), the lost background-task note (#2591), the MCP bridge rewrite (#2710), the
  temporary-folder project (#2468), Grok's model list fix in its new path (#2771: symptom gone,
  the new code path not reached).
- No real Claude Code or Codex turn in QA (Claude at its weekly limit, Codex not signed in):
  everything about those two agents in the new interface (models, approvals, questions, subagents,
  Fast, restore) is unverified with a live agent. Grok, Cursor and OpenCode had real turns;
  OpenCode is not in release builds.
- Agent browser (#2725): passed with Grok and Cursor only; with Claude Code or Codex not run.
- Dictation, the usage page, feedback (needs the inbox key in the build), branch switch with a
  real repository's PRs, commit/push/PR from Changes, PR merge and review: built and covered by
  the packaged flow script (78 flows), no real-use QA verdict.
- Phone pairing (#2717) is left out of this list on purpose: since 2027-01-01 every build shows
  Settings › Phone, off until it is turned on, but the iPhone app can't be installed by anybody yet.
  Whether the page stays in the release before the app is there is your call.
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
| `$` / `@` pickers, dictation                                            | #2715                                                                                      |
| Add/install/update agents, hide models, Fast, continue in another agent | #2723                                                                                      |
| Carry on as another account                                             | #2756 (in #2801)                                                                           |
| Subagents panel; on other accounts                                      | #2714; #2729, #2727, #2757 (in #2801)                                                      |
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
| Restore puts back only the chat's own files                             | #2828                                                                                      |
| Links and file names in replies                                         | #2829                                                                                      |
| Charts, steps and comparisons in the chat                               | #2778 (in #2805)                                                                           |
| Even streaming                                                          | #2841                                                                                      |
| Continue a cut-off turn                                                 | #2797 (in #2805)                                                                           |
| `/status`, `/goal`; account on the chat box                             | #2795, #2799 (in #2805)                                                                    |
| Subagents on any agent                                                  | #2831, #2830                                                                               |
| Usage-limit card and notice                                             | #2800, #2782 (in #2805)                                                                    |
| PR checks and review, Fix CI                                            | #2844                                                                                      |
| Line comments in Changes                                                | #2827                                                                                      |
| Browser sign-ins, extensions, permissions, downloads, find, zoom        | #2834                                                                                      |
| The agent's pages in a session of their own                             | #2855                                                                                      |
| Pop-up windows                                                          | #2856                                                                                      |
| Computer use                                                            | #2837 (contracts), #2838, #2842, #2843                                                     |
| Claude API errors shown as errors                                       | #2644                                                                                      |
| Skills and servers of a second account; `.mcp.json` label               | #2823, #2826, #2833; #2835 (qa.md bug 37)                                                  |
| Kept on update                                                          | #2726, #2731, #2733, #2745, #2746, #2752, #2719; qa.md bug 3 server-side per-chat settings |
| Not kept on update                                                      | qa.md bug 3 (rest after #2746), bug 8                                                      |
| Known problems                                                          | qa.md bugs 5, 22/39, 16, 33; decisions.md section 7 13:39 (quit leftovers)                 |
| Syntax; taskbar pin                                                     | #2836, #2872; reports\w9-polish.md "A8 finding"                                            |
| `/` menu per account                                                    | #2875, #2886                                                                               |
| Clear browsing data forgets permissions; no window without a click      | #2869, #2871                                                                               |
| Enter on an agent page's address                                        | #2878                                                                                      |
| Computer use: input from elsewhere ends the action                      | #2880, #2882, #2895, #2896                                                                 |
| Claude error shown once                                                 | #2868                                                                                      |
| Window shows without ready-to-show; cut-off chat not failed             | #2885, #2884                                                                               |
| Side chat's model                                                       | #2888                                                                                      |
| Working from the first send; Edit and Remove on waiting messages        | #2933; #2920                                                                               |
| Account names and Rename; kept on update                                | #2936                                                                                      |
| Git isn't installed; Start a repository here                            | #2919                                                                                      |
| Connections and Skills per agent; what is not there yet                 | #2921                                                                                      |
| Diagnostics log in About                                                | #2915                                                                                      |
| Skills that come with Syntax                                            | #2905, #2910; `packages/default-skills/skills.json`                                        |
| "Agent" in the address bar                                              | #2922                                                                                      |
| Computer use: asking rule, stop key held by another app                 | #2913; #2914                                                                               |
| Moved project folder named; cut-off chat reads Stopped                  | #2911; #2935, #2932                                                                        |
| Not there yet / not taken over                                          | `apps/ui/src/settings/Appearance.tsx`; `features/upgrade/classic-settings.ts`; qa.md bug 3 |
| One-time card after the update                                          | #2926                                                                                      |
| Known problems (2026-12-14, second pass)                                | w9-inventory S01-01, S06-03; #2940; `apps/desktop/package.json:161`                        |
| Known problems from QA round 10                                         | w10-qa10a.md BUG 1, 2; w10-qa10b.md BUG 1, 2, 4                                            |
| Known problems from QA round 11                                         | w10-stop11.md; w10-qa11a.md BUG 1, 2; w10-qa11b.md BUG 1                                   |
| Port in use, with Retry                                                 | #2953                                                                                      |
| No agent set up; agent not in this build                                | #2949, #2950 (in #2954)                                                                    |
| Commit without a Git name and e-mail                                    | #2957                                                                                      |
| Known problems from the night to December 15                            | w11-browser.md BUG 2, 3; w11-browser2.md; w11-qa12.md BUG 2 and its recheck                |
| Browser page states                                                     | #3005                                                                                      |
| Browser and Terminal tabs; tab keys                                     | #2978, #2988, #2989; #2997                                                                 |
| Sidebar order by drag; kept on update                                   | #2980, #2991                                                                               |
| Waiting card's note (known problem removed)                             | #2973 (contracts), #2975                                                                   |
| Time of a message; ready agents first; what each agent is               | tester feedback, 2026-12-30                                                                |
| Hand work to your other agents, on by default                           | tester feedback, 2026-12-30; `apps/server/src/store.ts` (`subagentSettings`)               |
| What every new chat starts on; sound of a notification                  | tester feedback, 2026-12-30; `apps/ui/src/settings/NewChats.tsx`                           |
| Tokens without a price; prices; Ultra and Max                           | tester feedback, 2026-12-30; `apps/server/src/model-prices.ts`                             |
| Suggested words; the model that draws                                   | tester feedback, 2026-12-30; `apps/ui/src/features/home`                                   |
| Errors that no longer end the chats; search                             | tester feedback, 2026-12-30; `apps/server/src/keep-serving.ts`, `store.ts`                 |
| Very long Codex sessions; the known problem about them                  | tester feedback, 2026-12-30; `packages/adapter-codex/src/history.ts`                       |
| Going back, moving and side chats in very long chats                    | tester feedback, 2026-12-30; `apps/server/src/orchestrator.ts`                             |
| Syntax's own variables                                                  | tester feedback, 2026-12-30; `packages/proc/src/own-environment.ts`                        |
| Console windows of agents on Windows                                    | owner feedback, 2027-01-01; `apps/server/src/hidden-consoles.ts`                           |
| Chats that go on after a crash or an update; Update now                 | tester feedback, 2026-12-30; `apps/server/src/go-on-after-crash.ts`                        |
| Commands and tools in plain words; right to left; what is known wrong   | tester feedback, 2026-12-30; `apps/ui/src/chat`                                            |
| Subagents and background tasks                                          | tester feedback, 2026-12-30; `apps/ui/src/panel/Agents.tsx`, `Tasks.tsx`                   |
| Changes, Files and the side chat as they were left                      | tester feedback, 2026-12-30; `apps/ui/src/panel`                                           |
| What works on top; the open chat in sight; a closed tab back            | tester feedback, 2026-12-30; `apps/ui/src/chats.ts`, `appKeys.ts`                          |
| How a background task ended                                             | tester feedback, 2026-12-30; `apps/server/src/task-ends.ts`                                |
| Soft edges                                                              | tester feedback, 2026-12-30; `apps/ui/vite.config.ts` (`cssTarget`)                        |
| Known problems read again; Cursor and Ask first                         | `packages/adapter-cursor/src/capabilities.ts`; `apps/ui/src/panel/Browser.tsx`             |
| Compressed Codex sessions                                               | tester feedback, 2026-12-30; `packages/adapter-codex/src/compressed-rollout.ts`            |
| Runs that other programs start through Codex                            | tester feedback, 2026-12-30; `apps/server/src/provider-history.ts`                         |
| Agents only the terminal knew                                           | tester feedback, 2026-12-30; `packages/proc/src/login-path.ts`                             |
| Many small things                                                       | tester feedback, 2026-12-30; `apps/ui/src/features/composer`, `settings`, `when.ts`        |
| Short turns; one turn over a restart; the summary at the end            | round of 2026-12-31; `apps/ui/src/chat/one-turn.ts`, `step-gist.ts`                        |
| One "Worked for" per message, also where the agent goes on by itself    | owner feedback, 2027-01-01; `apps/ui/src/chat/one-turn.ts`, `rows.ts`                      |
| One list of subagents, workflows and commands                           | round of 2026-12-31; `apps/ui/src/panel/Tasks.tsx`, `features/work`                        |
| Accounts page, names, switching; Update all                             | round of 2026-12-31; `apps/ui/src/settings/Accounts.tsx`, `AgentUpdates.tsx`               |
| What an install runs; the real logos                                    | round of 2026-12-31; `packages/adapter-acp/src/agents.ts`, `apps/ui/src/brands.ts`         |
| Forms on one sheet; rows with a gap                                     | round of 2026-12-31; `apps/ui/src/settings/Form.tsx`                                       |
| Your own look                                                           | round of 2026-12-31; `apps/ui/src/features/looks`, `features/backdrop`                     |
| Notifications that arrive                                               | round of 2026-12-31; `apps/ui/src/features/notify`                                         |
| Pings, and what comes up during Do not disturb                          | round of 2027-01-01; `apps/server/src/pings.ts`, `apps/desktop/src/system-notes.ts`        |
| Several chats at once; renaming; dropped folders                        | round of 2026-12-31; `apps/ui/src/features/sidebar`                                        |
| Running work as a card; names of commands                               | round of 2027-01-01; `apps/ui/src/chat`, `features/work/commands.ts`                       |
| The limit card in dots; going on with another agent                     | round of 2027-01-01; `apps/ui/src/features/limit`, `chat/Cards.tsx`                        |
| `$` and `/`; known MCP servers; off and on                              | round of 2027-01-01; `apps/server/src/picked.ts`, `apps/ui/src/features/composer`          |
| Clouds; Glass                                                           | round of 2027-01-01; `features/backdrop`, `apps/desktop/src/window-glass.ts`               |
| Memory                                                                  | round of 2027-01-01; `apps/server/src/memories.ts`, `apps/ui/src/settings/Memories.tsx`    |
| Folders in the sidebar; context of a project or a folder                | round of 2027-01-02; `apps/server/src/folders.ts`, `contexts.ts`, `features/folders`       |
| The project under a chat's name                                         | round of 2027-01-01; `apps/ui/src/features/sidebar/ProjectLine.tsx`                        |
| Your other computers                                                    | round of 2027-01-01; `apps/ui/src/settings/Devices.tsx`, #3148, #3149                      |

## Wording choices left to you

- Whether to name Luneri as the designer of the interface.
- Whether to list the "not kept" settings at all.
- Whether computer use belongs on the release page at all, and how much of its limits to say
  there (it asks for consent and shows that it runs; it is not a sandbox).
- The lines added on 2026-12-12 (listed in the pull requests) are new copy in the draft's
  voice; shorten or drop any of them.
- Whether the known problems belong on the release page.
- The release title (the draft uploader sets `Syntax 0.6.0 — packaging proof`; earlier
  releases were titled by version).
- Whether the "Syntax" line should say why the name changed, and whether it should mention
  that the Windows program file is still `Taste Code.exe` (it is, on purpose: see
  `docs/RELEASING.md`, "The product's name").
- The taskbar line: keep it under "What changes", move it to Known problems, or drop it.
- Whether the "Syntax" line should also say that the download files and the GitHub repository
  keep the name TasteCode (the wording #2908 had put into this draft).
- Whether "Uninstalling Syntax keeps your chats, projects and settings" belongs under Known
  problems or under "What changes when you update".
