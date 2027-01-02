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
import { isVoiceMessage } from '@harness/contracts/voice-message'
import type { ChatCommand, ChatInfo, ChatPart, ChatSummary } from '@yolren/contracts'
import { AttachMenu } from './AttachMenu'
import { useComposerExtras } from './features/composer'
import { useFieldGlide } from './features/composer/field-glide'
import { useChatReadStatus, useFilesFirst, useHeldSend } from './features/composer/held'
import { insertHere, insertInField, isInserting } from './features/composer/insert'
import { drawPicks, putInWhole } from './features/composer/pick-chip'
import { endsSentence, used } from './features/composer/picks'
import { useBoxPicks } from './features/composer/use-picks'
import { WorkflowButton } from './features/fleet/WorkflowButton'
import { useServerStartFailure } from './features/sidebar/server-start'
import { useEngineState } from './features/sidebar/store'
import { WAITS_FOR_LINE } from './engine/chat/words'
import { PRODUCT_NAME } from './product'
import { keepGoal, StatusBand } from './OverCards'
import { listed as inMenu, SlashMenu } from './SlashMenu'
import { MentionMenu } from './MentionMenu'
import { useRowFit } from './features/composer/row-fit'
import { useSlowFiles } from './features/composer/slowFiles'
import { filesFor, readFiles, useFiles, useFilesCut } from './panel/QuickOpen'
import { commandsFor, midCommands, ownCommand, type CommandContext } from './chat/commands'
import { usePromptCommands } from './features/prompts/prompts'
import { AccountMenu } from './features/accounts/AccountMenu'
import { modelThere, pickable, useElsewhere } from './features/accounts/elsewhere'
import { sameSource } from './engine/core/sources'
import { logoFor, shortNameOf, useAgents } from './agents'
import { ProviderLogo } from './ProviderLogo'
import {
  goesAsPicture,
  loadChoices,
  outgoing,
  pickerModel,
  runnableMode,
  runs,
  saveChoices,
  UnreadFiles,
} from './chat/outgoing'
import {
  allSaid,
  askCommands,
  lastSaid,
  renameChat,
  sendMessage,
  setChatSetup,
  prepareChat,
  stopChat,
  takeDraft,
  useBullets,
  useCommands,
  useWhileWorking,
  whileWorking,
} from './chat/store'
import { canStop } from './chat/background-words'
import { ChoiceMenu } from './ChoiceMenu'
import {
  askLost,
  AGENTS_LOADING,
  CANT_FORK,
  CHAT_LOADING,
  composerNote,
  effortNote,
  FILES_LOADING,
  goneFolderNote,
  goneProjectNote,
  leftOutNote,
  modelNote,
  PARALLEL_NO_FILES,
  unreadNote,
} from './chat/composerNote'
import { whileWorkingWords } from './chat/whileWorking'
import { backToBox } from './chat/backToBox'
import { foldersIn, takesFiles } from './features/sidebar/folderDrop'
import { useGoneFolders } from './features/sidebar/gone'
import { changedNote, real, startBranch, switchBranch, useRepo } from './features/git/where'
import { DraftBack } from './features/answers/DraftBack'
import { handToBox } from './features/answers/drafts'
import { pathOf } from './features/answers/paths'
import { boxes, isForgotten, useKeptDraft, wordsOfBox } from './features/drafts/kept'
import { firstRunUp } from './pages/focusReturn'
import { host } from './host'
import { joinPath } from './paths'
import {
  BranchIcon,
  NoFolderIcon,
  PlusIcon,
  ProfileIcon,
  QuestionIcon,
  SendIcon,
  StopIcon,
} from './icons'
import {
  attachmentOf,
  mentionFor,
  mentionTyped,
  mentionWords,
  besideChip,
  caretAt,
  chipBeside,
  chipFor,
  endOf,
  foldOut,
  growIn,
  inView,
  showIn,
  lineBefore,
  partsOf,
  replaceBefore,
  selectBefore,
  selectionIn,
  textAround,
  widthOf,
  type Attachment,
  type Beside,
  type Part,
} from './message'
import { ModelPicker } from './ModelPicker'
import { tierFor } from './features/agentset/fast'
import { effortLevels, useEffortScale } from './features/agentset/modes'
import { useTint, wornBy } from './features/agentset/tint'
import { BoxMenu } from './features/menubar/BoxMenu'
import { shareOf, waitName, type Wait } from './features/questions/wait'
import { WaitRing } from './features/questions/WaitRing'
import { WaitRuler } from './features/questions/WaitRuler'
import { onChoicesSeeded, shareChoices } from './features/defaults/choices'
import { startChoices, startOn, useFixed } from './features/defaults/fixed'
import { notInBuild, ownModel, ownModelKey, ownRuns } from './chat/ownModel'
import {
  canRun,
  carryEffort,
  effortName,
  isEffortMode,
  modelById,
  modelsNamed,
  rememberChatModel,
  usable,
  versionOf,
  type Entry,
} from './models'
import { signInPage } from './settings/signInPage'
import { askSettings } from './settingsAsk'
import {
  cantAsk,
  cantRun,
  NO_AGENT,
  noPictures,
  notInBuildNote,
  noVoice,
} from './engine/agents/words'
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
  placeName,
  projectOf,
  refreshProject,
  setBranch,
  switchProject,
  useWorkspace,
} from './workspace'
import { FEEDBACK_OFF, openFeedback, useCanSendFeedback } from './features/feedback/feedback'
import { workUntil } from './chat/Until'
import {
  NEEDS_FOLDER,
  runParallel,
  startsRuns,
  useParallelEnabled,
} from './features/parallel/parallel'

/** The tray's menus. */
type TrayMenu = 'project' | 'branch' | 'workspace' | 'permission' | 'account'

const QUESTIONS = 'questions'

const carriesFiles = (types: readonly string[]) => types.includes('Files')

/** A picture with no file on disk: a bitmap a program put on the clipboard. */
const drawnOnly = (file: File) => file.type.startsWith('image/') && !pathOf(file)

const letGo = (files: ReadonlyMap<number, Attachment>) => {
  for (const item of files.values()) if (item.preview) URL.revokeObjectURL(item.preview)
}

/** Whether there's anything to send: words or an attachment. */
const saysSomething = (parts: readonly Part[]) =>
  parts.some((part) => 'attachment' in part || part.text.trim() !== '')

let sentFrom: { rect: DOMRect; at: number } | null = null
// Taken out here, not in the box's effect: reassigned there, the React Compiler skips the
// whole Composer (it then re-renders every menu and chip of the box on each keystroke).
const takeSentFrom = () => {
  const from = sentFrom
  sentFrom = null
  return from
}

/** Ends a goal with one full stop, unless the person already ended it themselves. */
const sentence = (text: string) => (/[.!?…]$/.test(text) ? text : `${text}.`)

/** The chats' messages whose files are still being read: the next one goes after them. */
const reading = new Map<string, Promise<void>>()

/** Whether a folder is a git repository, as git last said (the branch chip of a new chat). */
const repoSeen = new Map<string, boolean>()
/** On the branch chip while a tag or a commit is checked out. */
const NO_BRANCH = 'No branch'
/** After the name of an account picked while a turn runs: the chat moves there when it has ended. */
const AFTER_TURN = ' · after this turn'

/** Blank model entry shown for an existing chat while its history and setup are still loading. */
const LOADING_MODEL: Entry = {
  id: '',
  model: '',
  name: '',
  efforts: [],
  provider: { id: '', name: '', logo: '', models: [] },
}

export function Composer({
  chat: chatIn,
  info: infoIn,
  visible = true,
  canSteer = false,
  draft: draftKey = '',
  autoFocus,
  onSent,
  onCommand,
}: {
  chat?: ChatSummary | null
  info?: ChatInfo | null
  /** Whether its page is the one that's up (a visited tab's stays mounted behind it). */
  visible?: boolean
  /** Whether the agent accepts a message during its current turn. */
  canSteer?: boolean
  /** New chat's: what its tab keeps this box's words under (PageTabs.tsx). */
  draft?: string
  autoFocus?: boolean
  onSent?: (id: string) => void
  /** Runs /clear or /fork; the chat whose box opened for it (null: New chat's), if one did. */
  onCommand?: (name: 'clear' | 'fork') => string | null | void
}) {
  const chat = chatIn ?? null
  // What this box's unsent words and files are kept under (features/drafts).
  const boxKey = chat?.id ?? draftKey
  const info = infoIn ?? null
  const [parts, setParts] = useState<Part[]>([])
  const attachments = useRef(new Map<number, Attachment>())
  const bullets = useBullets()
  const [statusOpen, setStatusOpen] = useState(false)
  // Several runs of one prompt: /parallel, only while the server has them on.
  const parallel = useParallelEnabled()
  const [parallelNote, setParallelNote] = useState<string | null>(null)
  // What is chosen for every new chat (Settings › General); all else is as you last left it.
  const fixed = useFixed()
  // How hard the model thinks before it answers: one of the model's own levels.
  const [effort, setEffort] = useState(() => startChoices().effort)
  const [menu, setMenu] = useState<{ fromKeys: boolean } | null>(null)
  const where = useWorkspace()
  const { project, branch } = where
  const projects = allProjects(where.opened)
  const [made, setMade] = useState<Record<string, string[]>>({})
  const [seen, setSeen] = useState({ project, branch })
  const [held, setHeld] = useState<{ branch: string; run: number } | null>(null)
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
  const [asked, setWorkspace] = useState<WorkspaceId>(
    () => (chat ? 'local' : fixed.place) ?? 'local',
  )
  const [workspaceMoved, setWorkspaceMoved] = useState(false)
  const [tray, setTray] = useState<{ which: TrayMenu; fromKeys: boolean } | null>(null)
  const projectChip = useRef<HTMLButtonElement>(null)
  const branchChip = useRef<HTMLButtonElement>(null)
  const workspaceChip = useRef<HTMLButtonElement>(null)
  const accountChip = useRef<HTMLButtonElement>(null)
  const here = projectOf(where)
  const branches = [...here.branches, ...(made[project] ?? [])]
  // TasteCode's (features/git): the folder's git as it is now, read again as the branch menu
  // opens and after a switch, and a switch that didn't go through. A private checkout needs a
  // repository; a chat's own box shows how that chat runs.
  const [readAt, setReadAt] = useState(0)
  const [switchError, setSwitchError] = useState<{ cwd: string; text: string } | null>(null)
  const repo = useRepo(!chat && here.opened ? here.id : null, readAt)
  // An agent or a terminal may have moved the folder to another branch while this page was
  // behind another tab, or the app behind another window: read it again.
  const [wasVisible, setWasVisible] = useState(visible)
  if (wasVisible !== visible) {
    setWasVisible(visible)
    if (visible) setReadAt(readAt + 1)
  }
  // A worktree chosen for every new chat gives way in a folder without Git; one picked here asks
  // for another choice instead (S034).
  const gitless = repo ? !repo.repo && !repo.failed : repoSeen.get(here.id) === false
  const workspace: WorkspaceId =
    !workspaceMoved && real() && here.opened && gitless ? 'local' : asked
  const fresh = !chat && visible
  useEffect(() => {
    if (!fresh) return
    const read = () => setReadAt((at) => at + 1)
    window.addEventListener('focus', read)
    return () => window.removeEventListener('focus', read)
  }, [fresh])
  const isolates = !real() || repo?.repo === true
  // Hold a Worktree send while git is still reading, and require an explicit choice if git fails
  // or the folder cannot be isolated rather than silently running in the user's checkout (S034).
  const worktreePending =
    !chat && real() && here.opened && workspace === 'worktree' && repo === null
  const worktreeBlocked =
    !chat && real() && here.opened && workspace === 'worktree' && repo !== null && !repo.repo
  const runsIn: WorkspaceId = chat
    ? real()
      ? chat.branch
        ? 'worktree'
        : 'local'
      : workspace
    : isolates || (here.opened && workspace === 'worktree')
      ? workspace
      : 'local'
  const space = WORKSPACES.find((one) => one.id === runsIn)!
  // The branch picked for a private checkout to start from: this box's own, never the
  // folder's branch, which stays what it is.
  const [base, setBase] = useState<{ project: string; branch: string } | null>(null)
  const startsFrom =
    !chat && runsIn === 'worktree' && base?.project === here.id ? base.branch : null
  // A switch under way shows the branch picked, until git has been read again after it.
  const [switching, setSwitching] = useState<{
    cwd: string
    branch: string
    done?: { read: typeof repo }
  } | null>(null)
  const latest = useRef(repo)
  useEffect(() => {
    latest.current = repo
  }, [repo])
  const goingTo =
    switching?.cwd === here.id && (!switching.done || switching.done.read === repo)
      ? switching.branch
      : null
  // The branch a chat sent now would work on: git's answer, not the one saved last time.
  const onBranch = startsFrom ?? goingTo ?? repo?.branch ?? (repo?.repo ? NO_BRANCH : branch)
  const changed = repo ? changedNote(repo.changed) : undefined
  const makesBranch = !real() || (runsIn !== 'worktree' && !!repo?.repo)
  // What the agent may do without asking: as you last left it (Ask first to begin with).
  const [permission, setPermission] = useState<PermissionId>(() => startChoices().mode)
  const [permissionMoved, setPermissionMoved] = useState(false)
  const permissionButton = useRef<HTMLButtonElement>(null)
  // Whether the agent may ask, and how long a question waits before it goes on by itself
  // (features/questions): told to the server once the ruler that sets it rests.
  const [questions, setQuestions] = useState(() => loadChoices().questions)
  const [wait, setWait] = useState<Wait>(() => loadChoices().wait)
  // The model: one picked in its picker (ModelPicker) or the chat's own; until then the one
  // a new box starts on (features/defaults/fixed.ts: none before the first full roster), read
  // again as the agents are heard from.
  const [chosenModel, setModel] = useState<string | null>(null)
  const [picker, setPicker] = useState<{ fromKeys: boolean } | null>(null)
  const modelButton = useRef<HTMLButtonElement>(null)
  // The agents' models arrive from the agents service: read again when they change.
  const roster = useAgents()
  const { agents } = roster
  const chatRead = !chat || info !== null
  const starting = useMemo(() => startOn(roster, fixed), [roster, fixed])
  // An existing chat never falls back to New chat's model before its own setup is read (S011).
  const model = chosenModel ?? (chatRead ? starting : '')
  const inUse = chat
    ? !chatRead && chosenModel === null
      ? LOADING_MODEL
      : ownModel(model)
    : modelById(model)
  const tint = useTint()
  const runner = agents.find((one) => one.id === inUse.provider.id)
  // The signed-in accounts of the agent in use, where it takes several: a chat names the one
  // it runs on, a new one the account in use or the one picked here.
  const working = chat?.state === 'running' || chat?.state === 'waiting'
  const stops = canStop(chat)
  const accounts = runner && runner.can?.accounts !== false ? pickable(runner) : []
  // Two agents each have an account called `default`: a pick is one agent's.
  const [ownAccount, setOwnAccount] = useState({ agent: '', id: '' })
  // The other agents' accounts, to go on in one of those. The box names the account once an agent
  // has several, and then for every agent, or the way back would go with the one it moved to.
  const elsewhere = useElsewhere(runner?.id, !!chat)
  const namesAccount =
    accounts.length > 1 || (!!runner && elsewhere.some((one) => one.accounts.length > 1))
  // Another agent was picked for the next message: the chat's account is one of the agent it is
  // on, and says nothing of that one's.
  const leaving = !!chat && !!info?.setup && !sameSource(info.setup.agent, chat.agent)
  const account = chat
    ? leaving
      ? ''
      : (info?.account ?? '')
    : ownAccount.agent === runner?.id && accounts.some((one) => one.id === ownAccount.id)
      ? ownAccount.id
      : ''
  // Another one picked for the chat shows at once. A turn under way ends on its own account
  // first, which the box says, and the menu can stop it and move the chat now.
  const nextAccount = info?.nextAccount || ''
  const shownAccount = nextAccount || account
  const switchesLater = nextAccount !== '' && nextAccount !== account && working && !leaving
  const later = switchesLater ? AFTER_TURN : ''
  const onAccount = accounts.find((one) => one.id === (shownAccount || runner?.active))
  const accountName = (id: string) => {
    const one = accounts.find((each) => each.id === id)
    return one && runner ? shortNameOf(runner, one) : 'Account'
  }
  const accountSaid = onAccount
    ? accountName(onAccount.id) + later
    : accounts.length > 0 || !runner
      ? 'Account'
      : runner.name
  // The modes the model's agent can run (all of them where it doesn't say), and the level
  // of effort as the model names it (its own default for one it doesn't have).
  const modes = PERMISSIONS.filter((one) => !runner?.modes || runner.modes.includes(one.id))
  const mode = modes.find((one) => one.id === permission) ?? modes[0] ?? PERMISSIONS[0]!
  const level = inUse.efforts.includes(effort) ? effort : carryEffort(effort, undefined, inUse)
  const setup = info?.setup
  // The picker's key for the chat's model, once its agent has listed it.
  const theirs = setup ? pickerModel(setup.agent, setup.model) : null
  const stamp =
    chat && setup
      ? `${chat.id}:${setup.agent}:${theirs ?? setup.model}:${setup.effort}:${setup.mode}:${setup.questions !== false}:${setup.wait ?? ''}`
      : ''
  const [taken, setTaken] = useState('')
  const pickedBeforeRead = useRef<{
    model?: boolean
    effort?: boolean
    mode?: boolean
    questions?: boolean
    wait?: boolean
  }>({})
  const pickedFor = useRef(chat?.id ?? null)
  if (pickedFor.current !== (chat?.id ?? null)) {
    pickedFor.current = chat?.id ?? null
    pickedBeforeRead.current = {}
  }
  if (setup && stamp !== taken) {
    const kept = taken === '' ? pickedBeforeRead.current : {}
    setTaken(stamp)
    if (!kept.model) {
      if (theirs) setModel(theirs)
      // One its agent doesn't list now stays the chat's own (chat/ownModel.ts).
      else if (chosenModel === null) setModel(ownModelKey(setup.agent, setup.model))
    }
    if (!kept.effort) setEffort(setup.effort)
    if (!kept.mode && setup.mode !== permission) {
      setPermission(setup.mode)
      setPermissionMoved(true)
    }
    if (!kept.questions) setQuestions(setup.questions !== false)
    if (!kept.wait) setWait(setup.wait ?? null)
  }
  useEffect(() => {
    if (taken !== '') pickedBeforeRead.current = {}
  }, [taken])
  // A new chat's box takes up the server's composer defaults when the window had chosen
  // nothing yet (features/defaults/choices.ts: an upgrade from 0.5.1).
  const newBox = !chat
  // Changed in Settings while this new chat's box is open: it starts on that from now on.
  const [follows, setFollows] = useState(fixed)
  if (follows !== fixed) {
    setFollows(fixed)
    if (newBox) {
      const next = startChoices(fixed)
      const remodelled = follows.model?.key !== fixed.model?.key
      if (remodelled) setModel(null)
      if (remodelled || follows.effort !== fixed.effort) setEffort(next.effort)
      if (follows.mode !== fixed.mode) setPermission(next.mode)
      if (follows.place !== fixed.place) {
        setWorkspace(fixed.place ?? 'local')
        setWorkspaceMoved(false)
      }
    }
  }
  // What you picked in this box stays, whatever a phone picks meanwhile.
  const pickedHere = useRef(false)
  useEffect(() => {
    if (!newBox) return
    pickedHere.current = false
    return onChoicesSeeded((seeded) => {
      if (pickedHere.current) return
      if (seeded.effort) setEffort(seeded.effort)
      setPermission(seeded.mode)
      if (seeded.model && runs(seeded.model)) setModel(seeded.model)
    })
  }, [newBox])
  // No folder: a chat with no project (the host gives it a folder of its own), so there's
  // no branch to show either.
  const none = chat ? chat.cwd === '' : here === NO_FOLDER
  const place = chat ? placeName(chat.cwd) : here.name
  const glyph = chat ? projects.find((one) => one.id === chat.cwd)?.icon : here.icon
  const hue = chat ? projects.find((one) => one.id === chat.cwd)?.color : here.color
  // A new chat's folder shows a branch only once git has said it's a repository (a folder with
  // no git has no branch to show); what git said is kept per folder, so a switch back shows it
  // at once. The designer's demo and the example projects have their made-up branches.
  if (repo && !repo.failed) repoSeen.set(repo.path, repo.repo)
  const branched = chat
    ? !!chat.branch
    : !none && (!real() || !here.opened || (repo?.repo ?? repoSeen.get(here.id)) === true)
  // What sending needs: an agent that runs the model, and a real folder to work in or none
  // at all (in a plain browser the stand-in agent needs neither).
  const agent = chat ? ownRuns(model) : runs(model)
  const folder = chat ? chat.cwd : here.opened || none || !host.available ? here.id : null
  // The model's agent isn't offered by this build (a chat from an older profile): its name.
  const withheld = roster.complete ? notInBuild(inUse.provider.id, roster.offered) : undefined
  // Why this can't be sent as it is, or git's reason a branch pick failed (chat/composerNote).
  // The project's folder is gone as the server last looked: said now, not after a send.
  const goneFolders = useGoneFolders()
  const goneFolder = chat ? chat.cwd : here.opened ? here.id : ''
  const gone = goneFolder !== '' && goneFolders.has(goneFolder)
  // No agent can take a chat (none that can run lists a model): said rather than leaving Enter
  // doing nothing, and a named agent's note then points at Settings, not at another model.
  const noAgent = roster.known && roster.complete && usable(agents, true).length === 0
  const note = composerNote({
    agent: !!agent,
    runner: !!runner,
    example: folder === null,
    switchFailed: !chat && switchError?.cwd === here.id && !!switchError.text,
    noPictures:
      runner?.can?.images === false &&
      parts.some(
        (part) => 'attachment' in part && goesAsPicture(attachments.current.get(part.attachment)),
      ),
    noVoice:
      agent !== null &&
      !inUse.audio &&
      parts.some(
        (part) =>
          'attachment' in part &&
          isVoiceMessage(attachments.current.get(part.attachment)?.name ?? ''),
      ),
    // The agent can't ask: say so rather than only showing another chip, or a mode that
    // promises to ask before commands.
    cantAsk: !!runner && askLost(permission, mode.id, runner.can?.ask !== false),
    noAgent,
    notInBuild: !runner && !!withheld,
    gone,
  })
  const whileBusy = whileWorkingWords(useWhileWorking(), canSteer)
  const [dropping, setDropping] = useState(false)
  // A chat in its own checkout reads its files, commands and skills there.
  const cwd = chat ? chat.checkout || chat.cwd : folder
  const commandAgent = agent?.agent ?? info?.setup?.agent ?? chat?.agent ?? ''
  const commandAccount = account || info?.account || ''
  const commandChat = chat?.id ?? ''
  const listed = useCommands(cwd, commandAgent, commandAccount, commandChat)
  const saved = usePromptCommands()
  const [slash, setSlash] = useState<{
    typed: string
    active: number
    mid?: boolean
    moved?: boolean
  } | null>(null)
  const [slashShut, setSlashShut] = useState<string | null>(null)
  // The prompt Arrow Up put back and how many before the last it is: while it is unchanged,
  // Arrow Up goes further back, Arrow Down forward again and Escape takes it out.
  const recalled = useRef<{ text: string | null; back: number } | null>(null)
  // The command the menu put into a sentence: Enter runs that one from there. A name you
  // wrote out yourself is a word of the sentence.
  const put = useRef<string | null>(null)
  // Yolren's own commands as the chat and the agent in use allow (commands.ts).
  const context: CommandContext = {
    feedback: useCanSendFeedback(),
    ...(info?.can?.fork === false ? { fork: false } : {}),
    ...(runner ? { models: (runner.models ?? []).map((one) => one.name) } : {}),
    ...(runner ? { efforts: effortLevels(inUse) } : {}),
    ...(parallel ? { parallel: true } : {}),
  }
  const commands = slash
    ? inMenu(
        slash.mid
          ? midCommands(!!chat, context, saved)
          : commandsFor(listed, !!chat, context, saved),
        slash.typed,
        runner?.name,
        { mid: slash.mid },
      )
    : []
  const slashOpen = slash !== null && slashShut !== slash.typed && commands.length > 0
  // Yolren's @ mentions: the project's files, from the host's list (as Go to file reads it).
  const root = cwd ?? ''
  const files = useFiles(root)
  const filesCut = useFilesCut(root)
  // A chat with no project has none: said on the bare @, rather than a key that does nothing.
  const noFiles = none && root === ''
  const [mention, setMention] = useState<{ typed: string; active: number } | null>(null)
  const [mentionShut, setMentionShut] = useState<string | null>(null)
  const typedAt = mention?.typed
  const found = useMemo(
    () => (typedAt !== undefined && files ? filesFor(files, root, typedAt) : []),
    [files, root, typedAt],
  )
  const filesSlow = useSlowFiles(root, mention !== null && files === null)
  const mentionAt = Math.min(mention?.active ?? 0, Math.max(0, found.length - 1))
  const mentionOpen =
    mention !== null &&
    mentionShut !== mention.typed &&
    (found.length > 0 ||
      filesSlow ||
      (filesCut && mention.typed !== '') ||
      (noFiles && mention.typed === ''))
  const form = useRef<HTMLFormElement>(null)
  // TasteCode's: Ctrl Enter (⌘Enter on a Mac) while the agent works hands the message to it
  // now instead of after its turn (chat/Queued.tsx).
  const steering = useRef(false)
  const field = useRef<HTMLDivElement>(null)
  const plus = useRef<HTMLButtonElement>(null)
  const row = useRef<HTMLDivElement>(null)
  useRowFit(row)
  const fileInput = useRef<HTMLInputElement>(null)
  const caret = useRef<Range | null>(null)
  const shown = useRef(new Set<number>())
  const empty = parts.length === 0
  const written = saysSomething(parts)
  const canSend = agent !== null && folder !== null && chatRead
  const ready = written && canSend
  // TasteCode's: sent before the agents have all answered, it goes once they have and, in a
  // chat, once the chat (its own model) is read (features/composer/held.ts).
  const readStatus = useChatReadStatus(chat?.id ?? null)
  const readFailed = Boolean(chat && readStatus.failed)
  const serverFailed = useServerStartFailure() !== null
  const engineState = useEngineState()
  const dialling = engineState === 'connecting' || engineState === 'reconnecting'
  // No server comes by itself: the words stay in the box (S024). While the line only went, a
  // message goes to its chat, waits there and is back here if the line stays away too long.
  const serverDown =
    serverFailed || (real() && engineState !== null && engineState !== 'open' && !dialling)
  // Never connected yet: what the window knows of the chats is from last time, so it is held here.
  const unopened = real() && engineState === 'connecting'
  // The attachments that kept the last message from going, by name, until the next send.
  const [unread, setUnread] = useState<string[]>([])
  // Why a command did nothing, until the words change or are sent.
  const [commandNote, setCommandNote] = useState<string | null>(null)
  const firstText = parts[0] && 'text' in parts[0] ? parts[0].text.trimStart() : ''
  const heldCommandReady =
    chatRead && roster.complete && written && /^\/(model|effort|parallel)\b/i.test(firstText)
  const { hold, unsent, waits, readUnsent } = useHeldSend({
    parts,
    ready:
      (ready || heldCommandReady) &&
      !worktreePending &&
      !worktreeBlocked &&
      !serverDown &&
      !unopened,
    settled: roster.complete && (chatRead || readFailed) && !worktreePending && !unopened,
    form,
    failed: serverDown,
    away: real() && dialling,
    readFailed,
  })
  const waitsForFiles = useFilesFirst({
    key: boxKey,
    field,
    form,
    say: (late) =>
      setCommandNote((was) => (late ? FILES_LOADING : was === FILES_LOADING ? null : was)),
  })
  useFieldGlide(field)
  // Skills and MCP servers from $ and @, the microphone (features/composer).
  const extras = useComposerExtras({
    field,
    form,
    chat: chat?.id ?? null,
    cwd,
    agent: info?.setup?.agent ?? agent?.agent ?? null,
    account,
    busy: working,
    place: () => placeFor(),
    hears: inUse.audio === true,
    attach: (files) => attach(files),
    commands: listed,
  })

  useLayoutEffect(() => {
    const from = takeSentFrom()
    const box = form.current
    if (!chat || !from || !box || performance.now() - from.at > 800) return
    const to = box.getBoundingClientRect()
    const dx = from.rect.left - to.left
    const dy = from.rect.top - to.top
    if (reducedMotion() || Math.hypot(dx, dy) < 1) return
    box.animate([{ translate: `${dx}px ${dy}px` }, { translate: '0 0' }], {
      duration: 460,
      easing: 'cubic-bezier(0.25, 1, 0.5, 1)',
    })
  }, [])

  useLayoutEffect(() => {
    const box = field.current
    if (!box) return
    const draft = chat ? takeDraft(chat.id) : undefined
    if (draft) {
      boxes.delete(chat!.id)
      box.textContent = draft
      setParts(partsOf(box))
      return
    }
    const was = boxes.get(boxKey)
    if (!was) return
    boxes.delete(boxKey)
    box.replaceChildren(...was.box.childNodes)
    for (const [id, item] of was.files) attachments.current.set(id, item)
    shown.current = new Set(
      [...box.querySelectorAll<HTMLElement>('.yl-inline')].map((chip) =>
        Number(chip.dataset['id']),
      ),
    )
    setParts(partsOf(box))
  }, [])

  // What you typed and didn't send stays with the chat (TasteCode's, features/drafts).
  useKeptDraft(field, boxKey, parts, setParts, attachments, shown)
  const whose = { cwd, agent: info?.setup?.agent ?? agent?.agent ?? '', account }
  useBoxPicks({
    field,
    box: boxKey,
    ...whose,
    drawn: () => {
      const box = field.current
      if (!box) return
      for (const chip of box.querySelectorAll<HTMLElement>('.yl-inline'))
        shown.current.add(Number(chip.dataset['id']))
      setParts(partsOf(box))
    },
  })

  // Files dropped anywhere on this chat's page, not only on the box, are attached here, as
  // they would be on the box. (The window refuses a drop nowhere taken, so it never opens
  // the file in place of the app.)
  const attachDropped = useRef<(files: Iterable<File>) => void>(() => {})
  useEffect(() => {
    const page = form.current?.closest<HTMLElement>('.yl-page')
    if (!page) return
    const elsewhere = (e: DragEvent) =>
      !!e.dataTransfer &&
      carriesFiles([...e.dataTransfer.types]) &&
      !form.current?.contains(e.target as Node | null) &&
      // Beside the box folders become projects (features/sidebar/folderDrop), which gives the
      // files among them back to this box.
      !foldersIn(e.dataTransfer)
    const over = (e: DragEvent) => {
      if (!elsewhere(e)) return
      e.preventDefault()
      e.dataTransfer!.dropEffect = 'copy'
      setDropping(true)
    }
    const leave = (e: DragEvent) => {
      if (!page.contains(e.relatedTarget as Node | null)) setDropping(false)
    }
    const drop = (e: DragEvent) => {
      setDropping(false)
      if (!elsewhere(e)) return
      e.preventDefault()
      attachDropped.current(e.dataTransfer!.files)
    }
    page.addEventListener('dragover', over)
    page.addEventListener('dragleave', leave)
    page.addEventListener('drop', drop)
    const stop = takesFiles(field.current!, (files) => attachDropped.current(files))
    return () => {
      stop()
      page.removeEventListener('dragover', over)
      page.removeEventListener('dragleave', leave)
      page.removeEventListener('drop', drop)
    }
  }, [])

  // Keeps the last place you were in the field. An open menu goes with what's typed at the
  // caret: once that is elsewhere, a pick would take out other words.
  const menusFollow = useRef(() => {})
  useEffect(() => {
    const track = () => {
      if (field.current && isInserting(field.current)) return
      const at = field.current && selectionIn(field.current)
      if (at) caret.current = at.cloneRange()
      menusFollow.current()
    }
    document.addEventListener('selectionchange', track)
    return () => document.removeEventListener('selectionchange', track)
  }, [])

  // As the box goes, before another is drawn: the last tab closed puts a New chat box in its
  // place at once, which takes up what this one held.
  useLayoutEffect(() => {
    const all = attachments.current
    const box = field.current
    return () => {
      if (box && partsOf(box).length && !isForgotten(boxKey)) {
        boxes.set(boxKey, { box, files: new Map(all) })
        return
      }
      for (const item of all.values()) if (item.preview) URL.revokeObjectURL(item.preview)
    }
  }, [])

  const sync = () => {
    const box = field.current
    if (!box) return
    setCommandNote(null)
    if (box.textContent === '' && !box.querySelector('.yl-inline')) box.replaceChildren()
    const chips = [...box.querySelectorAll<HTMLElement>('.yl-inline')]
    for (const chip of chips) if (!shown.current.has(Number(chip.dataset['id']))) growIn(chip)
    shown.current = new Set(chips.map((chip) => Number(chip.dataset['id'])))
    setParts(partsOf(box))
    if (put.current && !new RegExp(`/${put.current}\\s`).test(box.textContent ?? ''))
      put.current = null
    readMenus(box)
  }

  /** What's typed at the caret, for the @ sheet and the slash menu. */
  const readMenus = (box: HTMLElement) => {
    const named = root || noFiles ? mentionTyped(lineBefore(box) ?? '') : null
    // "Write it down in @linear.": the sentence ended, and Enter sends it.
    if (named !== null && !endsSentence(`@${named}`, whose)) {
      if (!mention && root) readFiles(root)
      setSlash(null)
      return setMention((was) => (was?.typed === named ? was : { typed: named, active: 0 }))
    }
    setMention(null)
    setMentionShut(null)
    const typing = /^\/([\p{L}\p{N}_:.-]*)$/u.exec(box.textContent ?? '')
    if (typing && !box.querySelector('.yl-inline')) {
      if (cwd !== null) askCommands(cwd, commandAgent, commandAccount, commandChat)
      return setSlash((was) =>
        was?.typed === typing[1] && !was?.mid ? was : { typed: typing[1]!, active: 0 },
      )
    }
    const mid = /(?:^|\s)\/([\p{L}\p{N}_-]*)$/u.exec(lineBefore(box) ?? '')
    if (!mid) {
      setSlashShut(null)
      return setSlash(null)
    }
    setSlash((was) =>
      was?.typed === mid[1] && was?.mid ? was : { typed: mid[1]!, active: 0, mid: true },
    )
  }
  useEffect(() => {
    menusFollow.current = () => {
      if (field.current && (mention || slash)) readMenus(field.current)
    }
  })

  const putCommand = (command: ChatCommand, go: boolean) => {
    const box = field.current
    if (!box) return
    box.focus({ preventScroll: true })
    // A saved prompt goes in where its name was typed, and waits there for you.
    if (command.text !== undefined) {
      selectBefore((slash?.typed.length ?? 0) + 1)
      insertHere(box, command.text)
      return setSlash(null)
    }
    if (slash?.mid) {
      const typed = slash.typed
      if (!lineBefore(box)?.endsWith(`/${typed}`)) return setSlash(null)
      // Written out in full it may be a word of the sentence: it runs, and the word stays.
      if (command.hint || typed !== command.name)
        replaceBefore(typed.length + 1, command.hint ? `/${command.name} ` : '')
      if (command.hint) put.current = command.name
      setSlash(null)
      if (!command.hint) runOwn(`/${command.name}`)
      return
    }
    const all = document.createRange()
    all.selectNodeContents(box)
    caretAt(all)
    document.execCommand('insertText', false, `/${command.name}${go ? '' : ' '}`)
    setSlash(null)
    if (go) form.current?.requestSubmit()
  }

  /** Says why what was typed is still in the box; the box has room for one note. */
  const stay = (why: string) => {
    setParallelNote(null)
    setCommandNote(why)
  }

  /** Runs one of Yolren's own commands. False: it isn't one. 'kept': it couldn't be done or
      named nothing there is, so nothing was changed; a note says so and the words stay. */
  const runOwn = (text: string): false | 'done' | 'kept' => {
    const own = ownCommand(text, !!chat, context)
    if (!own) return false
    const { name, rest } = own
    if (name === 'clear') onCommand?.(name)
    else if (name === 'fork') {
      if (onCommand?.(name) === undefined) {
        stay(CANT_FORK)
        return 'kept'
      }
    } else if (name === 'rename' && chat && rest) renameChat(chat.id, rest)
    else if (name === 'feedback') {
      if (!openFeedback('slash_command', { message: rest, chat: chat?.id })) {
        stay(FEEDBACK_OFF)
        return 'kept'
      }
    } else if (name === 'status') setStatusOpen(true)
    else if (name === 'parallel') {
      const cwd = chat ? chat.cwd : folder
      if (!agent || !cwd) {
        setParallelNote(NEEDS_FOLDER)
        // Its prompt stays in the box, to be sent once there is a folder.
        return startsRuns(rest) ? 'kept' : 'done'
      }
      setParallelNote('…')
      let started = false
      // No runs came of it: what was typed goes back in the box.
      const back = () => {
        if (!started && startsRuns(rest)) handToBox(chat?.id ?? null, [{ text }])
      }
      void runParallel(rest, {
        cwd,
        setup: {
          ...agent,
          effort: level,
          mode: mode.id,
          ...tierFor(inUse.id),
          ...(account ? { account } : {}),
        },
        // From the branch the box shows; from a chat, where that chat's folder is.
        ...(!chat && (startsFrom ?? repo?.branch) ? { where: { base: onBranch } } : {}),
        ...(chat ? { source: chat.id } : {}),
        ...(runner?.models ? { models: runner.models } : {}),
        onStarted: () => (started = true),
      }).then(
        (said) => {
          setParallelNote(said || null)
          back()
        },
        (error: unknown) => {
          setParallelNote(error instanceof Error ? error.message : String(error))
          back()
        },
      )
    } else if (name === 'goal') {
      if (chat && rest.toLowerCase() === 'clear') keepGoal(chat.id, null)
    } else if (name === 'until') {
      if (chat) workUntil(chat.id, rest)
    } else if (name === 'model' && !rest.trim()) {
      // No model named: the picker, as the slash menu promises ("/model opens the model picker").
      setPicker({ fromKeys: true })
    } else if (
      (name === 'model' || name === 'effort') &&
      (!chatRead ||
        (runner ? runner.modelsState === 'loading' && !runner.models?.length : !roster.complete))
    ) {
      // Which models and levels there are isn't known yet, so none is said to be missing.
      stay(!chatRead ? CHAT_LOADING : AGENTS_LOADING)
      return 'kept'
    } else if (name === 'model' && !runner?.models?.length) {
      // No agent whose models it could mean, or one that lists none: the picker shows what
      // there is.
      setPicker({ fromKeys: true })
    } else if (name === 'model' && runner) {
      // One of the agent in use's models, by its id, its name or a part of its name.
      const named = modelsNamed(runner, rest)
      const id = named.length === 1 ? pickerModel(runner.id, named[0]!.id) : null
      if (!id) {
        stay(modelNote(runner.name, rest.trim(), named.length > 1))
        return 'kept'
      }
      setModel(id)
      rememberChatModel(id)
      choose({ model: id })
    } else if (name === 'effort') {
      // A level by its own word or by the name its picker shows.
      const typed = rest.trim().toLowerCase()
      const named = inUse.efforts.find(
        (one) => one.toLowerCase() === typed || effortName(one).toLowerCase() === typed,
      )
      if (!named) {
        stay(effortNote(inUse.name, rest.trim(), inUse.efforts.map(effortName)))
        return 'kept'
      }
      if (scale.mode && isEffortMode(named)) scale.mode.set(true)
      else pickEffort(named)
    }
    return 'done'
  }

  /** Empties the box; the files its chips stood for, for what still needs them. */
  const clearBox = () => {
    const files = new Map(attachments.current)
    attachments.current.clear()
    shown.current.clear()
    field.current?.replaceChildren()
    caret.current = null
    put.current = null
    setParts([])
    setMention(null)
    setSlash(null)
    return files
  }

  /** Takes a command's name off the front of the box: what came `after` it stays, chips and all. */
  const takeName = (after: string) => {
    const box = field.current
    if (!box) return
    const chip = box.querySelector('.yl-inline')
    const rest = document.createRange()
    rest.selectNodeContents(box)
    if (chip) rest.setStartBefore(chip)
    else rest.collapse(false)
    box.replaceChildren(after, rest.extractContents())
    caretAt(endOf(box))
    sync()
  }

  /** Where you were typing in the box, or `at` (a drop at `x`): never inside a chip. */
  const placeFor = (at?: Range | null, x?: number) => {
    const box = field.current!
    const inside = [at, caret.current].find(
      (range) => range && box.contains(range.commonAncestorContainer),
    )
    return inside ? besideChip(inside.cloneRange(), x) : endOf(box)
  }

  /** Sets chips in where you were typing (or at `at`), a space on either side. */
  const setIn = (added: Attachment[], at?: Range | null, x?: number) => {
    const box = field.current
    if (!box) return
    if (added.length === 0) return
    const range = placeFor(at, x)
    range.deleteContents()
    const run = document.createDocumentFragment()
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
    // The last chip is brought into view, again as each one has grown to its size and may have
    // pushed it a line down.
    const show = () => showIn(box, set.at(-1)!.chip)
    set.forEach(({ chip, gap }, i) => {
      const beside = { before: i === 0 && lead ? widthOf(lead) : 0, after: gap ? widthOf(gap) : 0 }
      void growIn(chip, beside, i * 60)?.then(show)
    })
    // Out of sight (a message handed back to it), the box leaves the caret where you type.
    if (inView(box)) {
      box.focus({ preventScroll: true })
      const onward = document.createRange()
      onward.setStartAfter(last)
      onward.collapse(true)
      caretAt(onward)
    }
    show()
    sync()
  }

  const attach = (files: Iterable<File>, at?: Range | null, x?: number) =>
    setIn([...files].map(attachmentOf), at, x)
  attachDropped.current = attach

  /** A file picked from the @ sheet: a chip in place of the @ and what was typed after it. */
  const putMention = (relative: string) => {
    const box = field.current
    if (!box || !mention || !root) return
    box.focus({ preventScroll: true })
    if (!lineBefore(box)?.endsWith(`@${mention.typed}`)) return setMention(null)
    replaceBefore(mention.typed.length + 1, '')
    setMention(null)
    setIn([mentionFor(joinPath(root, relative), relative)], selectionIn(box))
  }

  /** The chips on their way out. A key pressed meanwhile first takes them out at once: what it
      types goes where they stood, not behind them. */
  const chipsLeaving = useRef(new Set<() => void>())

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
    const out = () => {
      // The box may hold another chat's words by now.
      if (!chipsLeaving.current.delete(out) || !box.contains(chip)) return
      box.focus({ preventScroll: true })
      caretAt(gone)
      document.execCommand('delete')
    }
    chipsLeaving.current.add(out)
    const motion = await foldOut(chip, beside)
    out()
    motion?.cancel()
    delete chip.dataset['leaving']
    delete chip.dataset['moving']
  }

  const startSlash = () => {
    const box = field.current
    if (!box) return
    box.focus({ preventScroll: true })
    const at = placeFor()
    caretAt(at)
    // After a word a space first: the menu opens for a slash at a word's start only.
    const { before } = textAround(at)
    document.execCommand('insertText', false, before && !/\s$/.test(before) ? ' /' : '/')
  }

  const focusField = () => {
    const box = field.current
    if (!box || box.closest('[inert]') || firstRunUp(box.closest('.yl-page'))) return
    box.focus({ preventScroll: true })
    if (document.activeElement === box) caretAt(placeFor())
  }

  /** A message that couldn't go because files in it can't be read, back in the box as it was
      written, after anything typed since; without those files, which would only stop it again. */
  const takeBackUnread = (
    written: Node[],
    files: Map<number, Attachment>,
    { files: lost, rest }: Pick<UnreadFiles, 'files' | 'rest'>,
  ) => {
    const names = lost.map((one) => one.name)
    const box = field.current
    if (!box) {
      // The chat was left meanwhile: its box takes it, and says why, once it's drawn again.
      letGo(files)
      return handToBox(chat?.id ?? null, rest, unreadNote(names))
    }
    const back = document.createElement('div')
    back.append(...written)
    for (const { id, preview } of lost) {
      back.querySelector(`.yl-inline[data-id="${id}"]`)?.remove()
      if (preview) URL.revokeObjectURL(preview)
      files.delete(id)
    }
    setUnread(names)
    // It was those files alone: the blanks beside them are nothing to put back.
    if (!saysSomething(partsOf(back))) return
    if (partsOf(box).length) box.append('\n\n')
    for (const [id, item] of files) {
      attachments.current.set(id, item)
      shown.current.add(id)
    }
    box.append(...back.childNodes)
    setParts(partsOf(box))
    if (!inView(box)) return
    box.focus({ preventScroll: true })
    caretAt(endOf(box))
  }

  useLayoutEffect(() => {
    if (!autoFocus) return
    const before = document.activeElement
    focusField()
    if (document.activeElement === field.current) return
    const frame = requestAnimationFrame(() => {
      if (document.activeElement === before || document.activeElement === document.body)
        focusField()
    })
    return () => cancelAnimationFrame(frame)
  }, [autoFocus])

  const send = (e: FormEvent) => {
    e.preventDefault()
    const box = field.current
    if (!box) return
    setUnread([])
    setCommandNote(null)
    const steer = steering.current && working
    steering.current = false
    // Read from the box itself: what a menu just put in there isn't drawn yet.
    const now = partsOf(box)
    const something = saysSomething(now)
    // The files of a kept draft may still be on their way into the box: they go with it.
    const again = () => {
      steering.current = steer
      form.current?.requestSubmit()
    }
    if (something && waitsForFiles(box, again)) return
    // One of Yolren's own commands: done here, and the box cleared.
    const words = now.every((part) => !('attachment' in part))
      ? now.map((part) => ('text' in part ? part.text : '')).join('')
      : ''
    // Words after one that takes none are still yours: sent, or left in the box they're for.
    const lead = now[0] && 'text' in now[0] ? now[0].text : ''
    // Never let a typed feedback draft fall through to the chat when the inbox is absent.
    if (!context.feedback && /^\s*\/feedback(?:\s|$)/.test(lead)) return stay(FEEDBACK_OFF)
    const own = lead.trimStart().startsWith('/')
      ? ownCommand(lead, !!chat, context)?.name
      : undefined
    const after = lead.replace(/^\s*\/[\w-]+\s*/, '')
    const rest: Part[] = [...(after ? [{ text: after }] : []), ...now.slice(1)]
    const follows = saysSomething(rest)
    // Hold messages and setup-dependent commands until the chat's own setup is read (S011):
    // never send with New chat's placeholder agent, model or access level.
    const localOnly =
      own === 'clear' ||
      own === 'fork' ||
      own === 'rename' ||
      own === 'feedback' ||
      own === 'status' ||
      own === 'until' ||
      (own === 'goal' && /^\/goal\s+clear$/i.test(words.trim()))
    if (!chatRead && something && !localOnly) {
      hold(now)
      return
    }
    if (follows && own === 'status') {
      setStatusOpen(true)
      return takeName(after)
    }
    if (follows && (own === 'clear' || own === 'fork')) {
      const opened = onCommand?.(own)
      if (opened !== undefined) {
        const files = clearBox()
        const hand = (parts: ChatPart[], note?: string) => {
          letGo(files)
          handToBox(opened, parts, note)
        }
        void outgoing(rest, files).then(
          (parts) => hand(parts),
          (error: unknown) => {
            if (!(error instanceof UnreadFiles)) throw error
            hand(error.rest, leftOutNote(error.files.map((one) => one.name)))
          },
        )
        return
      }
      if (own === 'fork') return stay(CANT_FORK)
      // New chat's own box: the chat is new already.
      return takeName(after)
    }
    // /parallel with attachments (S064): turn @ mentions into their relative paths for the run
    // prompt, and keep the draft with a note when a picture or file cannot be passed on.
    if (own === 'parallel' && !words) {
      const items = now.flatMap((part) =>
        'attachment' in part ? [attachments.current.get(part.attachment)] : [],
      )
      if (items.some((item) => !item || item.kind !== 'mention')) {
        stay(PARALLEL_NO_FILES)
        return
      }
      const parallelText = now
        .map((part) => {
          if ('text' in part) return part.text
          const item = attachments.current.get(part.attachment)
          return item?.kind === 'mention' ? mentionWords(item.name) : ''
        })
        .join('')
      const ranParallel = runOwn(parallelText)
      if (ranParallel === 'kept') return
      if (ranParallel) {
        letGo(clearBox())
        setSlash(null)
        return
      }
    }
    const goal = /^\/goal\s+([\s\S]+)$/.exec(words.trim())
    const goalText = goal && goal[1]!.trim().toLowerCase() !== 'clear' ? goal[1]!.trim() : ''
    const ran = !goalText && words.startsWith('/') && runOwn(words)
    if (ran === 'kept') return
    if (ran) {
      letGo(clearBox())
      setSlash(null)
      return
    }
    if (
      !something ||
      !agent ||
      folder === null ||
      !chatRead ||
      serverDown ||
      unopened ||
      worktreePending ||
      worktreeBlocked
    ) {
      if (something && !worktreeBlocked) hold(now)
      return
    }
    setStatusOpen(false)
    // The box clears at once; the message goes when its attachments have been read.
    const sending: Part[] = goalText
      ? [
          {
            text: `My goal for this chat: ${sentence(goalText)} Work toward it, and tell me when it's reached.`,
          },
        ]
      : now
    // Without a base a private checkout starts at the commit its folder is on, branch or not.
    const other = startsFrom && startsFrom !== repo?.branch ? { base: startsFrom } : {}
    used(wordsOfBox(box), whose)
    const typed = [...box.childNodes]
    const from = form.current?.getBoundingClientRect()
    const files = clearBox()
    box.focus()
    const before = chat ? reading.get(chat.id) : undefined
    const go = (message: ChatPart[]) => {
      letGo(files)
      // Send now: before the message, so the Stop is only for what was sent before it. A new chat
      // is still made with that: the agent knows what this message goes on from.
      if (chat && working && whileWorking() === 'now') stopChat(chat.id, true)
      const id = sendMessage(
        chat?.id ?? null,
        message,
        {
          ...agent,
          effort: level,
          mode: mode.id,
          ...(questions ? {} : { questions: false }),
          ...(wait === null ? {} : { wait }),
          ...tierFor(inUse.id),
          ...(account ? { account } : {}),
        },
        chat ? undefined : folder,
        undefined,
        undefined,
        !chat && runsIn === 'worktree' && real() ? { isolate: true, ...other } : undefined,
        steer,
        extras.from(),
      )
      if (goalText) keepGoal(id, goalText.slice(0, 280))
      if (chat) return
      extras.started()
      if (from) sentFrom = { rect: from, at: performance.now() }
      onSent?.(id)
    }
    const message = outgoing(sending, files)
    const going = Promise.allSettled([message, before])
      .then(() => message)
      .then(go, (error: unknown) =>
        takeBackUnread(
          typed,
          files,
          error instanceof UnreadFiles ? error : { files: [], rest: [] },
        ),
      )
    if (!chat) return
    reading.set(chat.id, going)
    void going.finally(() => {
      if (reading.get(chat.id) === going) reading.delete(chat.id)
    })
  }

  /** A branch picked (TasteCode's, features/git): a chat in the folder itself works on the
      branch the folder is on, so the folder switches to it at once (git's reason under the
      box if it can't, and the chip back on the branch it's on); for a private checkout it's
      only where that checkout starts. */
  const pickBranch = (name: string, move = switchBranch) => {
    setSwitchError(null)
    if (!real()) return setBranch(name)
    const cwd = here.id
    if (runsIn === 'worktree') return setBase({ project: cwd, branch: name })
    if (name === repo?.branch) return
    setSwitching({ cwd, branch: name })
    void move(cwd, name).then((done) => {
      if (!done.ok) setSwitchError({ cwd, text: done.error ?? '' })
      setSwitching((was) => {
        if (was?.cwd !== cwd || was.branch !== name) return was
        return done.ok ? { ...was, done: { read: latest.current } } : null
      })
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
    wait?: Wait
    /** With a model of another agent: the account to go on in there. */
    account?: string
  }) => {
    // Another model keeps the effort's intent on its own scale (models.ts: carryEffort).
    const next = change.model ? modelById(change.model) : undefined
    const carried = next ? carryEffort(level, inUse, next, chat?.id) : undefined
    if (carried !== undefined) setEffort(carried)
    // Only merge explicitly changed defaults into saved choices (S015): never let an open
    // chat's mode or an agent's fallback mode widen defaults for new chats.
    if (
      change.effort !== undefined ||
      change.mode !== undefined ||
      change.questions !== undefined ||
      change.wait !== undefined
    ) {
      const kept = loadChoices()
      saveChoices({
        effort: change.effort ?? kept.effort,
        mode: change.mode ?? kept.mode,
        questions: change.questions ?? kept.questions,
        wait: change.wait === undefined ? kept.wait : change.wait,
      })
    }
    if (change.model !== undefined || change.effort !== undefined || change.mode !== undefined) {
      pickedHere.current = true
      shareChoices()
    }
    if (!chat) return
    if (!chatRead) {
      if (change.model !== undefined) pickedBeforeRead.current.model = true
      if (change.effort !== undefined || carried !== undefined)
        pickedBeforeRead.current.effort = true
      if (change.mode !== undefined) pickedBeforeRead.current.mode = true
      if (change.questions !== undefined) pickedBeforeRead.current.questions = true
      if (change.wait !== undefined) pickedBeforeRead.current.wait = true
    }
    const runsIt = change.model ? runs(change.model) : null
    const currentAgent = setup?.agent ?? chat.agent
    setChatSetup(chat.id, {
      ...(change.effort !== undefined ? { effort: change.effort } : {}),
      ...(change.mode ? { mode: change.mode } : {}),
      // A model of another agent moves the chat to that agent.
      ...(runsIt
        ? {
            model: runsIt.model,
            effort: carried ?? level,
            ...(runsIt.agent !== currentAgent
              ? {
                  agent: runsIt.agent,
                  // In a mode the agent it moves to can run. Before the chat is read the box
                  // still has New chat's mode: the engine takes the chat's own then.
                  ...(chatRead || change.mode || pickedBeforeRead.current.mode
                    ? { mode: runnableMode(runsIt.agent, change.mode ?? mode.id) }
                    : {}),
                }
              : {}),
          }
        : {}),
      ...(change.questions !== undefined ? { questions: change.questions } : {}),
      ...(change.wait !== undefined ? { wait: change.wait } : {}),
      ...(change.account !== undefined ? { account: change.account } : {}),
    })
  }
  const pickEffort = (picked: string) => {
    setEffort(picked)
    choose({ effort: picked })
  }
  const scale = useEffortScale(inUse, level, pickEffort, chat?.id)
  const pickModel = (id: string) => {
    setModel(id)
    rememberChatModel(id)
    choose({ model: id })
  }
  const pickMode = (id: string) => {
    if (id === mode.id) return
    setPermissionMoved(true)
    setPermission(id as PermissionId)
    choose({ mode: id as PermissionId })
  }
  // Only where the agent's questions can be turned away.
  const asks = runner?.can?.questions !== false && info?.can?.questions !== false
  const flipQuestions = () => {
    setQuestions(!questions)
    choose({ questions: !questions })
  }
  const settleWait = (next: Wait) => {
    setWait(next)
    choose({ wait: next })
  }

  const openTray = (which: TrayMenu) => (e: MouseEvent<HTMLButtonElement>) => {
    const fromKeys = e.detail === 0
    setTray((open) => (open?.which === which ? null : { which, fromKeys }))
  }

  /** Where the focus goes as a menu of the box closes: back to its button when the keys closed it.
      A choice made with the mouse had the focus in the menu, which goes: what comes next is
      typed, so the box takes it. A click elsewhere has its own place for it. */
  const focusAfter = (
    button: RefObject<HTMLButtonElement | null>,
    returnFocus: boolean,
    picked = false,
  ) => {
    if (returnFocus) button.current?.focus({ preventScroll: true })
    else if (picked) focusField()
  }

  const closeTray = (
    chip: RefObject<HTMLButtonElement | null>,
    returnFocus: boolean,
    picked?: boolean,
  ) => {
    setTray(null)
    focusAfter(chip, returnFocus, picked)
  }

  const picked = (input: HTMLInputElement) => {
    if (input.files) attach(input.files)
    input.value = ''
  }

  // The account (two or more signed in) and where it runs: on the tray line under the card on the
  // New chat page; in a chat, whose header names its folder, there is no tray and they join the
  // first line (the account to choose, a worktree worth knowing).
  const docked = Boolean(chat)
  const accountButton = namesAccount && (
    <button
      ref={accountChip}
      type="button"
      className="yl-chat__chip yl-chat__chip--account"
      aria-label={`Account: ${accountSaid}`}
      title={accountSaid}
      aria-haspopup="dialog"
      aria-expanded={tray?.which === 'account' || undefined}
      onClick={openTray('account')}
    >
      {/* Not the agent's logo: that stands before its model, and twice it said two things. */}
      <span className="yl-chat__chip-icon">
        <ProfileIcon />
      </span>
      <SwapText text={accountSaid} />
    </button>
  )
  const workspaceButton = (
    <button
      ref={workspaceChip}
      type="button"
      className="yl-chat__chip"
      aria-label={`Runs: ${space.label}`}
      title={space.label}
      aria-haspopup="dialog"
      aria-expanded={tray?.which === 'workspace' || undefined}
      disabled={!!chat}
      onClick={openTray('workspace')}
    >
      <span key={space.id} className="yl-chat__chip-icon" data-fresh={workspaceMoved || undefined}>
        <space.icon />
      </span>
      <SwapText text={space.label} />
    </button>
  )

  const openAgents = (
    <button
      type="button"
      className="yl-set__btn"
      onClick={() => askSettings(signInPage(roster.agents))}
    >
      {signInPage(roster.agents) === 'accounts' ? 'Sign in' : 'Set up an agent'}
    </button>
  )
  // Why Worktree is not on offer, where it isn't: said on the one choice there is.
  const noWorktree =
    isolates || repo?.failed || (here.opened && !repo)
      ? null
      : here.opened
        ? 'A worktree needs Git in this folder'
        : 'A worktree needs a project with Git'

  // Checks on your other devices (features/fleet): nothing until one is paired.
  const checks = (
    <WorkflowButton
      chat={chat?.id}
      folder={folder}
      {...(chat?.checkout ? { checkout: chat.checkout } : {})}
    />
  )

  return (
    <form
      ref={form}
      className="yl-chat"
      data-drop={dropping ? '' : undefined}
      data-docked={chat ? '' : undefined}
      data-status={statusOpen || undefined}
      onSubmit={send}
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
        attach(e.dataTransfer.files, document.caretRangeFromPoint(e.clientX, e.clientY), e.clientX)
      }}
    >
      {/* On New chat the background is faintly seen through the box. */}
      {statusOpen && (
        <StatusBand
          agent={chat && info ? info.setup.agent : (runner?.id ?? '')}
          account={info?.account ?? ''}
          info={info ?? null}
          onClose={() => setStatusOpen(false)}
        />
      )}
      {/* Why this can't be sent as it is, when it can't. */}
      {unsent ? (
        <p className="yl-chat__note" role="alert">
          {serverFailed
            ? `This message wasn’t sent: ${PRODUCT_NAME}’s server isn’t running.`
            : `This message wasn’t sent: ${PRODUCT_NAME} isn’t connected to its server.`}
        </p>
      ) : waits ? (
        <p className="yl-chat__note" role="status">
          {WAITS_FOR_LINE}
        </p>
      ) : worktreeBlocked ? (
        <p className="yl-chat__note" role="alert">
          {repo?.failed
            ? 'Git couldn’t be checked for this folder, so a new worktree can’t be created. Try again, or switch to Local to run in this folder.'
            : 'This folder isn’t a Git repository, so a new worktree can’t be created. Switch to Local to run in this folder.'}
          {repo?.failed && (
            <button type="button" className="yl-set__btn" onClick={() => setReadAt((at) => at + 1)}>
              Try again
            </button>
          )}
        </p>
      ) : readUnsent ? (
        <p className="yl-chat__note" role="alert">
          This message wasn’t sent: this chat couldn’t be loaded.
        </p>
      ) : unread.length ? (
        <p className="yl-chat__note" role="alert">
          {unreadNote(unread)}
        </p>
      ) : commandNote ? (
        <p className="yl-chat__note" role="status">
          {commandNote}
        </p>
      ) : note === 'folder-gone' ? (
        <p className="yl-chat__note" role="alert">
          {chat ? goneFolderNote(goneFolder) : goneProjectNote(goneFolder)}
          {!chat && (
            <button type="button" className="yl-set__btn" onClick={() => void openFolder()}>
              Open folder…
            </button>
          )}
        </p>
      ) : note === 'cant-run' && runner ? (
        <p className="yl-chat__note">
          {cantRun(inUse.name, runner.name, canRun(runner) ? 'model' : runner, noAgent)}
          {noAgent && openAgents}
        </p>
      ) : note === 'example' ? (
        <p className="yl-chat__note">
          {here.name} is an example project, with nothing on disk.
          <button type="button" className="yl-set__btn" onClick={() => void openFolder()}>
            Open folder…
          </button>
        </p>
      ) : note === 'not-in-build' && withheld ? (
        <p className="yl-chat__note">{notInBuildNote(withheld)}</p>
      ) : note === 'no-agent' ? (
        <p className="yl-chat__note">
          {NO_AGENT}
          {openAgents}
        </p>
      ) : note === 'no-pictures' && runner ? (
        <p className="yl-chat__note" role="status">
          {noPictures(runner.name)}
        </p>
      ) : note === 'no-voice' ? (
        <p className="yl-chat__note" role="status">
          {noVoice(inUse.name)}
        </p>
      ) : note === 'cant-ask' && runner ? (
        <p className="yl-chat__note">{cantAsk(runner.name)}</p>
      ) : note === 'switch-failed' && switchError ? (
        <p className="yl-chat__note f-git-error" role="alert">
          {switchError.text}
        </p>
      ) : (
        extras.carry
      )}
      {parallel && parallelNote ? (
        <p className="yl-chat__note" role="status" style={{ whiteSpace: 'pre-line' }}>
          {parallelNote}
        </p>
      ) : null}
      {extras.voiceNote}
      <DraftBack chat={chat?.id ?? null} field={field} attach={attach} />
      <div className="yl-chat__card" data-aside={(stops && written) || undefined}>
        <span className="yl-chat__paper" aria-hidden />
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
                : none
                  ? 'What’s next?'
                  : `What’s next for ${here.name}?`
            }
            spellCheck
            onInput={(e) => {
              if (isInserting(e.currentTarget)) return
              // Typed in: from here on the words are your own, not one put back.
              recalled.current = null
              // Not for a draft that only came back with its chat: nobody may send that.
              if (chat && !working) prepareChat(chat.id)
              const typed = e.nativeEvent as InputEvent
              if (
                bullets &&
                typed.inputType === 'insertText' &&
                typed.data === ' ' &&
                lineBefore(e.currentTarget) === '- '
              )
                replaceBefore(2, '• ')
              // What Undo took back to words stays words until something is typed.
              if (!typed.isComposing && !typed.inputType?.startsWith('history'))
                drawPicks(e.currentTarget, putInWhole(typed), whose)
              sync()
            }}
            onFocus={() => {
              if (cwd !== null) askCommands(cwd, commandAgent, commandAccount, commandChat)
            }}
            onBlur={() => {
              setSlash(null)
              setMention(null)
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              for (const out of chipsLeaving.current) out()
              // Before the menus: a message put back that starts with a command, or ends in a file's
              // name, opens one, and the keys then went through that instead of on through what was said.
              const steps = e.key === 'ArrowUp' ? 1 : e.key === 'ArrowDown' ? -1 : 0
              if (steps && !e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
                const box = e.currentTarget
                // A picked skill or server is its words (features/composer/pick-chip.tsx).
                const chips = box.querySelector('.yl-inline:not([data-kind="pick"])') !== null
                const held = (box.textContent ?? '').trimEnd()
                const was = recalled.current
                const at = selectionIn(box)
                const above = at?.cloneRange()
                above?.setStart(box, 0)
                // Put back and not touched since, the caret still behind it. In a message of
                // several lines the arrow walks up its lines first, as in any text.
                const same =
                  was !== null &&
                  !chips &&
                  held === was.text?.trimEnd() &&
                  (!at ||
                    (steps > 0 && was.text.includes('\n')
                      ? !above!.toString().includes('\n')
                      : textAround(at).after === ''))
                const back = same ? was.back + steps : 0
                const words =
                  back < 0
                    ? ''
                    : back === 0
                      ? lastSaid(chat?.id ?? null)
                      : allSaid(chat?.id ?? null)[back]
                if (same && back < 0) {
                  e.preventDefault()
                  recalled.current = null
                  box.replaceChildren()
                  sync()
                  return
                }
                if (words && (same || (steps > 0 && !box.textContent && !chips))) {
                  e.preventDefault()
                  insertInField(box, words, 'replace')
                  recalled.current = { text: box.textContent, back }
                  return
                }
              }
              if (mentionOpen && mention) {
                if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && found.length > 0) {
                  e.preventDefault()
                  const by = e.key === 'ArrowDown' ? 1 : -1
                  setMention({ ...mention, active: (mentionAt + by + found.length) % found.length })
                  return
                }
                const picked = found[mentionAt]
                if (((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') && picked) {
                  e.preventDefault()
                  putMention(picked.path)
                  return
                }
                if (e.key === 'Escape') {
                  e.preventDefault()
                  e.stopPropagation()
                  setMentionShut(mention.typed)
                  return
                }
              }
              if (slashOpen && slash) {
                const count = commands.length
                const move = (by: number) =>
                  setSlash({
                    ...slash,
                    active: (slash.active + by + count) % Math.max(1, count),
                    moved: true,
                  })
                const picked = commands[slash.active]
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault()
                  if (count) move(e.key === 'ArrowDown' ? 1 : -1)
                  return
                }
                const enterPicks = slash.typed !== '' || slash.moved === true
                if ((e.key === 'Enter' && !e.shiftKey && enterPicks) || e.key === 'Tab') {
                  if (picked) {
                    e.preventDefault()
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
              const onBullet =
                bullets &&
                ((e.key === 'Enter' && e.shiftKey) ||
                  (e.key === 'Backspace' && !e.metaKey && !e.altKey && !e.ctrlKey)) &&
                lineBefore(e.currentTarget)
              if (onBullet && onBullet.startsWith('• ')) {
                if (onBullet === '• ') {
                  e.preventDefault()
                  replaceBefore(2, '')
                  return
                }
                if (e.key === 'Enter') {
                  e.preventDefault()
                  document.execCommand('insertText', false, '\n• ')
                  return
                }
              }
              if (e.key === 'Escape' && recalled.current !== null) {
                const box = e.currentTarget
                const same =
                  (box.textContent ?? '').trimEnd() === recalled.current.text?.trimEnd() &&
                  !box.querySelector('.yl-inline:not([data-kind="pick"])')
                recalled.current = null
                if (same) {
                  // Taken out again: the Escape is spent here, so it stops no turn.
                  e.preventDefault()
                  box.replaceChildren()
                  sync()
                  return
                }
              }
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                steering.current = /Mac/.test(navigator.userAgent) ? e.metaKey : e.ctrlKey
                const before = lineBefore(e.currentTarget) ?? ''
                const inline = /(?:^|\s)(\/(model|effort|rename)\s+(\S[^/]*?))\s*$/.exec(before)
                const whole = (e.currentTarget.textContent ?? '').trim()
                // Said once that it can't: Enter again sends the words as they are.
                if (
                  inline &&
                  inline[2] === put.current &&
                  whole !== inline[1]!.trim() &&
                  !commandNote
                ) {
                  if (runOwn(inline[1]!.trim()) === 'done') {
                    put.current = null
                    replaceBefore(before.length - before.lastIndexOf(inline[1]!), '')
                  }
                  return
                }
                e.currentTarget.closest('form')?.requestSubmit()
                return
              }
              const plain = !e.metaKey && !e.altKey && !e.ctrlKey && !e.shiftKey
              if (plain && (e.key === 'Backspace' || e.key === 'Delete')) {
                const chip = chipBeside(e.currentTarget, e.key === 'Backspace' ? 'before' : 'after')
                if (!chip) return
                e.preventDefault()
                void takeOut(chip)
              }
            }}
            onPaste={(e) => {
              const { files } = e.clipboardData
              if (files.length === 0) return
              // Excel and the like put a picture of the cells beside their words: the words
              // are what was copied, and the browser puts them in.
              if (e.clipboardData.getData('text/plain').trim() && [...files].every(drawnOnly))
                return
              e.preventDefault()
              attach(files, selectionIn(e.currentTarget))
            }}
            onClick={(e) => {
              const cross = (e.target as Element).closest('.yl-inline__remove')
              const chip = cross?.closest<HTMLElement>('.yl-inline')
              if (chip) void takeOut(chip)
            }}
          />
          <div className="yl-chat__placeholder" data-typed={!empty || undefined} aria-hidden>
            <span className="yl-chat__ask">
              {chat
                ? working
                  ? whileBusy.ask
                  : 'Reply, or ask for more'
                : none
                  ? 'What’s next?'
                  : `What’s next for ${here.name}?`}
            </span>
          </div>
        </div>
        <div className="yl-chat__row" ref={row}>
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
            <button
              ref={permissionButton}
              type="button"
              className="yl-chat__btn yl-chat__btn--mode"
              data-mode={mode.id}
              aria-label={`Permissions: ${mode.label}`}
              title={mode.label}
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
            {docked && checks}
          </div>
          {docked && (accountButton || runsIn === 'worktree') && (
            <div className="yl-chat__group">
              {accountButton}
              {runsIn === 'worktree' && workspaceButton}
            </div>
          )}
          {extras.voice}
          {/* The model, a hairline, then its effort (.nd-model: the slider fades all three
              in step as it grows over them). */}
          <div className="nd-model yl-chat__model">
            <button
              ref={modelButton}
              type="button"
              className="yl-chat__part yl-chat__part--model"
              aria-label={`Model: ${inUse.name || 'none chosen'}`}
              title={inUse.name || undefined}
              aria-haspopup="dialog"
              aria-expanded={picker ? true : undefined}
              onClick={(e) => {
                const fromKeys = e.detail === 0
                setPicker((open) => (open ? null : { fromKeys }))
              }}
            >
              {/* Whose model it is, at a glance. */}
              {inUse.name && runner && <ProviderLogo src={logoFor(runner)} />}
              {/* A chat brought in may not say which model it had. A new one has none until the
                  agents are known: nothing to choose yet. */}
              <SwapText text={inUse.name || (chatRead && roster.complete ? 'Choose model' : '')} />
              <ChevronIcon size={14} />
            </button>
            {/* Only for a model with levels to choose between (its own, keyed so another
                model's scale starts afresh). */}
            {inUse.efforts.length > 1 && (
              <>
                <span className="yl-chat__sep" aria-hidden />
                <EffortPicker
                  key={inUse.efforts.join()}
                  levels={scale.levels.map(effortName)}
                  value={scale.at}
                  onChange={scale.choose}
                  version={versionOf(inUse.name)}
                  mode={inUse.id}
                  effortMode={scale.mode}
                />
              </>
            )}
          </div>
        </div>
        {/* Stop stands in Send's place. Something written brings Send back there, and Stop steps
            aside instead of going: it's in reach as long as the agent works, or helpers of it
            that go on after its turn. While you record, only Send is there. */}
        {chat && stops && !(extras.recording && !written) && (
          <button
            key="stop"
            type="button"
            className="yl-chat__send"
            data-stop=""
            aria-label="Stop"
            onClick={(e) => {
              stopChat(chat.id)
              backToBox(e.currentTarget)
            }}
          >
            <StopIcon />
          </button>
        )}
        {(!stops || written || extras.recording) && (
          <button
            key="send"
            type="submit"
            className="yl-chat__send"
            data-tint={wornBy(inUse.id, tint)}
            data-ink={tint === 'ink' || undefined}
            aria-label="Send"
            title={working ? whileBusy.send : undefined}
            disabled={!ready && !(extras.recording && canSend)}
          >
            <SendIcon />
          </button>
        )}
      </div>
      {!docked && (
        <div className="yl-chat__tray">
          <div className="yl-chat__group">
            <button
              ref={projectChip}
              type="button"
              className="yl-chat__chip"
              aria-label={`Project: ${place}`}
              aria-haspopup="dialog"
              aria-expanded={tray?.which === 'project' || undefined}
              disabled={!!chat}
              title={chat?.checkout || chat?.cwd || place}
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
            <span className="yl-chat__fold" data-shown={branched || undefined} inert={!branched}>
              <button
                ref={branchChip}
                type="button"
                className="yl-chat__chip"
                aria-label={`Branch: ${chat?.branch ?? onBranch}`}
                title={chat?.branch ?? held?.branch ?? onBranch}
                aria-haspopup="dialog"
                aria-expanded={tray?.which === 'branch' || undefined}
                disabled={!!chat}
                onClick={(e) => {
                  if (tray?.which !== 'branch') void refreshProject(here.id, false)
                  if (tray?.which !== 'branch') setReadAt((at) => at + 1)
                  openTray('branch')(e)
                }}
              >
                <BranchIcon />
                <SwapText key={opened} text={chat?.branch ?? held?.branch ?? onBranch} />
              </button>
            </span>
          </div>
          <div className="yl-chat__group">
            {accountButton}
            {checks}
            {workspaceButton}
          </div>
        </div>
      )}
      <ChoiceMenu
        open={tray?.which === 'project'}
        fromKeys={tray?.fromKeys ?? false}
        anchor={projectChip}
        // Down from its button, so what is typed stays in sight: two folders and a bit of the
        // next are enough for that.
        listMin={110}
        label="Project"
        width={340}
        search="Search projects"
        twoLine
        choices={[
          {
            id: NO_FOLDER.id,
            label: NO_FOLDER.name,
            detail: NO_FOLDER.path,
            path: true,
            icon: <NoFolderIcon />,
          },
          ...projects.map((one) => ({
            id: one.id,
            label: one.name,
            detail: one.path,
            path: true,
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
          const next = projects.find((one) => one.id === id) ?? NO_FOLDER
          switchProject(next.id, next === NO_FOLDER ? branch : next.main)
          if (next.opened) void refreshProject(id, true)
        }}
        onClose={(returnFocus, picked) => closeTray(projectChip, returnFocus, picked)}
      />
      <ChoiceMenu
        open={tray?.which === 'branch'}
        fromKeys={tray?.fromKeys ?? false}
        anchor={branchChip}
        label="Branch"
        width={256}
        // For a private checkout a branch is only where it starts, so none is made there.
        search={makesBranch ? 'Find or create a branch' : 'Find a branch'}
        {...(makesBranch ? { create: { verb: 'Create branch', name: branchName } } : {})}
        choices={branches.map((name) => ({
          id: name,
          label: name,
          icon: <BranchIcon />,
          ...(changed && name === repo?.branch ? { note: changed } : {}),
        }))}
        value={onBranch}
        onPick={(name) => pickBranch(name)}
        onCreate={(name) => {
          if (real()) return pickBranch(name, startBranch)
          setMade((all) => ({ ...all, [project]: [...(all[project] ?? []), name] }))
          setBranch(name)
        }}
        onClose={(returnFocus, picked) => closeTray(branchChip, returnFocus, picked)}
      />
      {runner && (
        <AccountMenu
          open={tray?.which === 'account'}
          fromKeys={tray?.fromKeys ?? false}
          anchor={accountChip}
          label={chat ? 'Account for this chat' : 'Account for the new chat'}
          agent={runner}
          accounts={accounts}
          others={elsewhere}
          value={onAccount?.id ?? ''}
          working={working}
          onNow={
            chat && switchesLater
              ? () => setChatSetup(chat.id, { account: nextAccount, accountWhen: 'now' })
              : undefined
          }
          onPick={(id) => {
            if (id === onAccount?.id) return
            // The one new chats use anyway is no choice of its own: it goes along when that changes.
            if (!chat)
              return setOwnAccount({ agent: runner.id, id: id === runner.active ? '' : id })
            setChatSetup(chat.id, { account: id })
          }}
          onElsewhere={(there, id) => {
            // Back to the agent it is on still, with the model it has there.
            if (chat && sameSource(there.id, chat.agent))
              return setChatSetup(chat.id, { agent: there.id, account: id })
            const next = modelThere(there)
            if (!next) return
            setModel(next.id)
            rememberChatModel(next.id)
            choose({ model: next.id, account: id })
            if (!chat) setOwnAccount({ agent: there.id, id: id === there.active ? '' : id })
          }}
          onClose={(returnFocus, picked) => closeTray(accountChip, returnFocus, picked)}
        />
      )}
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
          detail: noWorktree ?? one.detail,
          icon: <one.icon />,
        }))}
        value={runsIn}
        onPick={(id) => {
          if (id === runsIn) return
          setWorkspace(id as WorkspaceId)
          setWorkspaceMoved(true)
          // Back in the folder itself: the branch is the one it's on again.
          if (id === 'local') setBase(null)
          if (id === 'local' && real() && here.opened) void refreshProject(here.id, true)
        }}
        onClose={(returnFocus, picked) => closeTray(workspaceChip, returnFocus, picked)}
      />
      <ChoiceMenu
        open={tray?.which === 'permission'}
        fromKeys={tray?.fromKeys ?? false}
        anchor={permissionButton}
        label="Mode"
        numbered
        width={304}
        choices={modes.map((one) => ({
          id: one.id,
          label: one.label,
          icon: (
            <span className="yl-mode-icon" data-mode={one.id}>
              <one.icon />
            </span>
          ),
        }))}
        actions={
          // Not a mode: a setting on the tray under them, flipped with the menu left open.
          !asks
            ? []
            : [
                {
                  id: QUESTIONS,
                  label: 'Ask me questions',
                  icon: <QuestionIcon />,
                  on: questions,
                  onSelect: flipQuestions,
                  tune: {
                    label: 'A question waits for you',
                    value: waitName(wait),
                    mark: <WaitRing share={shareOf(wait)} />,
                    panel: (onLeave) => (
                      <WaitRuler
                        wait={wait}
                        onChange={setWait}
                        onSettle={settleWait}
                        onLeave={onLeave}
                      />
                    ),
                  },
                },
              ]
        }
        value={mode.id}
        onPick={pickMode}
        onClose={(returnFocus, picked) => closeTray(permissionButton, returnFocus, picked)}
      />
      <input ref={fileInput} type="file" multiple hidden onChange={(e) => picked(e.target)} />
      <AttachMenu
        open={menu !== null}
        fromKeys={menu?.fromKeys ?? false}
        anchor={plus}
        onFiles={() => fileInput.current?.click()}
        onSlash={startSlash}
        onPicks={extras.start}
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
        onActive={(at) => slash && setSlash({ ...slash, active: at, moved: true })}
        onPick={(command) => putCommand(command, !command.hint)}
        agent={runner?.name}
      />
      {extras.menu}
      <MentionMenu
        open={mentionOpen}
        anchor={form}
        found={found}
        reading={filesSlow}
        cut={filesCut}
        none={noFiles}
        active={mentionAt}
        onActive={(at) => mention && setMention({ ...mention, active: at })}
        onPick={putMention}
      />
      <ModelPicker
        open={picker !== null}
        fromKeys={picker?.fromKeys ?? false}
        anchor={modelButton}
        value={inUse.id}
        tiers
        onSelect={pickModel}
        onClose={(returnFocus, picked) => {
          setPicker(null)
          focusAfter(modelButton, returnFocus, picked)
        }}
      />
      {/* TasteCode's: the same choices in the Mac's menu bar (features/menubar). */}
      <BoxMenu
        on={visible}
        model={inUse}
        providers={usable(agents, roster.known, roster.complete)}
        scale={scale}
        modes={modes}
        mode={mode.id}
        questions={asks ? { on: questions, wait } : undefined}
        onModel={pickModel}
        onModels={() => setPicker({ fromKeys: true })}
        onMode={pickMode}
        onQuestions={flipQuestions}
        onWait={settleWait}
      />
    </form>
  )
}
