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
import { DraftBack } from './features/answers/DraftBack'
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

/** The tray's menus. */
type TrayMenu = 'project' | 'branch' | 'workspace' | 'permission'

const QUESTIONS = 'questions'

const carriesFiles = (types: readonly string[]) => types.includes('Files')

let sentFrom: { rect: DOMRect; at: number } | null = null

export function Composer({
  chat = null,
  info = null,
  onSent,
  onCommand,
}: {
  chat?: ChatSummary | null
  info?: ChatInfo | null
  onSent?: (id: string) => void
  onCommand?: (name: 'clear' | 'fork') => void
}) {
  const [parts, setParts] = useState<Part[]>([])
  // How hard the model thinks before it answers: one of the model's own levels.
  const [effort, setEffort] = useState(() => loadChoices().effort)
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
  const [workspace, setWorkspace] = useState<WorkspaceId>('local')
  const [workspaceMoved, setWorkspaceMoved] = useState(false)
  const [tray, setTray] = useState<{ which: TrayMenu; fromKeys: boolean } | null>(null)
  const projectChip = useRef<HTMLButtonElement>(null)
  const branchChip = useRef<HTMLButtonElement>(null)
  const workspaceChip = useRef<HTMLButtonElement>(null)
  const here = projectOf(where)
  const branches = [...here.branches, ...(made[project] ?? [])]
  const space = WORKSPACES.find((one) => one.id === workspace)!
  const [permission, setPermission] = useState<PermissionId>(() => loadChoices().mode)
  const [permissionMoved, setPermissionMoved] = useState(false)
  const permissionButton = useRef<HTMLButtonElement>(null)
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
  const inUse = modelById(model)
  const runner = agents.find((one) => one.id === inUse.provider.id)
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
      ? `${chat.id}:${setup.agent}:${theirs ?? setup.model}:${setup.effort}:${setup.mode}:${setup.questions !== false}`
      : ''
  const [taken, setTaken] = useState('')
  if (setup && stamp !== taken) {
    setTaken(stamp)
    if (theirs) setModel(theirs)
    setEffort(setup.effort)
    if (setup.mode !== permission) {
      setPermission(setup.mode)
      setPermissionMoved(true)
    }
    setQuestions(setup.questions !== false)
  }
  const none = chat ? chat.cwd === '' : here === NO_FOLDER
  const place = chat ? folderOf(chat.cwd) : here.name
  const glyph = chat ? projects.find((one) => one.id === chat.cwd)?.icon : here.icon
  const hue = chat ? projects.find((one) => one.id === chat.cwd)?.color : here.color
  const branched = chat ? !!chat.branch : !none
  const agent = runs(model)
  const folder = chat ? chat.cwd : here.opened || none || !host.available ? here.id : null
  const working = chat?.state === 'running' || chat?.state === 'waiting'
  const [dropping, setDropping] = useState(false)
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
  const field = useRef<HTMLDivElement>(null)
  const plus = useRef<HTMLButtonElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const attachments = useRef(new Map<number, Attachment>())
  const caret = useRef<Range | null>(null)
  const shown = useRef(new Set<number>())
  const empty = parts.length === 0
  const written = parts.some((part) => 'attachment' in part || part.text.trim() !== '')
  const ready = written && agent !== null && folder !== null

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

  useLayoutEffect(() => {
    const box = field.current
    const draft = chat && box ? takeDraft(chat.id) : undefined
    if (!draft || !box) return
    box.textContent = draft
    setParts(partsOf(box))
    box.focus({ preventScroll: true })
    caretAt(endOf(box))
  }, [])

  useEffect(() => {
    const track = () => {
      const at = field.current && selectionIn(field.current)
      if (at) caret.current = at.cloneRange()
    }
    document.addEventListener('selectionchange', track)
    return () => document.removeEventListener('selectionchange', track)
  }, [])

  useEffect(() => {
    const all = attachments.current
    return () => {
      for (const item of all.values()) if (item.preview) URL.revokeObjectURL(item.preview)
    }
  }, [])

  const sync = () => {
    const box = field.current
    if (!box) return
    if (box.textContent === '' && !box.querySelector('.yl-inline')) box.replaceChildren()
    const chips = [...box.querySelectorAll<HTMLElement>('.yl-inline')]
    for (const chip of chips) if (!shown.current.has(Number(chip.dataset['id']))) growIn(chip)
    shown.current = new Set(chips.map((chip) => Number(chip.dataset['id'])))
    setParts(partsOf(box))
    const typing = /^\/([\w:.-]*)$/.exec(box.textContent ?? '')
    if (!typing || chips.length) return setSlash(null)
    if (cwd !== null) askCommands(cwd)
    setSlash((was) => (was?.typed === typing[1] ? was : { typed: typing[1]!, active: 0 }))
  }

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

  const runOwn = (text: string) => {
    const own = ownCommand(text, !!chat, context)
    if (!own) return false
    const { name, rest } = own
    if (name === 'clear' || name === 'fork') onCommand?.(name)
    else if (name === 'rename' && chat && rest) renameChat(chat.id, rest.slice(0, 120))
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

  const placeFor = (at?: Range | null) => {
    const box = field.current!
    const inside = [at, caret.current].find(
      (range) => range && box.contains(range.commonAncestorContainer),
    )
    return inside ? inside.cloneRange() : endOf(box)
  }

  const attach = (files: Iterable<File>, at?: Range | null) => {
    const box = field.current
    if (!box) return
    const added = [...files].map(attachmentOf)
    if (added.length === 0) return
    const range = placeFor(at)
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
    motion?.cancel()
    delete chip.dataset['leaving']
    delete chip.dataset['moving']
  }

  const startSlash = () => {
    const box = field.current
    if (!box) return
    box.focus({ preventScroll: true })
    caretAt(placeFor())
    document.execCommand('insertText', false, '/')
  }

  const focusField = () => {
    const box = field.current
    if (!box) return
    box.focus({ preventScroll: true })
    caretAt(placeFor())
  }

  const send = (e: FormEvent) => {
    e.preventDefault()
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
        message,
        {
          ...agent,
          effort: level,
          mode: mode.id,
          ...(questions ? {} : { questions: false }),
        },
        chat ? undefined : folder,
      )
      if (chat) return
      if (from) sentFrom = { rect: from, at: performance.now() }
      onSent?.(id)
    })
  }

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

  const openTray = (which: TrayMenu) => (e: MouseEvent<HTMLButtonElement>) => {
    const fromKeys = e.detail === 0
    setTray((open) => (open?.which === which ? null : { which, fromKeys }))
  }

  /** A tray menu closing; from the keys, focus goes back to its chip. */
  const closeTray = (chip: RefObject<HTMLButtonElement | null>) => (returnFocus: boolean) => {
    setTray(null)
    if (returnFocus) chip.current?.focus({ preventScroll: true })
  }

  const picked = (input: HTMLInputElement) => {
    if (input.files) attach(input.files)
    input.value = ''
  }

  return (
    <form
      ref={form}
      className="yl-chat"
      data-drop={dropping ? '' : undefined}
      data-docked={chat ? '' : undefined}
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
        attach(e.dataTransfer.files, document.caretRangeFromPoint(e.clientX, e.clientY))
      }}
    >
      {/* Why this can't be sent as it is, when it can't. */}
      {!agent ? (
        // Nothing to say until the agents have named the model's agent.
        runner ? (
          <p className="yl-chat__note">
            {cantRun(inUse.name, runner.name, canRun(runner) ? 'model' : runner)}
          </p>
        ) : null
      ) : folder === null ? (
        <p className="yl-chat__note">
          {here.name} is an example project, with nothing on disk.
          <button type="button" className="yl-set__btn" onClick={() => void openFolder()}>
            Open folder…
          </button>
        </p>
      ) : null}
      <DraftBack chat={chat?.id ?? null} field={field} attach={attach} />
      <div className="yl-chat__card">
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
                : `${none ? 'What’s next?' : `What’s next for ${here.name}?`} Type / for commands`
            }
            spellCheck
            onInput={sync}
            onFocus={() => {
              if (cwd !== null) askCommands(cwd)
            }}
            onBlur={() => setSlash(null)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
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
                e.currentTarget.closest('form')?.requestSubmit()
                return
              }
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
              const plain = !e.metaKey && !e.altKey && !e.ctrlKey && !e.shiftKey
              if (plain && (e.key === 'Backspace' || e.key === 'Delete')) {
                const chip = chipBeside(e.currentTarget, e.key === 'Backspace' ? 'before' : 'after')
                if (!chip) return
                e.preventDefault()
                void takeOut(chip)
              }
            }}
            onPaste={(e) => {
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
          </div>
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
                if (tray?.which !== 'branch') void refreshProject(here.id, false)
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
        search="Find or create a branch"
        create={{ verb: 'Create branch', name: branchName }}
        choices={branches.map((name) => ({ id: name, label: name, icon: <BranchIcon /> }))}
        value={branch}
        onPick={setBranch}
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
        choices={WORKSPACES.map((one) => ({
          id: one.id,
          label: one.label,
          detail: one.detail,
          icon: <one.icon />,
        }))}
        value={workspace}
        onPick={(id) => {
          if (id === workspace) return
          setWorkspace(id as WorkspaceId)
          setWorkspaceMoved(true)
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
      <input ref={fileInput} type="file" multiple hidden onChange={(e) => picked(e.target)} />
      <AttachMenu
        open={menu !== null}
        fromKeys={menu?.fromKeys ?? false}
        anchor={plus}
        onFiles={() => fileInput.current?.click()}
        onSlash={startSlash}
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
