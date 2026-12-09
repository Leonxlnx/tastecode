/**
 * The chat box, on the New chat page: a white card resting on a grey tray.
 *
 * The card holds the message field and, under it, a row: attach (+) and the permissions
 * (Full access to start; its menu has the four modes) on the left; on the right, as in the lab, the model and its effort as two
 * controls with a hairline between them. The model opens its picker (ModelPicker), and a
 * new one's name swaps in letter by letter (SwapText), the effort's tab following its
 * version. The effort is the lab's picker (EffortPicker): press it and its slider grows
 * out of the level over the two of them. The tray shows below the card as a band saying
 * where the chat runs: the project and its branch on the left, Local on the right.
 *
 * Attachments go into the text, where you put them: a chip each, set in at the caret
 * ("make the header like this [Image 1], but darker"). They come from the + menu
 * (AttachMenu: add files or photos, at the last place you were typing), from pasting into
 * the field, or from dropping on the box (at the drop point; the box's edge darkens while
 * files are over it). The field is a plain-text editable element so it can hold them; the
 * chips and reading the message back in order are in message.ts. Backspace, or the cross
 * a chip shows under the pointer, takes one out; undo brings it back. A chip opens from
 * nothing as it's set in and folds away as it's taken out, so the text beside it glides
 * rather than jumps (message.ts, growIn and foldOut).
 *
 * The + menu's other row starts a slash command: a slash at the caret, as if typed.
 *
 * Send sits in a pocket at the bottom right: the card reaches down into the tray there as
 * a tab, joined to the card's bottom edge by an inward curve, with send inside it at an
 * even gap all round. Send is a full squircle, a quiet grey until there's something to
 * send (text or an attachment), then ink.
 *
 * Sending is real (chat/store.ts): on New chat it starts a chat in the project's folder and
 * `onSent` says which, so the page can show it; under a chat (`chat`, `info`) it's that
 * chat's box: it shows how the chat runs (its model, effort and permissions, changed there
 * at once), its folder and branch in place of the project menus, and while the agent works
 * send is Stop until you type (a message sent meanwhile waits its turn). A model no agent
 * here can run, or an example project with no folder, says so above the box instead of
 * sending. The branch and the workspace are TasteCode's (features/git): picking a branch
 * switches the folder to it, and Worktree starts the chat in a private checkout. Enter sends,
 * Shift+Enter starts a new line. The field grows with its text up to a cap, then scrolls.
 * Styles: desktop.css (.yl-chat, .yl-inline).
 */
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type MouseEvent,
  type RefObject,
} from 'react'
import type { ChatCommand, ChatInfo, ChatSummary } from '@yolren/contracts'
import { AttachMenu } from './AttachMenu'
import { useComposerExtras } from './features/composer'
import { matching, SlashMenu } from './SlashMenu'
import { commandsFor, ownCommand, type CommandContext } from './chat/commands'
import { useAgents } from './agents'
import {
  loadChoices,
  outgoing,
  pickerModel,
  runnableMode,
  runs,
  saveChoices,
} from './chat/outgoing'
import {
  askCommands,
  lastSaid,
  folderOf,
  renameChat,
  sendMessage,
  setChatSetup,
  stopChat,
  takeDraft,
  useCommands,
} from './chat/store'
import { ChoiceMenu } from './ChoiceMenu'
import { composerNote } from './chat/composerNote'
import { changedNote, real, switchBranch, useRepo } from './features/git/where'
import { DraftBack } from './features/answers/DraftBack'
import { useKeptDraft } from './features/drafts/kept'
import { host } from './host'
import { BranchIcon, NoFolderIcon, PlusIcon, QuestionIcon, SendIcon, StopIcon } from './icons'
import {
  attachmentOf,
  caretAt,
  chipBeside,
  chipFor,
  endOf,
  foldOut,
  growIn,
  partsOf,
  selectionIn,
  textAround,
  widthOf,
  type Attachment,
  type Beside,
  type Part,
} from './message'
import { ModelPicker } from './ModelPicker'
import { tierFor } from './features/agentset/fast'
import { onChoicesSeeded } from './features/defaults/choices'
import { ownModel, ownModelKey, ownRuns } from './chat/ownModel'
import {
  canRun,
  carryEffort,
  effortName,
  findModel,
  modelById,
  rememberModel,
  startModel,
  versionOf,
} from './models'
import { cantRun } from './engine/agents/words'
import { EffortPicker } from './pages/EffortPicker'
import { openNewProject } from './projectDialog'
import { ChevronIcon, CloneIcon, FolderOpenIcon, ProjectIcon } from './pages/NavIcons'
import { colorClass } from './projectLook'
import { reducedMotion } from './pages/motion'
import { SWAP_WIDTH_MS, SwapText } from './pages/SwapText'
import {
  branchName,
  NO_FOLDER,
  PERMISSIONS,
  WORKSPACES,
  type PermissionId,
  type WorkspaceId,
} from './places'
import {
  allProjects,
  openFolder,
  projectOf,
  refreshProject,
  setBranch,
  switchProject,
  useWorkspace,
} from './workspace'
import { openFeedback } from './features/feedback/feedback'

/** The tray's menus. */
type TrayMenu = 'project' | 'branch' | 'workspace' | 'permission'

/** The permissions menu's switch for the agent's questions (not a mode). */
const QUESTIONS = 'questions'

/** Whether a drag carries files (not text or a link from the page). */
const carriesFiles = (types: readonly string[]) => types.includes('Files')

/** Where New chat's box was when it sent, for the chat's own box to glide in from. */
let sentFrom: { rect: DOMRect; at: number } | null = null

export function Composer({
  chat = null,
  info = null,
  onSent,
  onCommand,
}: {
  /** The chat this is the box of; none on New chat. */
  chat?: ChatSummary | null
  /** What's known of that chat: how it runs. */
  info?: ChatInfo | null
  /** New chat sent its first message: the chat it started. */
  onSent?: (id: string) => void
  /** One of Yolren's own slash commands that the page does: `clear` (a new chat), `fork`. */
  onCommand?: (name: 'clear' | 'fork') => void
}) {
  const [parts, setParts] = useState<Part[]>([])
  // How hard the model thinks before it answers: one of the model's own levels.
  const [effort, setEffort] = useState(() => loadChoices().effort)
  const [menu, setMenu] = useState<{ fromKeys: boolean } | null>(null)
  // Where the chat runs (places.ts): the project and its branch, shared with the right
  // panel (workspace.ts), the branches made here, and the workspace; each chip in the tray
  // opens its menu (ChoiceMenu). Folders you've opened come first, then the placeholders.
  const where = useWorkspace()
  const { project, branch } = where
  const projects = allProjects(where.opened)
  const [made, setMade] = useState<Record<string, string[]>>({})
  // The name on the branch's chip stays as it was while another project's name takes its
  // width, then swaps: the project's name pushes the chip along, and letters that swap while
  // they're being pushed step a pixel at a time and land off their places (SwapText). Noted
  // as the project changes (wherever it was changed from), before anything is drawn.
  const [seen, setSeen] = useState({ project, branch })
  const [held, setHeld] = useState<{ branch: string; run: number } | null>(null)
  // No folder has no branch, so the branch's chip folds away; coming back from it the chip
  // opens on the new project's branch as it is (`opened` makes its name anew, with no
  // swap), and the folder's icon has changed kind, so it comes in as a new one does.
  const [opened, setOpened] = useState(0)
  const [iconMoved, setIconMoved] = useState(false)
  if (seen.project !== project || seen.branch !== branch) {
    setSeen({ project, branch })
    if ((seen.project === NO_FOLDER.id) !== (project === NO_FOLDER.id)) setIconMoved(true)
    if (seen.project === NO_FOLDER.id) {
      setOpened(opened + 1)
      setHeld(null)
    } else if (seen.project !== project && project !== NO_FOLDER.id && !reducedMotion()) {
      setHeld((was) => ({ branch: was?.branch ?? seen.branch, run: (was?.run ?? 0) + 1 }))
    }
  }
  useEffect(() => {
    if (!held) return
    const timer = window.setTimeout(() => setHeld(null), SWAP_WIDTH_MS)
    return () => clearTimeout(timer)
  }, [held])
  const [workspace, setWorkspace] = useState<WorkspaceId>('local')
  // Once it's been changed, a new workspace's icon comes in with a small motion.
  const [workspaceMoved, setWorkspaceMoved] = useState(false)
  const [tray, setTray] = useState<{ which: TrayMenu; fromKeys: boolean } | null>(null)
  const projectChip = useRef<HTMLButtonElement>(null)
  const branchChip = useRef<HTMLButtonElement>(null)
  const workspaceChip = useRef<HTMLButtonElement>(null)
  const here = projectOf(where)
  const branches = [...here.branches, ...(made[project] ?? [])]
  // TasteCode's (features/git): the folder's git as it is now, read again as the branch menu
  // opens and after a switch, and a switch that didn't go through. A private checkout needs a
  // repository; a chat's own box shows how that chat runs.
  const [readAt, setReadAt] = useState(0)
  const [switchError, setSwitchError] = useState<{ cwd: string; text: string } | null>(null)
  const repo = useRepo(!chat && here.opened ? here.id : null, readAt)
  const isolates = !real() || repo?.repo === true
  const runsIn: WorkspaceId = chat
    ? real()
      ? chat.branch
        ? 'worktree'
        : 'local'
      : workspace
    : isolates
      ? workspace
      : 'local'
  const space = WORKSPACES.find((one) => one.id === runsIn)!
  const changed = repo ? changedNote(repo.changed) : undefined
  // What the agent may do without asking: as you last left it (Ask first to begin with).
  const [permission, setPermission] = useState<PermissionId>(() => loadChoices().mode)
  const [permissionMoved, setPermissionMoved] = useState(false)
  const permissionButton = useRef<HTMLButtonElement>(null)
  // Whether the agent may stop to ask you things (the user's ask: a switch for it, by the
  // permissions): as you last left it, a chat's own under a chat.
  const [questions, setQuestions] = useState(() => loadChoices().questions)
  // The model: one picked in its picker (ModelPicker) or the chat's own; until then the one
  // a new box starts on (models.ts, startModel: none before the first full roster), read
  // again as the agents are heard from.
  const [chosenModel, setModel] = useState<string | null>(null)
  const [picker, setPicker] = useState<{ fromKeys: boolean } | null>(null)
  const modelButton = useRef<HTMLButtonElement>(null)
  // The agents' models arrive from the agents service: read again when they change.
  const roster = useAgents()
  const { agents } = roster
  const starting = useMemo(() => startModel(roster), [roster])
  const model = chosenModel ?? starting
  const inUse = chat ? ownModel(model) : modelById(model)
  const runner = agents.find((one) => one.id === inUse.provider.id)
  // The modes the model's agent can run (all of them where it doesn't say), and the level
  // of effort as the model names it (its own default for one it doesn't have).
  const modes = PERMISSIONS.filter((one) => !runner?.modes || runner.modes.includes(one.id))
  const mode = modes.find((one) => one.id === permission) ?? modes[0] ?? PERMISSIONS[0]!
  const level = inUse.efforts.includes(effort) ? effort : carryEffort(effort, undefined, inUse)
  // A chat's box shows how that chat runs: taken up as the chat, or what the host knows of
  // it, changes (choosing here tells the host at once, so this doesn't undo a choice).
  const setup = info?.setup
  // The picker's key for the chat's model, once its agent has listed it.
  const theirs = setup ? pickerModel(setup.agent, setup.model) : null
  const stamp =
    chat && setup
      ? `${chat.id}:${setup.agent}:${theirs ?? setup.model}:${setup.effort}:${setup.mode}:${setup.questions !== false}`
      : ''
  const [taken, setTaken] = useState('')
  if (setup && stamp !== taken) {
    setTaken(stamp)
    if (theirs) setModel(theirs)
    // One its agent doesn't list now stays the chat's own (chat/ownModel.ts).
    else if (chosenModel === null) setModel(ownModelKey(setup.agent, setup.model))
    setEffort(setup.effort)
    if (setup.mode !== permission) {
      setPermission(setup.mode)
      setPermissionMoved(true)
    }
    setQuestions(setup.questions !== false)
  }
  // A new chat's box takes up the server's composer defaults when the window had chosen
  // nothing yet (features/defaults/choices.ts: an upgrade from 0.5.1).
  const newBox = !chat
  useEffect(() => {
    if (!newBox) return
    return onChoicesSeeded((seeded) => {
      if (seeded.effort) setEffort(seeded.effort)
      setPermission(seeded.mode)
      if (runs(seeded.model)) setModel(seeded.model)
    })
  }, [newBox])
  // No folder: a chat with no project (the host gives it a folder of its own), so there's
  // no branch to show either.
  const none = chat ? chat.cwd === '' : here === NO_FOLDER
  const place = chat ? folderOf(chat.cwd) : here.name
  // The icon the project wears (New project's), a chat's by its folder.
  const glyph = chat ? projects.find((one) => one.id === chat.cwd)?.icon : here.icon
  const hue = chat ? projects.find((one) => one.id === chat.cwd)?.color : here.color
  const branched = chat ? !!chat.branch : !none
  // What sending needs: an agent that runs the model, and a real folder to work in or none
  // at all (in a plain browser the stand-in agent needs neither).
  const agent = chat ? ownRuns(model) : runs(model)
  const folder = chat ? chat.cwd : here.opened || none || !host.available ? here.id : null
  // Why this can't be sent as it is, or git's reason a branch pick failed (chat/composerNote).
  const note = composerNote({
    agent: !!agent,
    runner: !!runner,
    example: folder === null,
    switchFailed: !chat && switchError?.cwd === here.id && !!switchError.text,
  })
  const working = chat?.state === 'running' || chat?.state === 'waiting'
  const [dropping, setDropping] = useState(false)
  // Slash commands: the menu over the box while a command's name is being typed at its
  // start (SlashMenu.tsx). `typed`: the name so far; `active`: the row lit; `shut`: Escape
  // closed it for this text.
  const cwd = chat ? chat.cwd : folder
  const listed = useCommands(cwd)
  const [slash, setSlash] = useState<{ typed: string; active: number } | null>(null)
  const [slashShut, setSlashShut] = useState<string | null>(null)
  // Yolren's own commands as the chat and the agent in use allow (commands.ts).
  const context: CommandContext = {
    ...(info?.can?.fork === false ? { fork: false } : {}),
    ...(runner ? { models: (runner.models ?? []).map((one) => one.name) } : {}),
    ...(runner ? { efforts: inUse.efforts } : {}),
  }
  const commands = slash ? matching(commandsFor(listed, !!chat, context), slash.typed) : []
  const slashOpen = slash !== null && slashShut !== slash.typed
  const form = useRef<HTMLFormElement>(null)
  // TasteCode's: Ctrl Enter (⌘Enter on a Mac) while the agent works hands the message to it
  // now instead of after its turn (chat/Queued.tsx).
  const steering = useRef(false)
  const field = useRef<HTMLDivElement>(null)
  const plus = useRef<HTMLButtonElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  // Everything attached since the last send. A chip taken out stays here until then, since
  // undo can put it back; what's in the message is what's in the field.
  const attachments = useRef(new Map<number, Attachment>())
  // Where you were last typing, for what the + menu adds after the field has lost focus.
  const caret = useRef<Range | null>(null)
  // The chips the field holds, as of the last read: one that turns up unannounced (undo
  // brought it back) opens as if set in.
  const shown = useRef(new Set<number>())
  const empty = parts.length === 0
  const written = parts.some((part) => 'attachment' in part || part.text.trim() !== '')
  const ready = written && agent !== null && folder !== null
  // Skills and MCP servers from $ and @, Creatify, dictation (features/composer).
  const extras = useComposerExtras({
    field,
    form,
    chat: chat?.id ?? null,
    cwd,
    agent: info?.setup?.agent ?? agent?.agent ?? null,
    busy: working,
    place: () => placeFor(),
  })

  // A chat's box, just after New chat sent: it glides down from where that box was, and
  // you're in it, to go on typing.
  useLayoutEffect(() => {
    const from = sentFrom
    sentFrom = null
    const box = form.current
    if (!chat || !from || !box || performance.now() - from.at > 800) return
    field.current?.focus({ preventScroll: true })
    const to = box.getBoundingClientRect()
    const dx = from.rect.left - to.left
    const dy = from.rect.top - to.top
    if (reducedMotion() || Math.hypot(dx, dy) < 1) return
    box.animate([{ translate: `${dx}px ${dy}px` }, { translate: '0 0' }], {
      duration: 460,
      easing: 'cubic-bezier(0.25, 1, 0.5, 1)',
    })
  }, [])

  // A fork from a message of yours opens with that message in the box, the caret at its end.
  useLayoutEffect(() => {
    const box = field.current
    const draft = chat && box ? takeDraft(chat.id) : undefined
    if (!draft || !box) return
    box.textContent = draft
    setParts(partsOf(box))
    box.focus({ preventScroll: true })
    caretAt(endOf(box))
  }, [])

  // What you typed and didn't send stays with the chat (TasteCode's, features/drafts).
  useKeptDraft(field, chat?.id ?? null, parts, setParts)

  // Keeps the last place you were in the field.
  useEffect(() => {
    const track = () => {
      const at = field.current && selectionIn(field.current)
      if (at) caret.current = at.cloneRange()
    }
    document.addEventListener('selectionchange', track)
    return () => document.removeEventListener('selectionchange', track)
  }, [])

  // Previews are released when the box goes.
  useEffect(() => {
    const all = attachments.current
    return () => {
      for (const item of all.values()) if (item.preview) URL.revokeObjectURL(item.preview)
    }
  }, [])

  /** Reads the field back after any change. Emptied, it's cleared of what the browser
      leaves behind (a stray line break), so the placeholder shows again. */
  const sync = () => {
    const box = field.current
    if (!box) return
    if (box.textContent === '' && !box.querySelector('.yl-inline')) box.replaceChildren()
    const chips = [...box.querySelectorAll<HTMLElement>('.yl-inline')]
    for (const chip of chips) if (!shown.current.has(Number(chip.dataset['id']))) growIn(chip)
    shown.current = new Set(chips.map((chip) => Number(chip.dataset['id'])))
    setParts(partsOf(box))
    // A command's name being typed at the box's start (no space yet): the menu, narrowed.
    const typing = /^\/([\w:.-]*)$/.exec(box.textContent ?? '')
    if (!typing || chips.length) return setSlash(null)
    if (cwd !== null) askCommands(cwd)
    setSlash((was) => (was?.typed === typing[1] ? was : { typed: typing[1]!, active: 0 }))
  }

  /** Puts a command in the box in place of what's typed (as typing would, so undo takes it
      back), with a space after it for its arguments. `go`: sent at once (it takes none). */
  const putCommand = (command: ChatCommand, go: boolean) => {
    const box = field.current
    if (!box) return
    box.focus({ preventScroll: true })
    const all = document.createRange()
    all.selectNodeContents(box)
    caretAt(all)
    document.execCommand('insertText', false, `/${command.name}${go ? '' : ' '}`)
    setSlash(null)
    if (go) form.current?.requestSubmit()
  }

  /** Yolren's own commands, done here instead of being sent. Says whether it was one. */
  const runOwn = (text: string) => {
    const own = ownCommand(text, !!chat, context)
    if (!own) return false
    const { name, rest } = own
    if (name === 'clear' || name === 'fork') onCommand?.(name)
    else if (name === 'rename' && chat && rest) renameChat(chat.id, rest.slice(0, 120))
    else if (name === 'feedback') openFeedback('slash_command', { message: rest, chat: chat?.id })
    else if (name === 'model') {
      // One of the agent in use's models, by its id, its name or a part of its name.
      const named = runner ? findModel(runner, rest) : undefined
      const id = runner && named ? pickerModel(runner.id, named.id) : null
      if (id) {
        setModel(id)
        rememberModel(id)
        choose({ model: id })
      }
    } else if (name === 'effort') {
      const named = inUse.efforts.find((one) => one === rest.trim().toLowerCase())
      if (named) {
        setEffort(named)
        choose({ effort: named })
      }
    }
    return true
  }

  /** Where to put something: the given place if it's in the field, else where you were
      last typing, else the end. */
  const placeFor = (at?: Range | null) => {
    const box = field.current!
    const inside = [at, caret.current].find(
      (range) => range && box.contains(range.commonAncestorContainer),
    )
    return inside ? inside.cloneRange() : endOf(box)
  }

  /** Sets files into the text as chips, each followed by a space to type on from, and
      leaves the caret after them. */
  const attach = (files: Iterable<File>, at?: Range | null) => {
    const box = field.current
    if (!box) return
    const added = [...files].map(attachmentOf)
    if (added.length === 0) return
    const range = placeFor(at)
    range.deleteContents()
    const run = document.createDocumentFragment()
    // Kept apart from the words either side by one space: added before only after a word,
    // and after only where the text doesn't go on with a space (at the end, it's the space
    // you type on from).
    const { before, after } = textAround(range)
    const lead = /\S$/.test(before) ? document.createTextNode(' ') : null
    if (lead) run.append(lead)
    const set = added.map((item, i) => {
      attachments.current.set(item.id, item)
      shown.current.add(item.id)
      const chip = chipFor(item)
      run.append(chip)
      const gap = i < added.length - 1 || !/^\s/.test(after) ? document.createTextNode(' ') : null
      if (gap) run.append(gap)
      return { chip, gap }
    })
    const last = run.lastChild!
    range.insertNode(run)
    // Each opens from nothing, the spaces that came with it folded in, a beat apart.
    set.forEach(({ chip, gap }, i) => {
      const beside = { before: i === 0 && lead ? widthOf(lead) : 0, after: gap ? widthOf(gap) : 0 }
      growIn(chip, beside, i * 60)
    })
    box.focus({ preventScroll: true })
    const onward = document.createRange()
    onward.setStartAfter(last)
    onward.collapse(true)
    caretAt(onward)
    sync()
  }

  /**
   * Takes a chip out (its cross, or Backspace or Delete beside it) with one space beside it,
   * the one after it or else the one before, so the words either side keep one between
   * them. It folds away first, the text closing up behind it, then goes as an edit, so undo
   * brings it back.
   */
  const takeOut = async (chip: HTMLElement) => {
    const box = field.current
    if (!box || chip.dataset['leaving'] !== undefined) return
    chip.dataset['leaving'] = ''
    const gone = document.createRange()
    gone.selectNode(chip)
    const beside: Beside = { before: 0, after: 0 }
    const next = chip.nextSibling
    const prev = chip.previousSibling
    if (next instanceof Text && next.data.startsWith(' ')) {
      gone.setEnd(next, 1)
      beside.after = widthOf(next, 0, 1)
    } else if (prev instanceof Text && prev.data.endsWith(' ')) {
      gone.setStart(prev, prev.length - 1)
      beside.before = widthOf(prev, prev.length - 1)
    }
    const motion = await foldOut(chip, beside)
    box.focus({ preventScroll: true })
    caretAt(gone)
    document.execCommand('delete')
    // Out of the text now: back to its size and state, for if undo brings it back.
    motion?.cancel()
    delete chip.dataset['leaving']
    delete chip.dataset['moving']
  }

  /** Starts a slash command: a slash where you were typing, as if typed there (so undo
      takes it back). */
  const startSlash = () => {
    const box = field.current
    if (!box) return
    box.focus({ preventScroll: true })
    caretAt(placeFor())
    document.execCommand('insertText', false, '/')
  }

  /** Back into the field where you were (or at the end). */
  const focusField = () => {
    const box = field.current
    if (!box) return
    box.focus({ preventScroll: true })
    caretAt(placeFor())
  }

  const send = (e: FormEvent) => {
    e.preventDefault()
    const steer = steering.current && working
    steering.current = false
    // One of Yolren's own commands: done here, and the box cleared.
    const words = parts.every((part) => !('attachment' in part))
      ? parts.map((part) => ('text' in part ? part.text : '')).join('')
      : ''
    if (words.startsWith('/') && runOwn(words)) {
      field.current?.replaceChildren()
      setParts([])
      setSlash(null)
      return
    }
    if (!ready || !agent || folder === null) return
    // The box clears at once; the message goes when its attachments have been read.
    const sending = parts
    const files = new Map(attachments.current)
    const from = form.current?.getBoundingClientRect()
    attachments.current.clear()
    shown.current.clear()
    field.current?.replaceChildren()
    caret.current = null
    setParts([])
    field.current?.focus()
    void outgoing(sending, files).then((message) => {
      for (const item of files.values()) if (item.preview) URL.revokeObjectURL(item.preview)
      const id = sendMessage(
        chat?.id ?? null,
        extras.outgoing(message),
        {
          ...agent,
          effort: level,
          mode: mode.id,
          ...(questions ? {} : { questions: false }),
          ...tierFor(inUse.id),
        },
        chat ? undefined : folder,
        undefined,
        undefined,
        !chat && runsIn === 'worktree' && real()
          ? { isolate: true, ...(branch !== repo?.branch ? { base: branch } : {}) }
          : undefined,
        steer,
      )
      if (chat) return
      extras.started(id)
      if (from) sentFrom = { rect: from, at: performance.now() }
      onSent?.(id)
    })
  }

  /** A branch picked (TasteCode's, features/git): a chat in the folder itself works on the
      branch the folder is on, so the folder switches to it at once (git's reason under the
      box if it can't, and the chip back on the branch it's on); for a private checkout it's
      only where that checkout starts. */
  const pickBranch = (name: string) => {
    setSwitchError(null)
    setBranch(name)
    if (!real() || runsIn === 'worktree' || name === repo?.branch) return
    const cwd = here.id
    void switchBranch(cwd, name).then((done) => {
      if (!done.ok) setSwitchError({ cwd, text: done.error ?? '' })
      void refreshProject(cwd, true)
      setReadAt((at) => at + 1)
    })
  }

  /** The effort and permissions you chose, kept for the next chat, and told to this one. */
  const choose = (change: {
    effort?: string
    mode?: PermissionId
    model?: string
    questions?: boolean
  }) => {
    // Another model keeps the effort's intent on its own scale (models.ts: carryEffort).
    const next = change.model ? modelById(change.model) : undefined
    const carried = next ? carryEffort(level, inUse, next) : undefined
    if (carried !== undefined) setEffort(carried)
    saveChoices({
      effort: change.effort ?? carried ?? level,
      mode: change.mode ?? mode.id,
      questions: change.questions ?? questions,
    })
    if (!chat) return
    const runsIt = change.model ? runs(change.model) : null
    setChatSetup(chat.id, {
      ...(change.effort !== undefined ? { effort: change.effort } : {}),
      ...(change.mode ? { mode: change.mode } : {}),
      // A model of another agent moves the chat to that agent.
      ...(runsIt
        ? {
            model: runsIt.model,
            effort: carried ?? level,
            ...(runsIt.agent !== setup?.agent
              ? {
                  agent: runsIt.agent,
                  // In a mode the agent it moves to can run.
                  mode: runnableMode(runsIt.agent, change.mode ?? mode.id),
                }
              : {}),
          }
        : {}),
      ...(change.questions !== undefined ? { questions: change.questions } : {}),
    })
  }

  /** A tray chip opens its menu, or closes it if it's the one open. */
  const openTray = (which: TrayMenu) => (e: MouseEvent<HTMLButtonElement>) => {
    const fromKeys = e.detail === 0
    setTray((open) => (open?.which === which ? null : { which, fromKeys }))
  }

  /** A tray menu closing; from the keys, focus goes back to its chip. */
  const closeTray = (chip: RefObject<HTMLButtonElement | null>) => (returnFocus: boolean) => {
    setTray(null)
    if (returnFocus) chip.current?.focus({ preventScroll: true })
  }

  /** The file picker's choice: into the text where you were. */
  const picked = (input: HTMLInputElement) => {
    if (input.files) attach(input.files)
    // Cleared, so picking the same file again still counts.
    input.value = ''
  }

  return (
    <form
      ref={form}
      className="yl-chat"
      data-drop={dropping ? '' : undefined}
      data-docked={chat ? '' : undefined}
      onSubmit={send}
      // A press on the card's empty space puts you in the field.
      onPointerDown={(e) => {
        const target = e.target as HTMLElement
        if (target.matches('.yl-chat__card, .yl-chat__row, .yl-chat__group')) {
          e.preventDefault()
          focusField()
        }
      }}
      onDragEnter={(e) => {
        if (carriesFiles(e.dataTransfer.types)) setDropping(true)
      }}
      onDragOver={(e) => {
        if (!carriesFiles(e.dataTransfer.types)) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false)
      }}
      onDrop={(e) => {
        if (!carriesFiles(e.dataTransfer.types)) return
        e.preventDefault()
        setDropping(false)
        // Into the text at the drop point, if that's in the field.
        attach(e.dataTransfer.files, document.caretRangeFromPoint(e.clientX, e.clientY))
      }}
    >
      {/* Why this can't be sent as it is, when it can't. */}
      {note === 'cant-run' && runner ? (
        <p className="yl-chat__note">
          {cantRun(inUse.name, runner.name, canRun(runner) ? 'model' : runner)}
        </p>
      ) : note === 'example' ? (
        <p className="yl-chat__note">
          {here.name} is an example project, with nothing on disk.
          <button type="button" className="yl-set__btn" onClick={() => void openFolder()}>
            Open folder…
          </button>
        </p>
      ) : note === 'switch-failed' && switchError ? (
        <p className="yl-chat__note f-git-error" role="alert">
          {switchError.text}
        </p>
      ) : null}
      <DraftBack chat={chat?.id ?? null} field={field} attach={attach} />
      <div className="yl-chat__card">
        {/* The card's surface, tab and all (desktop.css draws its outline). */}
        <span className="yl-chat__paper" aria-hidden />
        {/* The field: plain text, with attachments set into it as chips. Its placeholder is
            drawn over it while it's empty: a question about the project, and on the right
            a reminder that / starts a command. */}
        <div className="yl-chat__input">
          <div
            ref={field}
            className="yl-chat__field"
            contentEditable="plaintext-only"
            role="textbox"
            aria-multiline
            aria-label="Message"
            aria-placeholder={
              chat
                ? 'Reply, or ask for more'
                : `${none ? 'What’s next?' : `What’s next for ${here.name}?`} Type / for commands`
            }
            spellCheck
            onInput={sync}
            onFocus={() => {
              // Read ahead, so the list is there when / is typed.
              if (cwd !== null) askCommands(cwd)
            }}
            onBlur={() => setSlash(null)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              // The command menu takes the keys while it's open.
              if (slashOpen && slash) {
                const count = commands.length
                const move = (by: number) =>
                  setSlash({ ...slash, active: (slash.active + by + count) % Math.max(1, count) })
                const picked = commands[slash.active]
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault()
                  if (count) move(e.key === 'ArrowDown' ? 1 : -1)
                  return
                }
                if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
                  if (picked) {
                    e.preventDefault()
                    // Enter on one that takes nothing runs it; else it waits for its words.
                    putCommand(picked, e.key === 'Enter' && !picked.hint)
                    return
                  }
                  if (e.key === 'Tab') return
                }
                if (e.key === 'Escape') {
                  e.preventDefault()
                  e.stopPropagation()
                  setSlashShut(slash.typed)
                  return
                }
              }
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                steering.current = /Mac/.test(navigator.userAgent) ? e.metaKey : e.ctrlKey
                e.currentTarget.closest('form')?.requestSubmit()
                return
              }
              // ↑ in an empty box: your last message back, to send again or change (undo
              // takes it out).
              if (e.key === 'ArrowUp' && !e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
                const box = e.currentTarget
                const last =
                  !box.textContent && !box.querySelector('.yl-inline') && lastSaid(chat?.id ?? null)
                if (last) {
                  e.preventDefault()
                  document.execCommand('insertText', false, last)
                  return
                }
              }
              // A chip right beside the caret folds away rather than vanishing.
              const plain = !e.metaKey && !e.altKey && !e.ctrlKey && !e.shiftKey
              if (plain && (e.key === 'Backspace' || e.key === 'Delete')) {
                const chip = chipBeside(e.currentTarget, e.key === 'Backspace' ? 'before' : 'after')
                if (!chip) return
                e.preventDefault()
                void takeOut(chip)
              }
            }}
            onPaste={(e) => {
              // Pasted files (a screenshot, files copied in the Finder) go in at the caret;
              // text pastes as plain text.
              if (e.clipboardData.files.length === 0) return
              e.preventDefault()
              attach(e.clipboardData.files, selectionIn(e.currentTarget))
            }}
            onClick={(e) => {
              const cross = (e.target as Element).closest('.yl-inline__remove')
              const chip = cross?.closest<HTMLElement>('.yl-inline')
              if (chip) void takeOut(chip)
            }}
          />
          {/* Always there, so the reminder at the line's end can go and come back with a
              fade (the user's ask); the question itself goes at once, as a placeholder does. */}
          <div className="yl-chat__placeholder" data-typed={!empty || undefined} aria-hidden>
            <span className="yl-chat__ask">
              {chat
                ? 'Reply, or ask for more'
                : none
                  ? 'What’s next?'
                  : `What’s next for ${here.name}?`}
            </span>
            <span className="yl-chat__tip">
              <kbd className="yl-dd__key">/</kbd>
              for commands
            </span>
          </div>
        </div>
        <div className="yl-chat__row">
          <div className="yl-chat__group">
            <button
              ref={plus}
              type="button"
              className="yl-chat__btn yl-chat__btn--icon yl-chat__plus"
              aria-label="Attach"
              aria-haspopup="menu"
              aria-expanded={menu ? true : undefined}
              onClick={(e) => {
                const fromKeys = e.detail === 0
                setMenu((open) => (open ? null : { fromKeys }))
              }}
            >
              <PlusIcon />
            </button>
            {/* What the agent may do without asking: opens its menu. */}
            <button
              ref={permissionButton}
              type="button"
              className="yl-chat__btn"
              aria-label={`Permissions: ${mode.label}`}
              aria-haspopup="dialog"
              aria-expanded={tray?.which === 'permission' || undefined}
              onClick={openTray('permission')}
            >
              <span
                key={mode.id}
                className="yl-chat__chip-icon"
                data-fresh={permissionMoved || undefined}
              >
                <mode.icon />
              </span>
              <SwapText text={mode.label} />
            </button>
            {extras.creatify}
          </div>
          {extras.voice}
          {/* The model, a hairline, then its effort (.nd-model: the slider fades all three
              in step as it grows over them). */}
          <div className="nd-model yl-chat__model">
            <button
              ref={modelButton}
              type="button"
              className="yl-chat__part yl-chat__part--model"
              aria-label={`Model: ${inUse.name}`}
              aria-haspopup="dialog"
              aria-expanded={picker ? true : undefined}
              onClick={(e) => {
                const fromKeys = e.detail === 0
                setPicker((open) => (open ? null : { fromKeys }))
              }}
            >
              {/* A new model's name swaps in letter by letter, the button easing to its width. */}
              <SwapText text={inUse.name} />
              <ChevronIcon size={14} />
            </button>
            {/* Only for a model with levels to choose between (its own, keyed so another
                model's scale starts afresh). */}
            {inUse.efforts.length > 1 && (
              <>
                <span className="yl-chat__sep" aria-hidden />
                <EffortPicker
                  key={inUse.efforts.join()}
                  levels={inUse.efforts.map(effortName)}
                  value={Math.max(0, inUse.efforts.indexOf(level))}
                  onChange={(at) => {
                    const picked = inUse.efforts[at]!
                    setEffort(picked)
                    choose({ effort: picked })
                  }}
                  version={versionOf(inUse.name)}
                />
              </>
            )}
          </div>
        </div>
        {/* While the agent works and nothing's typed, send is Stop. */}
        {chat && working && !written ? (
          <button
            type="button"
            className="yl-chat__send"
            data-stop=""
            aria-label="Stop"
            onClick={() => stopChat(chat.id)}
          >
            <StopIcon />
          </button>
        ) : (
          <button type="submit" className="yl-chat__send" aria-label="Send" disabled={!ready}>
            <SendIcon />
          </button>
        )}
      </div>
      {/* Where the chat runs: each chip opens its menu, and a new choice's name swaps in. */}
      <div className="yl-chat__tray">
        <div className="yl-chat__group">
          <button
            ref={projectChip}
            type="button"
            className="yl-chat__chip"
            aria-label={`Project: ${place}`}
            aria-haspopup="dialog"
            aria-expanded={tray?.which === 'project' || undefined}
            // A chat stays in the folder it began in.
            disabled={!!chat}
            title={chat?.cwd || undefined}
            onClick={openTray('project')}
          >
            <span
              key={none ? 'none' : (glyph ?? 'folder')}
              className="yl-chat__chip-icon"
              data-fresh={iconMoved || undefined}
            >
              {none ? <NoFolderIcon /> : <ProjectIcon id={glyph} className={colorClass(hue)} />}
            </span>
            <SwapText text={place} />
          </button>
          {/* The branch: its room folds away where there's none (no folder, or a chat
              whose folder isn't a repository). */}
          <span className="yl-chat__fold" data-shown={branched || undefined} inert={!branched}>
            <button
              ref={branchChip}
              type="button"
              className="yl-chat__chip"
              aria-label={`Branch: ${chat?.branch ?? branch}`}
              aria-haspopup="dialog"
              aria-expanded={tray?.which === 'branch' || undefined}
              disabled={!!chat}
              onClick={(e) => {
                // An opened folder's branches are read again as its menu opens.
                if (tray?.which !== 'branch') void refreshProject(here.id, false)
                if (tray?.which !== 'branch') setReadAt((at) => at + 1)
                openTray('branch')(e)
              }}
            >
              <BranchIcon />
              <SwapText key={opened} text={chat?.branch ?? held?.branch ?? branch} />
            </button>
          </span>
        </div>
        <button
          ref={workspaceChip}
          type="button"
          className="yl-chat__chip"
          aria-label={`Runs: ${space.label}`}
          aria-haspopup="dialog"
          aria-expanded={tray?.which === 'workspace' || undefined}
          disabled={!!chat}
          onClick={openTray('workspace')}
        >
          <span
            key={space.id}
            className="yl-chat__chip-icon"
            data-fresh={workspaceMoved || undefined}
          >
            <space.icon />
          </span>
          <SwapText text={space.label} />
        </button>
      </div>
      <ChoiceMenu
        open={tray?.which === 'project'}
        fromKeys={tray?.fromKeys ?? false}
        anchor={projectChip}
        label="Project"
        width={264}
        search="Search projects"
        twoLine
        choices={[
          {
            id: NO_FOLDER.id,
            label: NO_FOLDER.name,
            detail: NO_FOLDER.path,
            icon: <NoFolderIcon />,
          },
          ...projects.map((one) => ({
            id: one.id,
            label: one.name,
            detail: one.path,
            icon: <ProjectIcon id={one.icon} className={colorClass(one.color)} />,
          })),
        ]}
        value={project}
        actions={[
          { id: 'open', label: 'Open folder…', icon: <FolderOpenIcon />, onSelect: openFolder },
          {
            id: 'clone',
            label: 'Clone a repository…',
            icon: <CloneIcon />,
            onSelect: () => openNewProject('clone'),
          },
        ]}
        onPick={(id) => {
          if (id === project) return
          // Another project starts on its own main branch (an opened folder's, read again).
          // No folder has no branch: the one shown stays as it was under its folded chip.
          const next = projects.find((one) => one.id === id) ?? NO_FOLDER
          switchProject(next.id, next === NO_FOLDER ? branch : next.main)
          if (next.opened) void refreshProject(id, true)
        }}
        onClose={closeTray(projectChip)}
      />
      <ChoiceMenu
        open={tray?.which === 'branch'}
        fromKeys={tray?.fromKeys ?? false}
        anchor={branchChip}
        label="Branch"
        width={256}
        // TasteCode's server switches to a branch the folder has; it makes none.
        search={real() ? 'Find a branch' : 'Find or create a branch'}
        {...(real() ? {} : { create: { verb: 'Create branch', name: branchName } })}
        choices={branches.map((name) => ({
          id: name,
          label: name,
          icon: <BranchIcon />,
          ...(changed && name === repo?.branch ? { note: changed } : {}),
        }))}
        value={branch}
        onPick={pickBranch}
        onCreate={(name) => {
          setMade((all) => ({ ...all, [project]: [...(all[project] ?? []), name] }))
          setBranch(name)
        }}
        onClose={closeTray(branchChip)}
      />
      <ChoiceMenu
        open={tray?.which === 'workspace'}
        fromKeys={tray?.fromKeys ?? false}
        anchor={workspaceChip}
        label="Where it runs"
        width={256}
        twoLine
        choices={WORKSPACES.filter((one) => one.id === 'local' || isolates).map((one) => ({
          id: one.id,
          label: one.label,
          detail: one.detail,
          icon: <one.icon />,
        }))}
        value={runsIn}
        onPick={(id) => {
          if (id === runsIn) return
          setWorkspace(id as WorkspaceId)
          setWorkspaceMoved(true)
          // Back in the folder itself: the branch is the one it's on again.
          if (id === 'local' && real() && here.opened) void refreshProject(here.id, true)
        }}
        onClose={closeTray(workspaceChip)}
      />
      <ChoiceMenu
        open={tray?.which === 'permission'}
        fromKeys={tray?.fromKeys ?? false}
        anchor={permissionButton}
        label="Permissions"
        width={264}
        twoLine
        choices={modes.map((one) => ({
          id: one.id,
          label: one.label,
          detail: one.detail,
          icon: <one.icon />,
        }))}
        actions={
          // Not a mode: a setting on the tray under them, flipped with the menu left open;
          // only where the agent's questions can be turned away.
          runner?.can?.questions === false || info?.can?.questions === false
            ? []
            : [
                {
                  id: QUESTIONS,
                  label: 'Ask me questions',
                  icon: <QuestionIcon />,
                  on: questions,
                  onSelect: () => {
                    setQuestions(!questions)
                    choose({ questions: !questions })
                  },
                },
              ]
        }
        value={mode.id}
        onPick={(id) => {
          if (id === mode.id) return
          setPermission(id as PermissionId)
          setPermissionMoved(true)
          choose({ mode: id as PermissionId })
        }}
        onClose={closeTray(permissionButton)}
      />
      {/* The system's file picker, opened from the menu. */}
      <input ref={fileInput} type="file" multiple hidden onChange={(e) => picked(e.target)} />
      <AttachMenu
        open={menu !== null}
        fromKeys={menu?.fromKeys ?? false}
        anchor={plus}
        onFiles={() => fileInput.current?.click()}
        onSlash={startSlash}
        onResource={extras.start}
        onClose={(returnFocus) => {
          setMenu(null)
          if (returnFocus) plus.current?.focus({ preventScroll: true })
        }}
      />
      <SlashMenu
        open={slashOpen}
        anchor={form}
        commands={commands}
        active={slash?.active ?? 0}
        onActive={(at) => slash && setSlash({ ...slash, active: at })}
        onPick={(command) => putCommand(command, !command.hint)}
      />
      {extras.menu}
      <ModelPicker
        open={picker !== null}
        fromKeys={picker?.fromKeys ?? false}
        anchor={modelButton}
        value={inUse.id}
        onSelect={(id) => {
          setModel(id)
          choose({ model: id })
        }}
        onClose={(returnFocus) => {
          setPicker(null)
          if (returnFocus) modelButton.current?.focus({ preventScroll: true })
        }}
      />
    </form>
  )
}
