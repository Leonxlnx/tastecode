import {
  createContext,
  memo,
  useContext,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type CSSProperties,
  type FocusEvent,
  type ReactNode,
  type Ref,
  type RefObject,
} from 'react'
import { isVoiceMessage } from '@harness/contracts/voice-message'
import type { ChatFile, ChatHunk, ChatItem, ChatSetup, ChatToolKind } from '@yolren/contracts'
import { FilesRoot } from '../features/links/ChatLinks'
import { useFileMenu } from '../features/links/FileMenu'
import { inFolder } from '../features/links/open'
import {
  ChangesIcon,
  DuplicateIcon,
  ExternalIcon,
  FailedIcon,
  FileIcon,
  ForkIcon,
  GlobeIcon,
  PencilIcon,
  RunningIcon,
  SearchIcon,
  SideChatIcon,
  TerminalIcon,
  ThoughtIcon,
  ToolIcon,
  WarningIcon,
} from '../icons'
import { CheckIcon, ChevronIcon, CloseIcon } from '../pages/NavIcons'
import { reachable, shownChatBox } from '../pages/focusReturn'
import { reducedMotion } from '../pages/motion'
import { baseName, dirName } from '../paths'
import { Tip } from '../Tip'
import { scriptOf } from './command-words'
import { CommandText } from './CommandText'
import { DiffLine, useDiffInk } from './DiffLine'
import { Folds } from './folds'
import { PictureChip } from './Lightbox'
import { FEW, LongRows } from './LongRows'
import { Markdown } from './Markdown'
import { useThoughtsShown } from './thoughts'
import { partsBefore } from './one-turn'
import { refill } from './refill'
import { isUntimed } from './rows'
import { RunOut } from './RunOut'
import { ServedPage } from './ServedPage'
import { StepSays, StepTime, useRunsLong } from './StepSays'
import { gistOf } from './step-gist'
import { commandLine } from './step-words'
import { Counts } from './Counts'
import {
  isCheck,
  readLines,
  rowDetail,
  shortDetail,
  verbAndObject,
  type ReadLine,
} from './step-text'
import '../styles/features/turn-story.css'
import { COMMIT_HINT, PULL_REQUEST_HINT } from '../features/commit/hints'
import { HelperMeta, HelperRowMark } from '../features/work/parts'
import { undoAppSetting } from '../features/appctl/answer'
import { CutCard, LimitCard, type Say } from './Cards'
import { Compacting } from './Compacting'
import { compactionOf } from './compaction'
import { directionOf } from './direction'
import { accountOf, shortNameOf, useAccountOut, useAccountSignedOut, useAgents } from '../agents'
import { askSettings } from '../settingsAsk'
import { useArmedTurn } from './resume'
import { rowsAfter } from './window'
import { whyFailed } from './whyFailed'
import { grouped } from './words'
import { gliding, MEASURED, readFrom } from './follow'
import {
  answerAsk,
  arrivesQuietly,
  COMMIT,
  count,
  dismissWrap,
  openLink,
  PULL_REQUEST,
  took,
  useBullets,
  wholeStep,
  wordsOf,
} from './store'
import {
  afterPick,
  answeredAll,
  answersOf,
  ownChosen,
  trayWords,
  withOwn,
  type Own,
} from '../features/answers/answers'
import { letGoWords } from '../features/questions/wait'
import { useQuestionWait, WaitLeft } from '../features/questions/WaitLeft'
import { WaitRing } from '../features/questions/WaitRing'
import { OwnAnswer } from '../features/answers/OwnAnswer'
import { isPoll } from '../engine/chat/known-tools'
import { ALLOW_TURN, rowTitle, TOOL, turnScoped } from '../engine/chat/words'
import { copyText } from '../clipboard'
import { withPicks } from '../features/composer/pick-chip'
import { usePicks } from '../features/composer/picks'
import { SaidAt } from './SaidAt'
import { VoiceMessage } from '../features/voice/VoiceMessage'
import { FilesRoot as ChatFolder } from '../features/links/ChatLinks'
import { useCommits, useRepo } from '../features/git/where'

type Of<K extends ChatItem['kind']> = Extract<ChatItem, { kind: K }>
export type Tool = Of<'tool'>

export const imageNumber = (parts: readonly unknown[], at: number) =>
  parts.slice(0, at + 1).filter((part) => part && typeof part === 'object' && 'image' in part)
    .length

const BULLET = /(^|\n)- /g

type Line = { kind: 'add' | 'del' | 'same' | 'hunk'; n?: number; text: string }

function linesOf(hunks: ChatHunk[]): Line[] {
  const lines: Line[] = []
  hunks.forEach((hunk, at) => {
    const known = hunk.newStart > 0
    let from = hunk.oldStart
    let to = hunk.newStart
    if (at > 0) lines.push({ kind: 'hunk', text: known ? `Line ${hunk.newStart}` : 'And' })
    for (const line of hunk.lines) {
      const text = line.slice(1)
      if (line.startsWith('+')) lines.push({ kind: 'add', text, ...(known ? { n: to++ } : {}) })
      else if (line.startsWith('-'))
        lines.push({ kind: 'del', text, ...(known && from > 0 ? { n: from++ } : {}) })
      else {
        lines.push({ kind: 'same', text, ...(known ? { n: to } : {}) })
        from++
        to++
      }
    }
  })
  return lines
}

/** A card that asks takes its buttons along once it is answered, and the focus with them if one
    was pressed: the box of the chat it asked in gets it then, where typing is heard (and, in the
    main chat, Escape stops the agent). A helper's view has no box: nothing takes the focus there,
    least of all another chat's box. */
function useFocusOnward(asking: boolean) {
  /** The chat around the card while the card has the focus: the thread, or the side chat. */
  const held = useRef<Element | null>(null)
  useLayoutEffect(() => {
    if (!asking) return
    return () => {
      const chat = held.current
      held.current = null
      if (!chat) return
      requestAnimationFrame(() => {
        if (reachable(document.activeElement)) return
        const box = chat.querySelector('.yl-side__field') ?? shownChatBox(document)
        if (chat.contains(box) && reachable(box)) box.focus({ preventScroll: true })
      })
    }
  }, [asking])
  return {
    onFocus: (e: FocusEvent) => {
      held.current = e.currentTarget.closest('.yl-thread, .yl-side')
    },
    onBlur: () => {
      held.current = null
    },
  }
}

const FIRST_LINES = 60

/** A file's changes, as the agent's step made them. `file`: its name, for its colours. Drawn
    again only when they change: a chat at work draws the steps around it many times a second. */
export const Patch = memo(function Patch({ hunks, file }: { hunks: ChatHunk[]; file: string }) {
  const [all, setAll] = useState(false)
  const lines = useMemo(() => linesOf(hunks), [hunks])
  const shown = useMemo(() => (all ? lines : lines.slice(0, FIRST_LINES)), [lines, all])
  const { box, at } = useDiffInk(file, shown)
  return (
    <div className="yl-diff yl-th__diff" ref={box}>
      {shown.map((line, i) => (
        <DiffLine
          key={i}
          kind={line.kind === 'same' ? undefined : line.kind}
          number={<span className="yl-diff__n">{line.n ?? ''}</span>}
          text={line.text}
          {...at(i)}
        />
      ))}
      {lines.length > shown.length && (
        <button className="yl-more yl-hov" onClick={() => setAll(true)}>
          Show all {lines.length} lines
        </button>
      )}
    </div>
  )
})

export { Folds }

/** Whether the fold around has been opened once: until then only what Find reads is in it. */
const FoldSeen = createContext(true)

/** The long part of a fold that Find doesn't look through (a step's output, a file's changes,
    what the agent thought). `found`: it does, as what a failed step said is looked for. */
function OnceOpened({ children, found }: { children: ReactNode; found?: boolean }) {
  return useContext(FoldSeen) || found ? children : null
}

/** A closed fold has a command only for Find: how its lines end matters once it is seen. */
function OpenedCommand({ text }: { text: string }) {
  return useContext(FoldSeen) ? <CommandText text={text} /> : text
}

export function useOpen(id: string): [boolean, (open: boolean) => void] {
  const shared = useContext(Folds)
  const [own, setOwn] = useState(false)
  return shared ? [shared.opened.has(id), (open) => shared.set(id, open)] : [own, setOwn]
}

/** The fold of a long message of yours (Show more): not one that Collapse all counts. */
const promptFold = (item: string) => `prompt:${item}`
export const isPromptFold = (fold: string) => fold.startsWith('prompt:')
/** Whether a fold is one of the item's: its own, a run's that starts with it, a turn's work, a
    long message's, the list of the files a turn changed, all of them, one of them. */
export const isFoldOf = (fold: string, item: string) =>
  fold === item ||
  ['steps', 'work', 'prompt', 'list', 'files'].some((kind) => fold === `${kind}:${item}`) ||
  fold.startsWith(`file:${item}:`)

const GLIDE = 'cubic-bezier(0.22, 1, 0.36, 1)'

export function Fold({ id, open, children }: { id: string; open: boolean; children: ReactNode }) {
  const searching = useContext(Folds)?.searching
  const [seen, setSeen] = useState(open)
  if (open && !seen) setSeen(true)
  return (
    <div className="yl-acc" data-fold={id} data-open={open || undefined} inert={!open}>
      <div className="yl-acc__inner">
        <FoldSeen value={seen}>{(seen || searching) && children}</FoldSeen>
      </div>
    </div>
  )
}

const ICONS: Record<ChatToolKind, ComponentType<{ size?: number }>> = {
  read: FileIcon,
  edit: PencilIcon,
  run: TerminalIcon,
  search: SearchIcon,
  web: GlobeIcon,
  agent: SideChatIcon,
  other: ToolIcon,
}

/** Where the steps stand in the panel, beside the chat, each line has the sign of what it did, and its
    words a column of their own: with the texts in one narrow column, nothing else tells them apart. */
export const StepMarks = createContext(false)

/** What a step did, by its sign: a command that only reads or searches has that one's. */
const iconOf = (tool: Tool) => {
  const does = tool.tool === 'run' && tool.detail ? gistOf(tool.detail).does : undefined
  return ICONS[does === 'read' || does === 'search' ? does : tool.tool]
}

/** The sign of a stretch of steps: what most of them did, the first of those that are as many. */
function iconOfAll(tools: readonly Tool[]) {
  const counts = new Map<(typeof ICONS)[ChatToolKind], number>()
  for (const tool of tools) counts.set(iconOf(tool), (counts.get(iconOf(tool)) ?? 0) + 1)
  return [...counts].reduce((most, one) => (one[1] > most[1] ? one : most))[0]
}

const ASKS: Record<ChatToolKind, string> = {
  read: 'Allow it to read this?',
  edit: 'Allow this change?',
  run: 'Allow it to run this?',
  search: 'Allow this search?',
  web: 'Allow it to go online for this?',
  agent: 'Allow it to start a subagent?',
  other: 'Allow it to use this tool?',
}

const ASK_MS = 220
const FOLD_EASE = 'cubic-bezier(0.25, 1, 0.5, 1)'

function morphAsk(el: HTMLElement, back: boolean): Animation[] {
  const paper = el.querySelector<HTMLElement>(':scope > .yl-tl__paper')
  const row = paper?.querySelector<HTMLElement>(':scope > .yl-tl__row')
  const tray = el.querySelector<HTMLElement>(':scope > .yl-tl__ask')
  if (!paper || !row || !tray || reducedMotion()) return []
  const ends = (a: Keyframe, b: Keyframe) => (back ? [b, a] : [a, b])
  const timing: KeyframeAnimationOptions = {
    duration: ASK_MS,
    easing: FOLD_EASE,
    fill: back ? 'forwards' : 'none',
  }
  const height = tray.getBoundingClientRect().height
  const gap = el.matches('.yl-steps > .yl-acc > .yl-acc__inner > .yl-tl') ? 1 : 0
  return [
    el.animate(
      ends(
        {
          margin: `-1px -1px ${gap - 1}px`,
          borderColor: 'transparent',
          backgroundColor: 'transparent',
        },
        {},
      ),
      timing,
    ),
    paper.animate(
      ends({ padding: '0px', backgroundColor: 'transparent', boxShadow: 'none' }, {}),
      timing,
    ),
    row.animate(ends({ padding: '5px 8px' }, {}), timing),
    tray.animate(
      ends(
        { height: '0px', minHeight: '0px', paddingTop: '0px', paddingBottom: '0px', opacity: 0 },
        { height: `${height}px`, minHeight: '0px', opacity: 1 },
      ),
      timing,
    ),
  ]
}

/** Undo under a setting or theme the agent changed (`app_change`, `theme_use`): puts it back, once. */
function UndoSetting({ undo }: { undo: { key: string; value: string | boolean } }) {
  const [done, setDone] = useState(false)
  return (
    <div className="yl-tl__ask">
      <span className="yl-tl__q">
        {done
          ? 'Put back as it was'
          : undo.key === 'themes'
            ? 'The agent changed the theme'
            : 'The agent changed this setting'}
      </span>
      <button
        className="yl-set__btn"
        disabled={done}
        onClick={() => setDone(undoAppSetting(undo.key, undo.value))}
      >
        Undo
      </button>
    </div>
  )
}

/** A file an agent read, calm: its line numbers in their own quiet column, a long line
    wrapping under its own text, tabs as two spaces' width; as high as the output box. */
function ReadOut({ lines, cut }: { lines: ReadLine[]; cut: boolean }) {
  const digits = lines.reduce((most, line) => Math.max(most, line.n.length), 1)
  return (
    <div className="yl-tl__out yl-tl__lines" style={{ '--yl-n': `${digits}ch` } as CSSProperties}>
      {lines.map((line, i) => (
        <div key={i} className="yl-tl__line">
          <span className="yl-tl__n" aria-hidden>
            {line.n}
          </span>
          <span className="yl-tl__t">{line.text || '​'}</span>
        </div>
      ))}
      {cut && <div className="yl-tl__cut">… and more</div>}
    </div>
  )
}

const NO_TOOLS: Tool[] = []
/** An absolute path still outside the chat's folder (engine/chat/items.ts, `shown`). */
const OUTSIDE_PATH = /^(?:[a-zA-Z]:[\\/]|[\\/])/

function ToolRow({ chat, item, kids }: { chat: string; item: Tool; kids: Tool[] }) {
  const [opened, setOpened] = useOpen(item.id)
  const asking = item.state === 'asking'
  const [card, setCard] = useState(asking)
  if (asking && !card) setCard(true)
  const root = useRef<HTMLDivElement>(null)
  const wasAsking = useRef(asking)
  const morphs = useRef<Animation[]>([])
  useLayoutEffect(() => {
    const el = root.current
    const was = wasAsking.current
    wasAsking.current = asking
    if (!el || was === asking) return
    morphs.current.forEach((animation) => animation.cancel())
    morphs.current = morphAsk(el, !asking)
    if (asking) return
    const last = morphs.current[0]
    if (!last) return setCard(false)
    last.onfinish = () => setCard(false)
  }, [asking])
  useLayoutEffect(() => {
    if (card) return
    morphs.current.forEach((animation) => animation.cancel())
    morphs.current = []
  }, [card])
  // One column of words: a step has no sign of its own. A subagent keeps its mark, and a step that
  // asks for a yes is a card, with the sign of what it wants.
  // In the panel each has the sign of what it did (StepMarks).
  const marked = useContext(StepMarks)
  const Icon =
    card || item.helper || item.tool === 'agent'
      ? ICONS[item.tool]
      : marked
        ? iconOf(item)
        : undefined
  // A step waiting for your answer is not done: its row says so, its counts wait for the answer.
  const note = asking
    ? 'Needs you'
    : item.state === 'failed'
      ? 'Failed'
      : item.state === 'denied'
        ? 'Not allowed'
        : item.helper?.state === 'stopped'
          ? 'Stopped'
          : item.state === 'done' &&
              item.tool === 'run' &&
              isCheck(scriptOf(item.full ?? item.detail ?? ''))
            ? 'Passed'
            : null
  const ended = note && (
    <span
      className="yl-tl__note"
      title={item.state === 'failed' && item.exit ? `Exit code ${item.exit}` : undefined}
    >
      {note}
    </span>
  )
  // The file a read or an edit names, in the chat's folder: Ctrl, Shift and the right button
  // open it (features/links); a plain click still folds the row.
  const named = inFolder(
    useContext(FilesRoot),
    item.file?.path ?? (item.tool === 'read' ? item.detail : undefined),
  )
  // A file of the chat's folder by its place in it, never its long full path; on the row only
  // the verb and its object (a file's name, a command's first words), the whole of it inside.
  // A title that carries its object ("Web search: tide tables") is split; one with nothing after its
  // colon reads as the bare verb.
  const { verb, object } = verbAndObject(rowTitle(item), item.detail)
  // A command by what it is for, or by what it does (step-words.ts); while it asks, as it is.
  const line = card ? undefined : commandLine(item)
  const outsideEdit =
    item.tool === 'edit' && Boolean(item.file?.path) && !named && OUTSIDE_PATH.test(item.file!.path)
  const full = !object
    ? (item.file?.path ?? '')
    : outsideEdit && object === item.detail
      ? item.file!.path
      : object === item.detail && named && item.detail === (item.file?.path ?? item.detail)
        ? named.path
        : object
  const pathy = item.tool === 'read' || (item.tool === 'edit' && Boolean(item.file))
  // While an edit outside the chat's folder is asking, show its full path on the row too
  // (and always inside the opened part) so the folder is never hidden before Allow.
  const said =
    full && rowDetail(item.tool, full, pathy && !(asking && outsideEdit) ? full : undefined)
  // All of a command replaces the row's one line of it; anything else a step has to say in full
  // (what an ask wants to be allowed) comes under it.
  const whole = item.tool === 'run' ? (item.full ?? full) : full
  const more = item.tool === 'run' ? undefined : item.full
  // A narrow row may cut what a wide one has whole (chat.css): it opens for that as well. A
  // reason that is asked about takes the lines it needs, so it is not said again below; a file is.
  const cut =
    said !== whole ||
    (line !== undefined && line.object !== whole) ||
    ((!asking || pathy) && said !== shortDetail(item.tool, full, pathy ? full : undefined))
  const showWhole = cut && (!more || !more.split('\n').includes(whole))
  // The card of a command that asks says it once, all of it, under the row: its start stood in
  // the row as well, three lines of the same.
  const short = line ? line.object : asking && showWhole && item.tool === 'run' ? undefined : said
  const code = line ? line.code : item.tool === 'run'
  // What an ask's own row (engine/chat/mirror.ts) says beside it is why the agent wants it. A step
  // that asks later on may have printed something by then.
  const why = asking && item.id.startsWith('ask:') ? item.output : undefined
  const lines = item.tool === 'read' && item.output ? readLines(item.output) : undefined
  const body = Boolean(item.hunks?.length || item.output || kids.length || cut || more)
  const open = asking ? body : opened && body
  // A long output comes as its first and last part: the rest is read once it's looked at.
  const unread = open && item.more === true
  useEffect(() => {
    if (unread) wholeStep(chat, item.id)
  }, [unread, chat, item.id])
  const { menuOn, keyedClick, open: openAs, menu } = useFileMenu(undefined, !body)
  const onward = useFocusOnward(asking)
  return (
    <div
      className="yl-tl"
      ref={root}
      data-step={item.id}
      data-state={item.state}
      data-card={card || undefined}
      data-mark={Icon ? '' : undefined}
    >
      <div className="yl-tl__paper">
        <button
          className="yl-tl__row"
          aria-expanded={body ? Boolean(open) : undefined}
          disabled={asking || (!body && !named)}
          onClick={(e) => {
            if (named && keyedClick(named, e)) return
            // A row with nothing to unfold opens its file in Files.
            if (body) setOpened(!opened)
            else if (named) openAs(named, 'files')
          }}
          {...(named ? menuOn(named) : {})}
        >
          {Icon && (
            <span className="yl-tl__icon">
              {item.helper ? (
                <HelperRowMark chat={chat} helper={item.helper} />
              ) : item.state !== 'running' ? (
                <Icon size={14} />
              ) : (
                <RunningIcon />
              )}
            </span>
          )}
          <span className="yl-tl__words">
            <span
              className="yl-tl__title"
              {...(line && !short && whole !== verb ? { title: hintOf(whole) } : {})}
            >
              {line?.verb ?? verb}
            </span>
            {short && (
              <span
                className="yl-tl__detail"
                data-mono={code || undefined}
                {...(short !== whole ? { title: hintOf(whole) } : {})}
              >
                {card && short && item.tool === 'run' ? <CommandText text={short} /> : short}
              </span>
            )}
          </span>
          {item.file && !asking && <Counts file={item.file} />}
          {item.helper ? (
            <HelperMeta chat={chat} helper={item.helper}>
              {ended}
            </HelperMeta>
          ) : (
            ended
          )}
          <StepTime item={item} />
          {body && !asking && <ChevronIcon className="yl-tl__chev" size={14} />}
        </button>
        {item.page && !asking && <ServedPage url={item.page} />}
        {menu}
        <StepSays item={item} open={Boolean(open)} />
        <Fold id={item.id} open={Boolean(open)}>
          {showWhole && (
            <p className="yl-tl__full" data-mono={item.tool === 'run' || undefined}>
              {item.tool === 'run' ? <OpenedCommand text={whole} /> : whole}
            </p>
          )}
          {more && (
            <p className="yl-tl__full" data-mono>
              {more}
            </p>
          )}
          <OnceOpened found={item.state === 'failed'}>
            {asking && item.hunks && item.hunks.length > 0 && (
              <p className="yl-tl__will">Will be written once you allow it</p>
            )}
            {item.hunks && item.hunks.length > 0 && (
              <Patch hunks={item.hunks} file={item.file?.path ?? item.detail ?? ''} />
            )}
            {why ? (
              <p className="yl-tl__why">
                {why}
                {item.cut && <span className="yl-tl__cut"> … and more</span>}
              </p>
            ) : lines ? (
              <ReadOut lines={lines} cut={Boolean(item.cut)} />
            ) : item.tool === 'run' && item.output ? (
              <RunOut output={item.output} cut={Boolean(item.cut)} />
            ) : (
              item.output && (
                <pre className="yl-tl__out">
                  {item.output}
                  {item.cut && <span className="yl-tl__cut">{'\n'}… and more</span>}
                </pre>
              )
            )}
          </OnceOpened>
          {kids.length > 0 && (
            <div className="yl-tl__kids">
              <LongRows count={kids.length}>
                {(at) => (
                  <ToolRow key={kids[at]!.id} chat={chat} item={kids[at]!} kids={NO_TOOLS} />
                )}
              </LongRows>
            </div>
          )}
        </Fold>
      </div>
      {item.undo && item.state === 'done' && !card && <UndoSetting undo={item.undo} />}
      {card && (
        <div className="yl-tl__ask" inert={!asking} {...onward}>
          <span className="yl-tl__q">{ASKS[item.tool]}</span>
          <button className="yl-set__btn" onClick={() => answerAsk(chat, item.id, false)}>
            Deny
          </button>
          {item.always && (
            <button
              className="yl-set__btn"
              onClick={(e) => {
                if (e.detail > 1) return
                answerAsk(chat, item.id, true, { always: true })
              }}
            >
              {item.always}
            </button>
          )}
          <button
            className="yl-set__btn"
            data-ink=""
            onClick={(e) => {
              if (e.detail > 1) return
              answerAsk(chat, item.id, true)
            }}
          >
            {turnScoped.has(item.id) ? ALLOW_TURN : 'Allow'}
          </button>
        </div>
      )}
    </div>
  )
}

/** What the agent thought before its next step: how long, and what, once opened. Also while it
    still thinks; it never opens by itself. */
function ThoughtRow({ item }: { item: Of<'thinking'> }) {
  const [opened, setOpened] = useOpen(item.id)
  const marked = useContext(StepMarks)
  return (
    <div
      className="yl-tl"
      data-state={item.live ? 'running' : 'done'}
      data-mark={marked ? '' : undefined}
    >
      <div className="yl-tl__paper">
        <button className="yl-tl__row" aria-expanded={opened} onClick={() => setOpened(!opened)}>
          {marked && (
            <span className="yl-tl__icon">
              <ThoughtIcon size={14} />
            </span>
          )}
          <span className="yl-tl__words">
            <span className="yl-tl__title">
              {item.live ? 'Thinking' : item.ms ? `Thought for ${took(item.ms)}` : 'Thought'}
            </span>
          </span>
          <ChevronIcon className="yl-tl__chev" size={14} />
        </button>
        <Fold id={item.id} open={opened}>
          <OnceOpened>
            <div className="yl-tl__thought">
              <Markdown text={item.text ?? ''} live={item.live === true} />
              {item.cut && <p className="yl-tl__cut">… and more</p>}
            </div>
          </OnceOpened>
        </Fold>
      </div>
    </div>
  )
}

const plural = (n: number, one: string, many = `${one}s`) => `${grouped(n)} ${n === 1 ? one : many}`

const times = (n: number) => (n === 1 ? 'once' : `${grouped(n)} times`)

/** A command's hint: a script as long as a file would cover the window. */
const HINT_MOST = 1200
const hintOf = (whole: string) =>
  whole.length > HINT_MOST ? `${whole.slice(0, HINT_MOST).trimEnd()}…` : whole

/** What a stretch of steps did, in one line: "Read 3 files, ran 5 commands, 1 failed". A command that
    only reads, searches or lists files counts as that: it is what the person would call it. What
    failed on the way is said and no more; what ended the turn has a line of its own.
    `among`: others of the same run are still at work, so these are said as those that ended. */
export function summary(all: Tool[], among = false) {
  // One that was not allowed did nothing: it is no command that ran and no file that was edited.
  const tools = all.filter((tool) => tool.state !== 'denied')
  const refused = all.length - tools.length
  const looks = new Map(
    tools.flatMap((tool) =>
      tool.tool === 'run' && tool.detail ? [[tool, gistOf(tool.detail)] as const] : [],
    ),
  )
  const kindOf = (tool: Tool) => looks.get(tool)?.does ?? tool.tool
  // A file read in five pieces is one file.
  const read = new Set(
    tools.flatMap((tool) =>
      kindOf(tool) === 'read'
        ? (looks.get(tool)?.files ?? [tool.file?.path ?? tool.detail ?? tool.id])
        : [],
    ),
  ).size
  // A new file is written, not edited; the agent's own plan file is its plan, not a tool.
  const made = (tool: Tool) => tool.file?.created === true
  const plan = (tool: Tool) => tool.name === 'plan_file'
  const n = (kind: ChatToolKind | 'list') =>
    tools.filter((tool) => kindOf(tool) === kind && !made(tool) && !plan(tool)).length
  const wrote = tools.filter((tool) => tool.tool === 'edit' && made(tool)).length
  const others = tools.filter(
    (tool) => tool.tool === 'other' && !plan(tool) && !isPoll(tool) && tool.title !== TOOL.question,
  ).length
  const asked = tools.filter((tool) => tool.tool === 'other' && tool.title === TOOL.question).length
  // A file edited in five steps is one edited file.
  const edited = new Set(
    tools
      .filter((tool) => tool.tool === 'edit' && !made(tool) && !plan(tool))
      .map((tool) => tool.file?.path ?? tool.detail ?? tool.id),
  ).size
  // A script that starts subagents of its own is one step, and not one subagent.
  const agents = tools.filter((tool) => tool.tool === 'agent')
  const flows = agents.filter((tool) => tool.name === 'Workflow')
  const lone = agents.filter((tool) => tool.name !== 'Workflow')
  // Folded away, one that failed would be seen only by opening the run.
  const began = (some: Tool[], one: string) => {
    const failed = some.filter((tool) => tool.state === 'failed').length
    return (
      some.length &&
      `${among ? 'finished' : 'started'} ${plural(some.length, one)}${failed ? ` (${failed} failed)` : ''}`
    )
  }
  // "files" once, with the first number: "Read 3 files, edited 2".
  let named = false
  const files = (count: number) => {
    const words = named ? grouped(count) : plural(count, 'file')
    named = true
    return words
  }
  // A subagent that failed is said with the subagents.
  const failed = tools.filter((tool) => tool.state === 'failed' && tool.tool !== 'agent').length
  const parts = [
    read && `read ${files(read)}`,
    wrote && `wrote ${files(wrote)}`,
    edited && `edited ${files(edited)}`,
    n('search') && `searched ${times(n('search'))}`,
    n('list') && `listed files${n('list') > 1 ? ` ${times(n('list'))}` : ''}`,
    n('run') && `ran ${plural(n('run'), 'command')}`,
    n('web') && `went online ${times(n('web'))}`,
    began(lone, 'subagent'),
    began(flows, 'workflow'),
    tools.some(plan) && 'wrote the plan',
    asked && `asked you ${asked === 1 ? 'a question' : plural(asked, 'question')}`,
    // A look at work under way is no work: it is said only of steps that are nothing else.
    others && `used ${plural(others, 'other tool')}`,
    refused && `${plural(refused, 'step')} not allowed`,
  ].filter(Boolean) as string[]
  if (parts.length === 0 && tools.length > 0) parts.push('waited for running work')
  if (failed) parts.push(`${grouped(failed)} failed`)
  const words = parts.join(', ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

const isOver = (tool: Tool) => tool.state !== 'running' && tool.state !== 'asking'
/** As many steps that have ended are one line. */
const TOGETHER = 2
/** Of a long run that is folded, the newest steps under its line are there (one may still be on
    its way in); the others are made when it is opened. */
const FOLDING = 8

/**
 * A stretch of the agent's steps: what it did between two of its texts. Those that have ended are
 * one line that says what they were and opens to them, one short line each; a step alone is its own
 * line. What still runs, or asks for a yes, stands under it, and so does one you opened there as it
 * ran: it ends under your eyes and stays, until you close it or the line.
 */
export function Steps({
  chat,
  items,
  live,
  out,
}: {
  chat: string
  items: (Tool | Of<'thinking'>)[]
  /** It is the stretch the agent is in now. */
  live: boolean
  /** It stands in the column itself, not in a fold of its turn's work. */
  out?: boolean
}) {
  const fold = `steps:${items[0]?.id ?? ''}`
  const [opened, setOpened] = useOpen(fold)
  const column = useContext(Folds)
  const marked = useContext(StepMarks)
  const searching = column?.searching
  const [tidied, setTidied] = useState(false)
  const keeps = (item: { id: string }) =>
    out === true && !tidied && column?.opened.has(item.id) === true
  const tools = items.filter((item): item is Tool => item.kind === 'tool')
  const ids = new Set(tools.map((tool) => tool.id))
  const tops: Tool[] = []
  // A helper's steps by the step that started it, in one walk: a run can be thousands long.
  const kids = new Map<string, Tool[]>()
  for (const tool of tools) {
    if (!tool.parent || !ids.has(tool.parent)) tops.push(tool)
    else if (kids.has(tool.parent)) kids.get(tool.parent)!.push(tool)
    else kids.set(tool.parent, [tool])
  }
  // Those that have ended fold away wherever they stand among the others: the rows left are the
  // ones at work, and a question of one of them is not pushed away by rows that come back.
  const past = tops.filter(isOver)
  const folds = past.length >= TOGETHER
  const Sign = marked && past.length > 0 ? iconOfAll(past) : undefined
  const last = tops.findLastIndex(isOver)
  const unfinished = tops.findIndex((tool) => !isOver(tool))
  // Its steps in order, and what it thought between them where that can be read. A thought folds
  // away with the steps; the one it has now does not.
  const thoughts = useThoughtsShown()
  const top = new Set(tops)
  let before = 0
  const rows: { item: (typeof items)[number]; at: number }[] = []
  for (const item of items) {
    if (item.kind === 'thinking') {
      if (thoughts && item.text) rows.push({ item, at: before })
    } else if (top.has(item)) {
      rows.push({ item, at: before })
      before += 1
    }
  }
  if (rows.length === 0) return null
  const inSight = Math.min(last + 1 - FOLDING, unfinished < 0 ? last : unfinished)
  const newest = rows.findIndex(({ at }) => at >= inSight)
  const from = folds && !opened && !searching && rows.length > FEW ? Math.max(0, newest) : 0
  const drawn = from > 0 ? rows.filter(({ item }, nth) => nth >= from || keeps(item)) : rows
  return (
    <div className="yl-steps" data-run={items[0]!.id} data-marks={marked || undefined}>
      <StepFold open={folds}>
        <button
          className="yl-tl__row yl-steps__sum"
          aria-expanded={opened}
          tabIndex={folds ? undefined : -1}
          onClick={() => {
            if (opened) setTidied(true)
            setOpened(!opened)
          }}
        >
          {Sign && (
            <span className="yl-tl__icon">
              <Sign size={14} />
            </span>
          )}
          <span className="yl-tl__detail">
            {summary(
              folds ? past : tops,
              tops.some((tool) => tool.tool === 'agent' && !isOver(tool)),
            )}
          </span>
          <ChevronIcon className="yl-tl__chev" size={14} />
        </button>
      </StepFold>
      <LongRows count={drawn.length} within="yl-steps">
        {(nth) => {
          const { item, at } = drawn[nth]!
          return item.kind === 'thinking' ? (
            <StepFold
              key={item.id}
              id={fold}
              within={folds && !(live && at > last)}
              open={!folds || opened || (live && at > last)}
            >
              <ThoughtRow item={item} />
            </StepFold>
          ) : (
            <StepPlace
              key={item.id}
              id={fold}
              item={item}
              within={folds && isOver(item)}
              open={!folds || opened || !isOver(item) || keeps(item)}
              quick={!opened && !searching}
            >
              <ToolRow chat={chat} item={item} kids={kids.get(item.id) ?? NO_TOOLS} />
            </StepPlace>
          )
        }}
      </LongRows>
    </div>
  )
}

/** The place of a step's row in its run. A step that runs has none for its first moment (`quick`):
    the line over the turn says what is done now, and the many that take no time at all would only
    flicker here. One that takes longer has its row, with its time and what it prints. */
function StepPlace({
  id,
  item,
  within,
  open,
  quick,
  children,
}: {
  id: string
  item: Tool
  within: boolean
  open: boolean
  quick: boolean
  children: ReactNode
}) {
  const waits = quick && item.state === 'running' && item.tool !== 'agent'
  const long = useRunsLong(waits ? item.at : undefined)
  return (
    <StepFold id={id} within={within} open={open && (!waits || long || item.at === undefined)}>
      {children}
    </StepFold>
  )
}

export function StepFold({
  id,
  open,
  within,
  children,
}: {
  id?: string
  open: boolean
  /** It is one of the steps under a stretch's line. */
  within?: boolean
  children: ReactNode
}) {
  return (
    <div
      className="yl-acc"
      data-fold={id}
      data-open={open || undefined}
      data-within={within || undefined}
      inert={!open}
    >
      <div className="yl-acc__inner">{children}</div>
    </div>
  )
}

const gathered = new Set<string>()
/** The most a finished turn's work waits for the view to rest at the end before it folds. */
export const GATHER_WAIT_MS = 400
/** While you read in it (scrolled up from the end), how often it looks whether you still do. */
export const READING_MS = 250

/** How a turn's line begins, by how it ended. One that failed says so under its work, with why. */
const ENDED = { done: 'Worked for', stopped: 'Stopped early after', failed: 'Worked for' }

/** What an ended turn's line says: how long it worked, and the most useful things about that
    (`did`). Its tokens are in the panel's Info and under the pointer. One that was cut off as the
    app closed simply stopped early: why is nothing you can use once you have gone on. */
export const workedFor = (
  turn: Pick<Of<'turn'>, 'ms'> & { state?: Of<'turn'>['state']; limit?: unknown },
  did = '',
) =>
  [
    `${turn.limit ? 'Stopped at the limit after' : ENDED[turn.state ?? 'done']} ${took(turn.ms)}`,
    did,
  ]
    .filter(Boolean)
    .join(' · ')

/** What the line over a turn's answer says: how it ended and after how long, and what it did; that
    alone where the app it ran in saved no times. */
function headOf(end: Of<'turn'>, did = '') {
  if (!isUntimed(end)) return workedFor(end, did)
  return end.state === 'stopped' ? ['Stopped', did].filter(Boolean).join(' · ') : did
}

/**
 * An ended turn's work, folded into one line over its answer ("Worked for 6m 3s · 4 files
 * changed"; a turn that ended early says so). Opened, it is the story of the turn: the short texts
 * the agent wrote on the way, and between them its steps, a line for each stretch, that open again.
 * `gather`: the turn has just ended in front of the reader, so its work is shown open for a
 * moment and folds up, instead of vanishing from under the answer at once. Scrolled up into it
 * (or past it), you read on: it folds once the view is back at the end.
 */
export function Work({
  id,
  end,
  did,
  gather,
  stood,
  children,
}: {
  id: string
  end: Of<'turn'>
  /** What it did, in a few words (`summary`). */
  did?: string
  gather: boolean
  /** What of it was in sight as the turn ended, as it stood there: that is what folds up. What
      had folded before (Earlier.tsx) doesn't come back for it. */
  stood?: ReactNode
  children: ReactNode
}) {
  const [opened, setOpened] = useOpen(id)
  // Once per turn: drawn again later (scrolled back into the page), it is simply folded.
  const [gathering, setGathering] = useState(() => gather && !gathered.has(id))
  const searching = useContext(Folds)?.searching
  const [whole, setWhole] = useState(!gathering || !stood)
  if (!whole && (opened || searching)) setWhole(true)
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!gathering) return
    let timer: ReturnType<typeof setTimeout> | undefined
    gathered.add(id)
    // Two frames: the open work is painted once, then folds with the accordion's own motion,
    // once the view rests at the end (or after GATHER_WAIT_MS): folding while it still glides
    // to the turn's files card moved the last words up by the fold and a glide step in one frame.
    const since = performance.now()
    let frame = requestAnimationFrame(() => {
      const fold = () => {
        if (gliding() && performance.now() - since < GATHER_WAIT_MS)
          frame = requestAnimationFrame(fold)
        else if (root.current && readFrom(root.current)) timer = setTimeout(fold, READING_MS)
        else setGathering(false)
      }
      frame = requestAnimationFrame(fold)
    })
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(timer)
    }
  }, [gathering, id])
  const has = Boolean(children) && (!Array.isArray(children) || children.length > 0)
  const open = has && (opened || gathering)
  const head = headOf(end, did)
  // One that failed before it did anything (a limit, a sign-in) has only that to say: its end does.
  if (!head || (end.state === 'failed' && !has)) return null
  return (
    <div className="yl-work" ref={root} data-open={open || undefined} data-state={end.state}>
      <button
        className="yl-tl__row yl-steps__sum yl-work__head"
        aria-expanded={has ? opened : undefined}
        disabled={!has}
        onClick={() => (gathering ? setGathering(false) : setOpened(!opened))}
      >
        <span
          className="yl-tl__detail"
          title={end.tokens ? `${count(end.tokens)} tokens` : undefined}
        >
          {head}
        </span>
        {has && <ChevronIcon className="yl-tl__chev" size={14} />}
      </button>
      {has && (
        <Fold id={id} open={open}>
          {whole ? (
            <div className="yl-work__body">{children}</div>
          ) : (
            <div className="yl-work__stood">{stood}</div>
          )}
        </Fold>
      )}
    </div>
  )
}

/* ---------- Your message ---------- */

/* ---------- A message's own controls ---------- */

/** A small icon button with a hint. `hints`: the hints are there (only while the pointer
    is near: a hint is a popover, and a long chat would hold hundreds of them). */
export function Act({
  label,
  hints,
  onClick,
  children,
  menu,
}: {
  label: string
  hints: boolean
  onClick: (event: { detail: number }) => void
  children: ReactNode
  /** It opens a menu, which hangs from the button. */
  menu?: { anchor: RefObject<HTMLButtonElement | null>; open: boolean }
}) {
  return (
    <button
      ref={menu?.anchor}
      className="yl-act yl-hov"
      aria-label={label}
      {...(menu ? { 'aria-haspopup': 'menu' as const, 'aria-expanded': menu.open } : {})}
      onClick={onClick}
    >
      {children}
      {hints && <Tip label={label} />}
    </button>
  )
}

function CopyAct({ text, hints }: { text: () => string; hints: boolean }) {
  const [done, setDone] = useState(false)
  useEffect(() => {
    if (!done) return
    const timer = window.setTimeout(() => setDone(false), 1400)
    return () => clearTimeout(timer)
  }, [done])
  return (
    <Act
      label={done ? 'Copied' : 'Copy'}
      hints={hints}
      onClick={() => {
        void copyText(text()).then(
          () => setDone(true),
          () => {},
        )
      }}
    >
      <span className="yl-act__icon" key={String(done)}>
        {done ? <CheckIcon size={14} /> : <DuplicateIcon size={14} />}
      </span>
      {done && <span className="yl-act__said">Copied</span>}
    </Act>
  )
}

function useNear() {
  const [near, setNear] = useState(false)
  return {
    near,
    on: {
      onPointerEnter: () => setNear(true),
      onPointerLeave: () => setNear(false),
      onFocus: () => setNear(true),
    },
  }
}

type Bubble = { width: number; height: number; space: number }

const EDIT_OPEN_MS = 340
const EDIT_SHUT_MS = 240
const EDIT_EASE = 'cubic-bezier(0.3, 0, 0, 1)'

let landing: { top: number; at: number } | null = null

const below = (el: Element) => rowsAfter(el)

const shiftOf = (el: Element) =>
  Number.parseFloat(getComputedStyle(el).translate.split(' ')[1] ?? '') || 0

function EditMessage({
  text,
  from,
  movedRef,
  onCancel,
  onSend,
}: {
  text: string
  from: Bubble | null
  movedRef: RefObject<Animation[]>
  onCancel: () => void
  onSend: (text: string) => void
}) {
  const [value, setValue] = useState(text)
  const [leaving, setLeaving] = useState(false)
  const hold = useRef<HTMLDivElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const lift = useRef(0)
  const ready = value.trim() !== ''

  const morph = (back: boolean, onto?: { width: number; height: number }) => {
    const holder = hold.current
    const el = root.current
    const inner = el?.querySelector<HTMLElement>('.yl-edit__in')
    const paper = el?.querySelector<HTMLElement>('.yl-edit__card')
    const field = el?.querySelector<HTMLElement>('.yl-edit__field')
    const tray = el?.querySelector<HTMLElement>('.yl-edit__tray')
    const bubble = onto ?? from
    if (!holder || !el || !inner || !paper || !field || !tray || !bubble || reducedMotion())
      return null
    const rest = below(holder)
    const scroller = holder.closest<HTMLElement>('.yl-thread__scroll')
    const column = holder.closest<HTMLElement>('.yl-thread__col')
    const opening = el.getAnimations().some((animation) => animation.playState === 'running')
    const drawn = el.getBoundingClientRect()
    const shift = rest[0] ? shiftOf(rest[0]) : 0
    el.getAnimations({ subtree: true }).forEach((animation) => animation.cancel())
    movedRef.current.forEach((animation) => animation.cancel())
    const to = el.getBoundingClientRect()
    const start = back && opening ? drawn : to
    const ends = (a: Keyframe, b: Keyframe) => (back ? [b, a] : [a, b])
    const timing: KeyframeAnimationOptions = {
      duration: back ? EDIT_SHUT_MS : EDIT_OPEN_MS,
      easing: EDIT_EASE,
      fill: back ? 'forwards' : 'none',
    }
    holder.style.height = `${to.height}px`
    holder.dataset['morph'] = ''
    inner.style.width = `${inner.getBoundingClientRect().width}px`
    el.dataset['morph'] = ''
    if (from) {
      const top = holder.getBoundingClientRect().top
      const next = rest[0]?.getBoundingClientRect().top
      lift.current = (next != null ? next - top : to.height) - from.space
    }
    const box = el.animate(
      ends(
        {
          width: `${Math.min(bubble.width, to.width)}px`,
          height: `${bubble.height}px`,
          borderColor: 'transparent',
          ...(CSS.supports('corner-shape', 'squircle')
            ? { borderRadius: '22px', cornerShape: 'squircle' }
            : { borderRadius: '18px' }),
        },
        { width: `${start.width}px`, height: `${start.height}px` },
      ),
      timing,
    )
    paper.animate(ends({ backgroundColor: 'var(--yl-soft)', boxShadow: 'none' }, {}), timing)
    field.animate(
      ends({ translate: `${Math.max(0, to.width - bubble.width)}px 0` }, { translate: '0 0' }),
      timing,
    )
    tray.animate(
      back
        ? [{ opacity: 1 }, { opacity: 0 }]
        : [
            { opacity: 0, translate: '0 -4px' },
            { opacity: 1, translate: '0 0' },
          ],
      back
        ? { duration: 110, easing: 'ease', fill: 'forwards' }
        : { duration: 240, delay: 120, easing: EDIT_EASE, fill: 'backwards' },
    )
    movedRef.current = rest.map((one) =>
      one.animate(
        onto
          ? [
              { translate: `0 ${shift}px`, opacity: 1 },
              { translate: `0 ${shift}px`, opacity: 0 },
            ]
          : back
            ? [{ translate: `0 ${shift}px` }, { translate: `0 ${-lift.current}px` }]
            : [{ translate: `0 ${-lift.current}px` }, { translate: '0 0' }],
        onto ? { duration: 180, easing: 'ease', fill: 'forwards' } : timing,
      ),
    )
    if (back && !onto && scroller && column) {
      const most = Math.max(0, scroller.scrollHeight - lift.current - scroller.clientHeight)
      const over = Math.min(scroller.scrollTop - most, Math.max(0, lift.current))
      if (over > 0.5)
        movedRef.current.push(
          column.animate([{ translate: '0 0' }, { translate: `0 ${over}px` }], timing),
        )
    }
    if (!back)
      box.onfinish = () => {
        inner.style.width = ''
        delete el.dataset['morph']
        holder.style.height = ''
        delete holder.dataset['morph']
        movedRef.current = []
      }
    return box
  }

  useLayoutEffect(() => {
    morph(false)
  }, [])

  const cancel = () => {
    if (leaving) return
    setLeaving(true)
    const closing = morph(true)
    if (!closing) return onCancel()
    closing.onfinish = onCancel
    closing.oncancel = onCancel
  }

  const shapeOf = (words: string) => {
    const holder = hold.current
    if (!holder) return undefined
    const probe = document.createElement('div')
    probe.className = 'yl-msg__bubble'
    probe.textContent = words
    probe.style.cssText = `position: fixed; top: 0; left: 0; visibility: hidden; width: max-content; max-width: ${holder.getBoundingClientRect().width}px`
    holder.append(probe)
    const { width, height } = probe.getBoundingClientRect()
    probe.remove()
    return { width, height }
  }

  const send = () => {
    const words = value.trim()
    if (!words || leaving) return
    setLeaving(true)
    setValue(words)
    let gone = false
    const go = () => {
      if (gone) return
      gone = true
      const top = root.current?.getBoundingClientRect().top
      landing = top == null ? null : { top, at: performance.now() }
      onSend(words)
    }
    const closing = morph(true, shapeOf(words))
    if (!closing) return go()
    closing.onfinish = go
    closing.oncancel = go
  }

  return (
    <div className="yl-edit__hold" ref={hold} data-stay="">
      <div className="yl-edit" ref={root} inert={leaving || undefined}>
        <div className="yl-edit__in">
          <div className="yl-edit__card">
            <textarea
              className="yl-edit__field"
              aria-label="Your message"
              value={value}
              rows={1}
              spellCheck
              ref={(field) => {
                if (!field || field.dataset['focused']) return
                field.dataset['focused'] = ''
                field.focus({ preventScroll: true })
                field.setSelectionRange(field.value.length, field.value.length)
              }}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return
                if (e.key === 'Escape') {
                  e.preventDefault()
                  e.stopPropagation()
                  cancel()
                } else if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  send()
                }
              }}
            />
          </div>
          <div className="yl-edit__tray">
            <p className="yl-edit__note" role="note">
              <WarningIcon size={14} />
              <span>
                <b>Sending removes everything after this message.</b> Files already changed stay as
                they are.
              </span>
            </p>
            <button className="yl-set__btn" onClick={cancel}>
              Cancel
            </button>
            <button className="yl-set__btn" data-ink="" disabled={!ready} onClick={send}>
              Send
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

/**
 * A message of yours: a grey bubble on the right, its attachments as chips. Beside it,
 * under the pointer (or the keys), its controls: Copy; Edit, where the chat can go back
 * to before it (`canEdit`), for a message that's only text (an attachment itself isn't
 * kept, so it couldn't be sent again); Fork from here (`canFork`). Where the chat can't go
 * back, Edit puts the message in the chat box as a new one instead (refill.ts).
 */
export function UserMessage({
  chat,
  item,
  canEdit,
  canFork,
  onEdit,
  onFork,
  more,
  waits,
}: {
  /** The chat it's in: its pictures are read from there (Lightbox.tsx). */
  chat?: string
  item: Of<'user'>
  canEdit: boolean
  canFork: boolean
  onEdit: (text: string) => void
  onFork: () => void
  /** More controls after Fork (TasteCode's: chat/Restore.tsx), given whether hints show. */
  more?: (hints: boolean) => ReactNode
  /** A message that waits: its controls and what its note says (TasteCode's: chat/Queued.tsx). */
  waits?: { acts: (hints: boolean) => ReactNode; note: string }
}) {
  const [editing, setEditing] = useState(false)
  const [still, setStill] = useState(() => arrivesQuietly(item.id))
  const bubble = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!arrivesQuietly(item.id) || !landing) return
    const { top, at } = landing
    landing = null
    const el = bubble.current
    const column = el?.closest<HTMLElement>('.yl-thread__col')
    if (!el || !column || performance.now() - at > 500 || reducedMotion()) return
    const shift = top - el.getBoundingClientRect().top
    if (Math.abs(shift) >= 0.5)
      column.animate([{ translate: `0 ${shift}px` }, { translate: '0 0' }], {
        duration: EDIT_OPEN_MS,
        easing: EDIT_EASE,
      })
  }, [])
  const [from, setFrom] = useState<Bubble | null>(null)
  const moved = useRef<Animation[]>([])
  const shown = editing && canEdit
  useLayoutEffect(() => {
    if (shown) return
    moved.current.forEach((animation) => animation.cancel())
    moved.current = []
  }, [shown])
  const { near, on } = useNear()
  const plain = item.parts.every((part) => 'text' in part)
  const bullets = useBullets()
  const [open, setOpen] = useOpen(promptFold(item.id))
  const long = isLongPrompt(wordsOf(item))
  if (shown)
    return (
      <EditMessage
        text={wordsOf(item)}
        from={from}
        movedRef={moved}
        onCancel={() => setEditing(false)}
        onSend={(text) => {
          setEditing(false)
          onEdit(text)
        }}
      />
    )
  const edit = () => {
    const box = bubble.current?.getBoundingClientRect()
    const msg = bubble.current?.closest('.yl-msg')?.getBoundingClientRect()
    const row = bubble.current?.closest('.yl-msg')
    const next = row ? rowsAfter(row)[0]?.getBoundingClientRect() : undefined
    setFrom(
      box && msg
        ? {
            width: box.width,
            height: box.height,
            space: next ? next.top - msg.top : msg.height,
          }
        : null,
    )
    setStill(true)
    setEditing(true)
  }
  return (
    <div
      className="yl-msg"
      data-item={item.id}
      data-queued={item.queued || undefined}
      data-still={still || undefined}
      {...on}
    >
      <div className="yl-msg__row">
        {!item.queued && (
          <div className="yl-msg__acts">
            <CopyAct text={() => wordsOf(item)} hints={near} />
            {plain && (
              <Act
                label={canEdit ? 'Edit' : 'Edit as new message'}
                hints={near}
                onClick={canEdit ? edit : () => refill(bubble.current, wordsOf(item))}
              >
                <PencilIcon size={14} />
              </Act>
            )}
            {canFork && (
              <Act label="Fork from here" hints={near} onClick={onFork}>
                <ForkIcon size={14} />
              </Act>
            )}
            {more?.(near)}
          </div>
        )}
        {item.queued && waits?.acts(near)}
        <div
          className="yl-msg__bubble"
          ref={bubble}
          data-long={long || undefined}
          data-fold={long ? promptFold(item.id) : undefined}
          data-open={(long && open) || undefined}
        >
          <PromptFold long={long}>
            {item.parts.map((part, i) =>
              'text' in part ? (
                <PromptWords
                  key={i}
                  text={bullets ? part.text.replace(BULLET, '$1• ') : part.text}
                  under={i > 0 && !('text' in item.parts[i - 1]!)}
                />
              ) : 'image' in part ? (
                <PictureChip key={i} chat={chat} picture={part} n={imageNumber(item.parts, i)} />
              ) : isVoiceMessage(part.file) ? (
                <VoiceMessage key={i} chat={chat} file={part.file} path={part.path} />
              ) : (
                <span key={i} className="yl-msg__chip" title={part.file}>
                  <FileIcon size={13} />
                  <span className="yl-msg__name">{part.file}</span>
                </span>
              ),
            )}
          </PromptFold>
          {long && (
            <button
              className="yl-msg__more yl-hov"
              aria-expanded={open}
              onClick={() => {
                setOpen(!open)
                if (open) bubble.current?.scrollIntoView({ block: 'nearest' })
              }}
            >
              {open ? 'Show less' : 'Show more'}
              <ChevronIcon size={14} />
            </button>
          )}
        </div>
        {!item.queued && <SaidAt at={item.at} />}
      </div>
      {item.queued && (
        <span className="yl-msg__note">{waits?.note ?? 'Goes when this turn ends'}</span>
      )}
    </div>
  )
}

const LIST_LINE = /^\s*(?:[•*-]|\d{1,3}[.)])\s/

/** A prompt's words as typed; where some lines are list items, each line on its own so a list
    item hangs its marker (its wrapped lines start under its words). */
export function promptLines(text: string): ReactNode {
  const lines = text.split('\n')
  if (!lines.some((line) => LIST_LINE.test(line))) return withPicks(text)
  return lines.map((line, i) =>
    line ? (
      <span key={i} className={lineKind(line, lines[i + 1])}>
        {withPicks(line)}
      </span>
    ) : (
      // A blank line between them: a small gap, not a whole empty line.
      <span key={i} className="yl-msg__gap" />
    ),
  )
}

/** A list item; a short line without an end mark right over a list (a heading the person
    typed, "Goal"); or a plain line. */
function lineKind(line: string, next: string | undefined): string {
  if (LIST_LINE.test(line)) return 'yl-msg__li'
  if (line.length <= 40 && !/[.:!?,;]\s*$/.test(line) && next !== undefined && LIST_LINE.test(next))
    return 'yl-msg__head'
  return 'yl-msg__line'
}

/** A long prompt's words in a box of their own, which folds and fades (the bubble's fill and
    its Show more stay whole under it); a short one as it was. */
function PromptFold({ long, children }: { long: boolean; children: ReactNode }) {
  return long ? <div className="yl-msg__fold">{children}</div> : children
}

/** Words of a prompt. `under` a picture or a file they start a row of their own (chat.css), where
    the space that kept them apart in the box would only push them in. */
export function PromptWords({ text, under }: { text: string; under: boolean }) {
  const words = under ? text.trimStart() : text
  // Drawn again once what a name in it stands for is known.
  usePicks()
  return words || !under ? <span dir={directionOf(words)}>{promptLines(words)}</span> : null
}

/** A prompt this long folds to its first lines, with Show more under it (after Sable: more
    than 18 lines or 1,400 characters). Read from the text, never from the layout. */
export function isLongPrompt(text: string): boolean {
  if (text.length > 1400) return true
  let lines = 1
  for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1))
    if (++lines > 18) return true
  return false
}

/** An open question's card, answered from the keyboard of the page it's on (features/waiting). */
export type QuestionKeys = {
  /** The nth option of the question the digits go to (`Question`, `current`). */
  pick: (nth: number) => void
  /** What was picked, once every question has an answer; until then the digits go on to the next
      question without one. */
  send: () => void
  skip: () => void
}

export function Question({
  chat,
  item,
  keys,
}: {
  chat: string
  item: Of<'question'>
  keys?: Ref<QuestionKeys>
}) {
  const [picked, setPicked] = useState<Record<string, string[]>>({})
  const [own, setOwn] = useState<Own>({})
  /** The question picked in last: the digits stay on it while it takes several answers. */
  const [last, setLast] = useState<string | null>(null)
  const done = item.state !== 'open'
  const { left, hold } = useQuestionWait(chat, item.id, !done)
  const answers = (from: Record<string, string[]>) => answersOf(item.questions, from, own)
  const send = (from: Record<string, string[]>) =>
    answerAsk(chat, item.id, true, { answers: answers(from) })
  const quick = item.questions.length === 1 && !item.questions[0]!.multi
  const complete = answeredAll(item.questions, picked, own)
  // The question the digits go to: the first without an answer. One that takes several answers
  // keeps them until A, or its second tick would land in the next question.
  const held = item.questions.find((one) => one.question === last)
  const current =
    held && (held.multi || complete)
      ? held
      : (item.questions.find((one) => !answeredAll([one], picked, own)) ?? item.questions.at(-1))
  const pick = (question: string, label: string, multi: boolean) => {
    setLast(question)
    setOwn(afterPick(question, multi, own))
    const was = picked[question] ?? []
    const next = {
      ...picked,
      [question]: multi
        ? was.includes(label)
          ? was.filter((one) => one !== label)
          : [...was, label]
        : [label],
    }
    setPicked(next)
    if (quick) send(next)
  }
  useImperativeHandle(keys, () => ({
    pick: (nth) => {
      const option = done ? undefined : current?.options[nth]
      if (current && option) pick(current.question, option.label, current.multi)
    },
    send: () => {
      if (done) return
      if (complete) send(picked)
      else setLast(null)
    },
    skip: () => {
      if (!done) answerAsk(chat, item.id, false)
    },
  }))
  const onward = useFocusOnward(!done)
  const root = useRef<HTMLElement>(null)
  const height = useRef(0)
  const closing = useRef<Animation | null>(null)
  const wasDone = useRef(done)
  useLayoutEffect(() => {
    const el = root.current
    if (!el) return
    const was = wasDone.current
    wasDone.current = done
    if (done && !was && height.current && !reducedMotion()) {
      const now = el.getBoundingClientRect().height
      const card = {
        borderRadius: 'var(--yl-r-panel)',
        cornerShape: 'squircle',
        borderStyle: 'solid',
        overflow: 'clip',
      }
      closing.current = el.animate(
        [
          {
            ...card,
            height: `${height.current}px`,
            borderWidth: '1px',
            borderColor: 'var(--yl-th-edge)',
            backgroundColor: 'var(--yl-menu-tray)',
          },
          {
            ...card,
            height: `${now}px`,
            borderWidth: '0px',
            borderColor: 'transparent',
            backgroundColor: 'transparent',
          },
        ],
        { duration: 300, easing: GLIDE },
      )
      el.dispatchEvent(new Event(MEASURED, { bubbles: true }))
    }
    if (closing.current?.playState !== 'running') height.current = el.getBoundingClientRect().height
  })
  if (done) {
    return (
      <section className="yl-q" data-done="" ref={root}>
        {item.state === 'skipped' ? (
          <span className="yl-q__line">Question skipped</span>
        ) : (
          // The question on its own line, quiet; the answer under it as a chip with a check,
          // as Sable shows an answered question (it read as one grey paragraph before).
          item.questions.map((one) => {
            const answer = item.answers?.[one.question] ?? ''
            return (
              <span key={one.question} className="yl-q__line">
                <span className="yl-q__asked">{one.question}</span>
                {answer && (
                  <span className="yl-q__answer">
                    <CheckIcon size={12} />
                    {answer}
                  </span>
                )}
              </span>
            )
          })
        )}
        {item.letGo && (
          <span className="yl-q__line">
            <span className="yl-q__answer f-wait-over">
              <WaitRing share={0} size={13} />
              {letGoWords(item.letGo)}
            </span>
          </span>
        )}
      </section>
    )
  }
  return (
    <section
      className="yl-q"
      aria-label="A question from the agent"
      ref={root}
      {...onward}
      // On the question, its time to go unanswered starts over (features/questions).
      onPointerMove={hold}
      onKeyDownCapture={hold}
      onClickCapture={hold}
    >
      <div className="yl-q__card" data-keys={(keys && item.questions.length > 1) || undefined}>
        {item.questions.map((one) => (
          <div
            key={one.question}
            className="yl-q__one"
            role="group"
            aria-label={one.question}
            aria-current={(keys && one === current) || undefined}
          >
            <p className="yl-q__ask">{one.question}</p>
            {one.options.map((option) => (
              <button
                key={option.label}
                className="yl-q__opt yl-hov"
                aria-pressed={(picked[one.question] ?? []).includes(option.label)}
                onClick={() => pick(one.question, option.label, one.multi)}
              >
                <span className="yl-q__mark" data-multi={one.multi || undefined} aria-hidden />
                <span className="yl-q__label">{option.label}</span>
                {option.detail && <span className="yl-q__detail">{option.detail}</span>}
              </button>
            ))}
            {one.other && (
              <OwnAnswer
                question={one}
                own={own}
                onChange={(next) => {
                  const after = withOwn(one, next, picked, own)
                  setPicked(after.picked)
                  setOwn(after.own)
                }}
                onEnter={() => complete && send(picked)}
              />
            )}
          </div>
        ))}
      </div>
      <div className="yl-q__tray">
        <span className="yl-tl__q">{trayWords(item.questions, quick, own)}</span>
        {left && <WaitLeft left={left} />}
        <button className="yl-set__btn" onClick={() => answerAsk(chat, item.id, false)}>
          Skip
        </button>
        {(!quick || ownChosen(item.questions[0]!, own)) && (
          <button
            className="yl-set__btn"
            data-ink=""
            disabled={!complete}
            onClick={() => send(picked)}
          >
            Answer
          </button>
        )}
      </div>
    </section>
  )
}

const nameOf = baseName
const dirOf = dirName

function FileRow({
  id,
  chat,
  turn,
  file,
  hunks,
}: {
  id: string
  chat?: string | undefined
  /** The ends of its turn's parts, one after the other: one, for nearly every turn. */
  turn: string
  file: ChatFile
  hunks: ChatHunk[]
}) {
  const [open, setOpen] = useOpen(id)
  const has = hunks.length > 0
  const shown = open && has
  // Long changes come as their first and last part: the rest is read once it's looked at.
  useEffect(() => {
    if (shown && chat) for (const part of turn.split('\n')) wholeStep(chat, part, file.path)
  }, [shown, chat, turn, file.path])
  // The file in the chat's folder: Ctrl, Shift and the right button open it (features/links).
  const named = inFolder(useContext(FilesRoot), file.path)
  const { menuOn, keyedClick, open: openAs, menu } = useFileMenu(undefined, !has)
  return (
    <>
      <button
        className="yl-files__row yl-hov"
        aria-expanded={has ? open : undefined}
        disabled={!has && !named}
        onClick={(e) => {
          if (named && keyedClick(named, e)) return
          // A file with no patch to show opens in Files.
          if (has) setOpen(!open)
          else if (named) openAs(named, 'files')
        }}
        {...(named ? menuOn(named) : {})}
      >
        <span className="yl-files__name">{nameOf(file.path)}</span>
        {/* Its folder inside the chat's folder (none at the top), never the long full path. */}
        <span className="yl-files__dir">{named ? dirOf(named.path) : dirOf(file.path)}</span>
        {file.created && <span className="yl-files__new">New</span>}
        <Counts file={file} />
        {has && <ChevronIcon className="yl-tl__chev" size={14} />}
      </button>
      {menu}
      <Fold id={id} open={open}>
        <OnceOpened>
          <Patch hunks={hunks} file={file.path} />
        </OnceOpened>
      </Fold>
    </>
  )
}

/** The files a turn's card lists before Show all (with two more, it simply lists them). */
const FIRST_FILES = 10

export function Turn({
  chat,
  setup,
  agent,
  account,
  item,
  patches,
  last,
  past,
  busy,
  pr,
  said,
  onFork,
  onChanges,
  onSay,
  onAgain,
  more,
  undo,
  undone,
  checks,
  folded,
}: {
  item: Of<'turn'>
  /** Its work is folded over its answer, whose line already says how long it worked. */
  folded?: boolean
  patches: Map<string, ChatHunk[]>
  /** The chat's newest that has ended. */
  last: boolean
  /** Another has begun since. */
  past?: boolean
  busy: boolean
  pr: { url: string; number: number } | undefined
  said: string
  onFork: (() => void) | null
  onChanges: () => void
  onSay: Say
  /** Try again, under a turn that failed (again.ts). */
  onAgain?: () => void
  /** More controls after Fork (TasteCode's: chat/Restore.tsx), given whether hints show. */
  more?: (hints: boolean) => ReactNode
  /** Undo for its files, in their card's head (TasteCode's: chat/Restore.tsx). */
  undo?: ReactNode
  /** Its changes were taken out of the files again: there is nothing of it to commit. */
  undone?: boolean
  /** What other agents found in its changes, under its line (TasteCode's: chat/Check.tsx). */
  checks?: ReactNode
  /** The chat's agent and the account it runs on, for a turn stopped at a limit. */
  agent?: string | undefined
  account?: string | undefined
  /** The chat and its setup, for a limit card that arms the turn to carry on (resume.ts). */
  chat?: string | undefined
  setup?: ChatSetup | undefined
}) {
  const { near, on } = useNear()
  // The server marks no turn as stopped at a limit: the newest turn that failed while its
  // account is full by the readings counts as one (as the failed-turn menu reads it,
  // accountRoom.ts), and gets the limit card.
  const atLimit = useAccountOut(
    agent,
    account,
    last && !busy && item.state === 'failed' && !item.cut,
  )
  // A turn that failed while its account is signed out (by the agents' readings) also offers
  // the way to Settings › Accounts, as the limit card does: the agent's own hint (/login) has no
  // place here. The engine reads that account's sign-in again when a turn of it fails.
  const signedOut = useAccountSignedOut(
    agent,
    account,
    last && !busy && item.state === 'failed' && !item.cut,
  )
  // A turn armed to carry on at the reset keeps its card, also before the limits are read again.
  const armedHere = useArmedTurn(chat, item.id)
  // Whether its files are listed, with what can be done with them.
  const listing = last && !past
  const limit = !!item.limit || atLimit || armedHere
  // A cut turn and one stopped at a limit get a card that says it all (and has Continue): the
  // line under it would say the same again, and only holds Copy and Fork there.
  const card = last && !busy && (!!item.cut || limit)
  const why = whyFailed(item.error)
  // Commit and Create PR only where the chat's folder is a Git repository (read for the last
  // turn's card; a folder without one has nothing to commit to), and Commit only while something
  // in it is uncommitted: read again after a commit in Changes, and once the turn's changes are
  // undone or put back.
  const folder = useContext(ChatFolder)
  const offers = listing && item.files.length > 0
  const repo = useRepo(offers ? folder : null, useCommits(offers) + (undone ? 1 : 0))
  const git = repo?.repo === true && !undone
  // A turn that changed hundreds of files doesn't push its answer and your next message away.
  // An older one's are one line: the chat stays as short as what was said in it.
  const listId = `list:${item.id}`
  const [listed, setListed] = useOpen(listId)
  const allId = `files:${item.id}`
  const [allFiles, setAllFiles] = useOpen(allId)
  const first = item.files.length <= FIRST_FILES + 2 ? item.files.length : FIRST_FILES
  const fileRow = (at: number) => {
    const file = item.files[at]!
    return (
      <FileRow
        key={file.path}
        id={`file:${item.id}:${file.path}`}
        chat={chat}
        turn={[...partsBefore(item), item.id].join('\n')}
        file={file}
        hunks={patches.get(file.path) ?? []}
      />
    )
  }
  const added = item.files.reduce((sum, file) => sum + file.added, 0)
  const removed = item.files.reduce((sum, file) => sum + file.removed, 0)
  const head = (
    <>
      <ChangesIcon size={14} />
      <span className="yl-files__title">{plural(item.files.length, 'file')} changed</span>
      <Counts file={{ added, removed }} />
    </>
  )
  return (
    <>
      {item.files.length > 0 && (
        <section className="yl-files" aria-label="Files changed">
          <div className="yl-files__card">
            {listing ? (
              <div className="yl-files__head">{head}</div>
            ) : (
              <button
                className="yl-files__head"
                aria-expanded={listed}
                onClick={() => setListed(!listed)}
              >
                {head}
                <ChevronIcon className="yl-tl__chev" size={14} />
              </button>
            )}
            <Fold id={listId} open={listing || listed}>
              <LongRows count={first}>{fileRow}</LongRows>
              {first < item.files.length && (
                <Fold id={allId} open={allFiles}>
                  <LongRows count={item.files.length - first}>
                    {(at) => fileRow(first + at)}
                  </LongRows>
                </Fold>
              )}
              {first < item.files.length && !allFiles && (
                <button className="yl-more yl-hov" onClick={() => setAllFiles(true)}>
                  Show all {item.files.length} files
                </button>
              )}
            </Fold>
          </div>
          {listing && (
            <div className="yl-files__tray">
              <button className="yl-set__btn" onClick={onChanges}>
                Review changes
              </button>
              {undo}
              <span className="yl-files__gap" />
              {git && !repo.clean && (
                <button
                  className="yl-set__btn"
                  title={COMMIT_HINT}
                  disabled={busy}
                  onClick={() => onSay(COMMIT)}
                >
                  Commit
                </button>
              )}
              {pr ? (
                <button className="yl-set__btn" onClick={() => openLink(pr.url)}>
                  Pull request #{pr.number}
                  <ExternalIcon size={12} />
                </button>
              ) : (
                git && (
                  <button
                    className="yl-set__btn"
                    data-ink=""
                    title={PULL_REQUEST_HINT}
                    disabled={busy}
                    onClick={() => onSay(PULL_REQUEST)}
                  >
                    Create PR
                  </button>
                )
              )}
            </div>
          )}
        </section>
      )}
      {card && item.cut && <CutCard ms={item.ms} busy={busy} onSay={onSay} />}
      {card && limit && !item.cut && (
        <LimitCard
          chat={chat ?? ''}
          turn={item.id}
          agent={agent}
          account={account}
          setup={setup}
          busy={busy}
          onSay={onSay}
        />
      )}
      {(!card || said || onFork || more) && (
        <p
          className="yl-turn"
          data-state={card ? undefined : item.state}
          data-folded={folded || card || undefined}
          {...on}
        >
          {card || (folded && (item.cut || item.limit)) ? null : item.cut ? (
            workedFor(item)
          ) : limit ? (
            workedFor({ ...item, limit: true })
          ) : item.state === 'failed' ? (
            <>
              <FailedIcon />
              <span className="yl-turn__error">
                {why.said}
                {last && why.next && ` ${why.next}`}
                {why.own && <span className="yl-turn__own">{why.own}</span>}
              </span>
              {signedOut && (
                <button className="yl-set__btn" onClick={() => askSettings('accounts')}>
                  Accounts
                </button>
              )}
              {last && (
                <button className="yl-set__btn" disabled={busy} onClick={onAgain}>
                  Try again
                </button>
              )}
            </>
          ) : folded ? null : (
            workedFor(item)
          )}
          {(said || onFork || more) && (
            <span className="yl-turn__acts">
              {said && <CopyAct text={() => said} hints={near} />}
              {onFork && (
                <Act label="Fork from here" hints={near} onClick={onFork}>
                  <ForkIcon size={14} />
                </Act>
              )}
              {more?.(near)}
            </span>
          )}
          <SaidAt at={item.ended} />
        </p>
      )}
      {checks}
    </>
  )
}

const DECLINES = /^(not now|no|no,? thanks?|later|skip|leave it)\b/i

export function WrapBox({
  chat,
  item,
  onSay,
}: {
  chat: string
  item: Of<'wrap'>
  onSay: (text: string) => void
}) {
  const box = useRef<HTMLElement>(null)
  const [leaving, setLeaving] = useState(false)
  const away = () => {
    const el = box.current
    if (leaving) return
    setLeaving(true)
    if (!el || reducedMotion()) return dismissWrap(chat, item.id)
    el.style.overflow = 'clip'
    el.animate(
      [
        { opacity: 1, scale: 1, translate: '0 0' },
        { opacity: 0, scale: 0.98, translate: '0 4px' },
      ],
      { duration: 180, easing: 'cubic-bezier(0.4, 0, 1, 1)', fill: 'forwards' },
    )
    const fold = el.animate(
      [
        {
          height: `${el.getBoundingClientRect().height}px`,
          marginTop: '0px',
          borderTopWidth: '1px',
          borderBottomWidth: '1px',
        },
        { height: '0px', marginTop: '-14px', borderTopWidth: '0px', borderBottomWidth: '0px' },
      ],
      { duration: 260, delay: 110, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'forwards' },
    )
    fold.onfinish = () => dismissWrap(chat, item.id)
  }
  return (
    <section
      ref={box}
      className="yl-wrap"
      aria-label="Where things stand"
      inert={leaving || undefined}
    >
      <div className="yl-wrap__card">
        <p className="yl-wrap__recap">{item.recap}</p>
        <button className="yl-wrap__close yl-hov" aria-label="Dismiss" onClick={away}>
          <CloseIcon size={14} />
        </button>
      </div>
      {item.ask && (
        <div className="yl-wrap__tray">
          <span className="yl-wrap__ask">{item.ask}</span>
          {(item.replies ?? []).map((reply, i) => (
            <button
              key={reply}
              className="yl-set__btn"
              data-ink={i === 0 ? '' : undefined}
              onClick={() => (DECLINES.test(reply) ? away() : onSay(reply))}
            >
              {reply}
            </button>
          ))}
        </div>
      )}
    </section>
  )
}

/** The chat moved to another account of its agent: the line names it as the chat box does. One
    that is not there any more leaves the words alone. */
function SwitchedAccount({ text, to }: { text: string; to: { agent: string; id: string } }) {
  const { agents } = useAgents()
  const agent = agents.find((one) => one.id === to.agent)
  const account = agent && accountOf(agent, to.id)
  return <p className="yl-note">{account ? `${text} to ${shortNameOf(agent, account)}` : text}</p>
}

export function Notice({ item }: { item: Of<'notice'> }) {
  if (item.account) return <SwitchedAccount text={item.text} to={item.account} />
  const compacted = compactionOf(item)
  if (compacted) return <Compacting chat="" item={compacted} live={false} />
  return (
    <p className="yl-note" data-tone={item.tone}>
      {item.text}
    </p>
  )
}
