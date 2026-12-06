import { useArchiveMotion } from './useArchiveMotion.js'
import { useRowDrag, type RowDrag, type RowDropTarget } from './useRowDrag.js'
import {
  lazy,
  memo,
  Suspense,
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import type {
  Account,
  AccountId,
  ProviderId,
  ResultOf,
  ThreadInboxStatus,
  ThreadLifecycle,
} from '@harness/contracts'
import type { ProviderPool } from '../account-pool.js'
import type { AccountLabel } from '../provider-accounts-state.js'
import {
  IconGitPullRequest as GitPullRequest,
  IconLayoutSidebarLeftCollapse as PanelLeftClose,
} from '@tabler/icons-react'
import {
  IconArchive as Archive,
  IconArrowBackUp as Restore,
  IconCheck as Check,
  IconChevronRight as ChevronRight,
  IconTrash as Trash,
  IconDots as Ellipsis,
  IconFolderOpen as FolderOpen,
  IconFolderPlus as FolderPen,
  IconLayoutColumns as SplitColumns,
  IconLoader2 as LoaderCircle,
  IconMessage as MessageSquare,
  IconPencil as Pencil,
  IconPinned as Pin,
  IconPinnedOff as PinOff,
  IconPlus as Plus,
  IconSearch as Search,
  IconSettings as Settings,
  IconEdit as SquarePen,
  IconUser as UserRound,
} from './sable-icons.js'
import {
  canDropProjectFolders,
  droppedProjectFolderPaths,
  isDesktop,
  revealPath,
  openInFileManagerTitle,
} from '../bridge.js'
import {
  appHapticsSupported,
  performAppHaptic,
  prepareAppHaptics,
  readAppHaptics,
  ResizeHaptics,
  subscribeAppHaptics,
} from '../haptics.js'
import {
  providerDisplayName,
  providerMark,
  sessionSourcePresentation,
} from '../provider-presentation.js'
import { avatarSeedName, type ProfileIdentityPreferences } from '../profile-preferences.js'
import {
  foldedProjectSessions,
  needsYouSessions,
  projectAttention,
  sidebarRail,
  type Attention,
  type NeedsYouEntry,
  type PinnedSession,
} from '../sidebar-order.js'
import {
  DEFAULT_KEYBINDINGS,
  isComposingKey,
  isConfirmEnter,
  shortcutAria,
  type Keybindings,
} from '../shortcuts.js'
import { USAGE_LOW_PERCENT } from '../usage-limits-state.js'
import { GeneratedAvatar } from './GeneratedAvatar.js'
import { AppUpdateNotice } from './AppUpdateNotice.js'
import { TasteCodeMark } from './TasteCodeMark.js'
import { Menu, MenuItem } from './Menu.js'
import type { AccountLimitsState } from './AccountLimits.js'
import type { InboxActions } from './InboxSidebar.js'
import { ProviderIcon } from './ProviderIcon.js'
import { SplitSidebarContext, type SplitSidebar } from './split-view-context.js'
import { activeIndicatorRef } from './active-indicator.js'
import { compactRelativeTime, readSessionClock, subscribeSessionClock } from './session-clock.js'
import { rememberProjectOpen, wasProjectOpen } from './project-open-memory.js'
import '../styles/account-card.css'
import '../styles/rail-motion.css'
import '../styles/sidebar-sable.css'
import { InboxRailSkeleton, SidebarTreeSkeleton } from './SurfaceSkeletons.js'

type AccountLimitsModule = typeof import('./AccountLimits.js')
type AccountLimitsComponent = AccountLimitsModule['AccountLimits']
type LazyAccountLimitsModule = { default: AccountLimitsComponent }
let accountLimitsPromise: Promise<LazyAccountLimitsModule> | undefined
let resolvedAccountLimits: AccountLimitsComponent | undefined
const loadAccountLimits = (): Promise<LazyAccountLimitsModule> =>
  (accountLimitsPromise ??= import('./AccountLimits.js').then(
    (module) => {
      resolvedAccountLimits = module.AccountLimits
      return { default: module.AccountLimits }
    },
    (cause: unknown) => {
      accountLimitsPromise = undefined
      throw cause
    },
  ))
const prepareAccountLimits = () => {
  if (!accountLimitsPromise) void loadAccountLimits().catch(() => undefined)
}
const AccountLimits = lazy(loadAccountLimits)

function AccountLimitsLoading(props: { states: AccountLimitsState[] }) {
  const panel = useRef<HTMLElement>(null)
  const visible = props.states.some((state) =>
    state.status !== 'ready' && state.gaveUp
      ? false
      : state.summary?.limitSource
        ? state.summary.limitSource.status !== 'unavailable'
        : !state.summary || state.summary.limits.length > 0,
  )
  useLayoutEffect(() => panel.current?.focus(), [])
  if (!visible) return null
  return (
    <section
      ref={panel}
      className="account-menu__usage"
      aria-label="Plan limits"
      aria-busy
      tabIndex={0}
    >
      <p className="account-menu__usage-note">Checking plan limits…</p>
    </section>
  )
}

const InboxSidebar = lazy(() =>
  import('./InboxSidebar.js').then((module) => ({ default: module.InboxSidebar })),
)

const SidebarConfirmDialog = lazy(() =>
  import('./SidebarConfirmDialog.js').then((module) => ({
    default: module.SidebarConfirmDialog,
  })),
)

/**
 * The rail. Collapsible, searchable, and everything in it can be renamed.
 *
 * Nothing wraps: titles are arbitrary user text and a list whose rows change
 * height as titles grow is visually unstable.
 */

export type Session = {
  id: string
  title: string
  provider: ProviderId
  agent?: string | undefined
  connectionId?: string | undefined
  /** The provider account the chat is pinned to. Absent means default. */
  accountId?: string | undefined
  /** The earlier chat this one carries on, such as after a plan limit on another account. */
  continuedFrom?: string | undefined
  createdAt: number
  /** Client-observed start of the current status, used for elapsed/relative labels. */
  statusSince?: number | undefined
  status: ThreadInboxStatus
  lifecycle: ThreadLifecycle
  unread: boolean
  pinned?: boolean
  worktreeBranch?: string | undefined
}

export type Project = {
  path: string
  /** User-chosen name. Falls back to the folder name. */
  name?: string
  sessions: Session[]
  pinned?: boolean
  /** A folder the server made for a chat without a project; listed under Chats. */
  chat?: boolean
}

type DropPosition = 'before' | 'after'

/** Narrowest width at which the New chat row and the chat rows stay
 *  roomy — the narrowest rail still looks deliberate, never squeezed. */
const MIN_RAIL_WIDTH = 240
/** Pulling the rail down to half its narrowest width reads as intent to
 *  collapse. A ratio rather than a pixel overshoot, so it keeps meaning the
 *  same thing when MIN_RAIL_WIDTH moves. */
const COLLAPSE_WIDTH = Math.round(MIN_RAIL_WIDTH * 0.5)
/** Mirrors --dur-slow: how long a fold or unfold takes to play out. */
const RAIL_FOLD_MS = 260
/** How far past the rail's own edge still counts as "at the rail" while it is
 *  revealed. Generous on purpose: the pointer travels diagonally toward the
 *  title bar toggle, and clipping that path retracted the rail mid-aim. */
const REVEAL_KEEP_BUFFER = 96
/** Grace before a revealed rail hides. Short, because position alone decides
 *  whether to arm it at all: it never fires while the pointer is still at the
 *  rail, so it no longer has to cover the walk to the toggle. */
const REVEAL_GRACE_MS = 120
/** Mirrors --dur-reveal: how long the retract itself takes. */
const REVEAL_OUT_MS = 160
/** Folding by drag leaves the pointer sitting on the very edge that reveals the
 *  rail, so the release used to flash it straight back out. The reveal is held
 *  off for this long; afterwards a pointer still at the edge reveals it as
 *  usual, which is the behaviour someone parked there would expect. */
const REVEAL_COOLDOWN_MS = 1250
/** Matches the .rail__edge hit strip. */
const REVEAL_EDGE_WIDTH = 6
const MAX_RAIL_WIDTH = 420
/** Below this a rail (an older saved width) keeps a Needs you or Archived row
 *  to its title: the project name beside it would be cut to a few letters. */
const NARROW_RAIL_WIDTH = 220
const INITIAL_PROJECT_RENDER_COUNT = 30
const DEFERRED_PROJECT_RENDER_COUNT = 20
const DEFERRED_PROJECT_RENDER_TIMEOUT_MS = 100
const COLLAPSED_PROJECT_SESSION_COUNT = 5
/** The first "Show more" lists three folds' worth; the next one lists every chat. */
const MORE_PROJECT_SESSION_COUNT = COLLAPSED_PROJECT_SESSION_COUNT * 3
const VIRTUALIZED_PROJECT_SESSION_COUNT = 64
/** A 28px chat row plus the list's 2px row gap. */
const VIRTUAL_SESSION_ROW_HEIGHT = 30
/** Rows assumed in view until the rail has been measured. */
const VIRTUAL_SESSION_VIEWPORT_ROWS = 16
const VIRTUAL_SESSION_OVERSCAN = 6

/** How much of a project's chat list shows: its first rows, three times that, or all. */
type SessionFold = 'folded' | 'more' | 'all'
const projectMenuTrigger = () => (
  <span className="dots">
    <Ellipsis size={16} aria-hidden />
  </span>
)

function SidebarComponent(props: {
  projects: Project[]
  projectsLoading?: boolean | undefined
  activeProjectPath: string | undefined
  activeSessionId: string | undefined
  /** The open chat that stays with the done chats until another chat opens. */
  heldSessionId?: string | undefined
  account: Account | undefined
  profileIdentity?: ProfileIdentityPreferences | undefined
  providerName: string
  keybindings?: Keybindings | undefined
  usageStates?: AccountLimitsState[] | undefined
  /** The sources the card's one figure is taken from; every source by default. */
  usageCardStates?: AccountLimitsState[] | undefined
  /** Names a provider account in the popup's plan limits. */
  accountLabel?: AccountLabel | undefined
  /** The account a new chat with each provider starts on, marked in the plan limits. */
  activeAccount?: ((provider: ProviderId) => AccountId) | undefined
  /** Each provider's accounts as one pool, summed over the top of its accounts. */
  accountPools?: readonly ProviderPool[] | undefined
  /** The account popup shows plan limits; returns the release for when it closes. */
  onShowUsage?: (() => () => void) | undefined
  onRetryUsage?: ((provider: ProviderId, accountId?: AccountId) => void) | undefined
  /** Reads every plan-limit source in the popup again. */
  onRefreshUsage?: (() => void) | undefined
  onConsumeReset?:
    | ((
        provider: ProviderId,
        idempotencyKey: string,
        creditId?: string,
        accountId?: AccountId,
      ) => Promise<ResultOf<'usage.consumeReset'>>)
    | undefined
  mode?: 'classic' | 'inbox'
  inbox?: InboxActions | undefined
  collapsed: boolean
  width: number
  onClose: () => void
  onWidthChange: (width: number) => void
  onAddProject: () => void
  onAddDroppedProjects?: ((paths: string[]) => void) | undefined
  onNewSession: (projectPath?: string, chooseProject?: boolean) => void
  /** Start a chat that belongs to no project; it gets a folder of its own. */
  onNewChatWithoutProject?: (() => void) | undefined
  onSelectSession: (id: string) => void
  /** The chat open in split view beside the active one. */
  besideSessionId?: string | undefined
  /** Opens a chat in split view beside the active one. */
  onOpenSessionBeside?: ((id: string) => void) | undefined
  /** Where a chat row dragged out of the rail can be dropped. Keep it stable. */
  sessionDropTarget?: RowDropTarget | undefined
  onRenameProject: (path: string, name: string) => void
  onRemoveProject: (path: string) => void
  onTogglePin: (path: string) => void
  onRenameSession: (id: string, title: string) => void
  onToggleSessionPin?: (id: string) => void
  onDeleteSession: (id: string) => void
  /** Moves a chat to Archived without deleting it; sending to it later brings it back. */
  onArchiveSession?: ((id: string) => void) | undefined
  onRestoreSession?: ((id: string) => void) | undefined
  /** Reads a failed chat without opening it, which clears it from Needs you. */
  onMarkSessionRead?: ((id: string) => void) | undefined
  onArchiveProject: (sessionIds: string[]) => void
  onReorderProject?: (sourcePath: string, targetPath: string, position: DropPosition) => void
  onReorderSession: (
    projectPath: string,
    sourceId: string,
    targetId: string,
    position: DropPosition,
  ) => void
  onOpenSearch: (projectPath?: string) => void
  pullRequestsActive?: boolean | undefined
  onOpenPullRequests?: (() => void) | undefined
  onOpenSettings: (section?: 'profile') => void
  /** Present only when this build can send feedback. */
  onSendFeedback?: (() => void) | undefined
}) {
  const keybindings = props.keybindings ?? DEFAULT_KEYBINDINGS
  const profileDisplayName = props.profileIdentity?.displayName.trim() || 'Local profile'
  const cardStates = props.usageCardStates ?? props.usageStates
  const usageLimit = useMemo(() => tightestUsageLimit(cardStates), [cardStates])
  const usageRemaining = usageLimit
    ? Math.round(Math.min(100, Math.max(0, 100 - usageLimit.usedPercent)))
    : undefined
  const slotRef = useRef<HTMLDivElement>(null)
  const railRef = useRef<HTMLElement>(null)
  const resizeHandleRef = useRef<HTMLButtonElement>(null)
  const actionsRef = useRef(props)
  useLayoutEffect(() => {
    actionsRef.current = props
  })
  /** Kept out of React state on purpose. Revealing used to reconcile every
   *  project and chat row before the transform could even start. */
  const edgeRevealed = useRef(false)
  /** Set by the resize handle when its release is what collapsed the rail. */
  const foldedByDrag = useRef(false)
  /** True while the edge is being dragged: widening a revealed rail carries the
   *  pointer well clear of it, which must not read as leaving. */
  const resizing = useRef(false)
  /** Running while a just-folded rail refuses to reveal again. */
  const coolDown = useRef<number | undefined>(undefined)
  /** Where the pointer was last seen during that wait. */
  const pointerX = useRef(Number.POSITIVE_INFINITY)
  /** Hiding the reveal only after a grace period lets the pointer travel up to
   *  the title bar toggle without the flyout flickering away underneath it. */
  const revealHide = useRef<number | undefined>(undefined)
  /** Keeps the quick retract transition selected until it finishes. */
  const revealOut = useRef<number | undefined>(undefined)

  const cancelRevealHide = useCallback(() => {
    if (revealHide.current === undefined) return
    clearTimeout(revealHide.current)
    revealHide.current = undefined
  }, [])

  const cancelRevealOut = useCallback(() => {
    if (revealOut.current === undefined) return
    clearTimeout(revealOut.current)
    revealOut.current = undefined
  }, [])

  /** Updates only the two DOM contracts that control the compositor layer.
   *  The sidebar contents do not depend on temporary hover state, so they do
   *  not need a React render when the pointer touches the window edge. */
  const setEdgeReveal = useCallback(
    (revealed: boolean, animateExit = true) => {
      const slot = slotRef.current
      if (!slot) return
      const collapsed = slot.classList.contains('is-collapsed')
      if (revealed && !collapsed) return

      cancelRevealHide()
      cancelRevealOut()
      edgeRevealed.current = revealed
      slot.classList.toggle('is-revealed', revealed)
      railRef.current?.toggleAttribute('inert', collapsed && !revealed)
      if (resizeHandleRef.current) {
        resizeHandleRef.current.hidden = collapsed && !revealed
      }

      if (revealed || !animateExit || !collapsed) {
        slot.classList.remove('is-reveal-out')
        return
      }

      slot.classList.add('is-reveal-out')
      revealOut.current = window.setTimeout(() => {
        revealOut.current = undefined
        slot.classList.remove('is-reveal-out')
      }, REVEAL_OUT_MS)
    },
    [cancelRevealHide, cancelRevealOut],
  )

  const endCooldown = useCallback(() => {
    if (coolDown.current !== undefined) clearTimeout(coolDown.current)
    coolDown.current = undefined
  }, [])

  const startCooldown = useCallback(
    (releaseX: number) => {
      pointerX.current = releaseX
      if (coolDown.current !== undefined) clearTimeout(coolDown.current)
      coolDown.current = window.setTimeout(() => {
        coolDown.current = undefined
        // The wait is over: a pointer still parked at the edge gets its reveal.
        if (pointerX.current <= REVEAL_EDGE_WIDTH) setEdgeReveal(true)
      }, REVEAL_COOLDOWN_MS)
    },
    [setEdgeReveal],
  )

  useEffect(
    () => () => {
      cancelRevealHide()
      cancelRevealOut()
      endCooldown()
    },
    [cancelRevealHide, cancelRevealOut, endCooldown],
  )

  /* Collapsing hands the rail to the absolute flyout, whose translate would
     animate in from no transform at all — the rail appearing at full width
     before sliding away. After a drag fold it is already gone, so that reads
     as it flashing open and shut. This runs on React's commit, before the
     browser paints, which is the only point where suppressing it is reliable;
     the handle cannot do it because the collapsed class does not exist yet. */
  useLayoutEffect(() => {
    const slot = slotRef.current
    const shell = slot?.closest<HTMLElement>('.shell')
    if (props.collapsed && shell) {
      delete shell.dataset['railFoldPreview']
      delete shell.dataset['resizing']
      resizing.current = false
    }
    // Expanding the rail by any other means ends the wait: it only exists to
    // stop a just-folded rail from springing back out.
    if (!props.collapsed) endCooldown()
    if (!props.collapsed || !foldedByDrag.current || !slot) {
      foldedByDrag.current = false
      return
    }
    foldedByDrag.current = false
    if (!shell) return
    // The stored width is restored here, not on release: the collapsed layout
    // is already committed at this point, so the column reads 0 whatever
    // --rail-w says. Written from the handler it landed a moment too early,
    // while the collapsed class was still missing, and the column really was
    // that wide for a frame — the jump right and back that survived every
    // earlier attempt at this.
    shell.dataset['resizing'] = ''
    shell.style.setProperty('--rail-w', `${props.width}px`)
    // Commit the collapsed layout while it still cannot animate.
    void shell.offsetWidth
    const frame = requestAnimationFrame(() => {
      delete shell.dataset['resizing']
    })
    return () => cancelAnimationFrame(frame)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- width is read, not a trigger
  }, [endCooldown, props.collapsed])

  const scheduleRevealHide = useCallback(() => {
    // Never restarted. This is called from every mouse move outside the rail,
    // and re-arming each time meant the grace only elapsed once the pointer
    // came to a complete stop — so a rail left behind while the mouse kept
    // moving stayed open for as long as the movement lasted.
    if (!edgeRevealed.current || revealHide.current !== undefined) return
    revealHide.current = window.setTimeout(() => {
      revealHide.current = undefined
      setEdgeReveal(false)
    }, REVEAL_GRACE_MS)
  }, [setEdgeReveal])

  /* What keeps a revealed rail in place. The slot's own mouse events cannot
     see the title bar above it, and that is exactly where someone aims to pin
     the rail open — so the whole column counts as inside, plus a buffer past
     its edge. Retracting while the user is still travelling toward the toggle
     is what made the reveal feel like it snapped back on its own. */
  useEffect(() => {
    if (!props.collapsed) return
    const onMove = (event: MouseEvent) => {
      if (coolDown.current !== undefined) pointerX.current = event.clientX
      if (!edgeRevealed.current) return
      if (resizing.current || event.clientX <= props.width + REVEAL_KEEP_BUFFER) {
        cancelRevealHide()
      } else {
        scheduleRevealHide()
      }
    }
    // Pointer position decides, and only this listener decides: the slot's own
    // mouseleave used to schedule the hide unconditionally, so travelling up
    // into the title bar armed it — and if the pointer then came to rest, no
    // further move arrived to disarm it and the rail folded away under the
    // toggle the user was about to press.
    window.addEventListener('mousemove', onMove)
    // Leaving the window entirely produces no more moves, so it is its own signal.
    const onLeave = () => scheduleRevealHide()
    document.addEventListener('mouseleave', onLeave)
    return () => {
      window.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseleave', onLeave)
    }
  }, [cancelRevealHide, props.collapsed, props.width, scheduleRevealHide])
  const [scope, setScope] = useState('')
  const [bodyScrolled, setBodyScrolled] = useState(false)
  const inbox = props.mode === 'inbox' && props.inbox !== undefined

  const closeOnNarrowViewport = useCallback(() => {
    if (globalThis.matchMedia?.('(max-width: 700px)').matches) actionsRef.current.onClose()
  }, [])

  const selectSession = useCallback(
    (id: string) => {
      actionsRef.current.onSelectSession(id)
      closeOnNarrowViewport()
    },
    [closeOnNarrowViewport],
  )

  const newSession = useCallback(
    (projectPath?: string, chooseProject?: boolean) => {
      actionsRef.current.onNewSession(projectPath, chooseProject)
      closeOnNarrowViewport()
    },
    [closeOnNarrowViewport],
  )

  const newChatWithoutProject = useCallback(() => {
    actionsRef.current.onNewChatWithoutProject?.()
    closeOnNarrowViewport()
  }, [closeOnNarrowViewport])

  const addProject = useCallback(() => {
    props.onAddProject()
    closeOnNarrowViewport()
  }, [closeOnNarrowViewport, props.onAddProject])

  const openPullRequests = useCallback(() => {
    actionsRef.current.onOpenPullRequests?.()
    closeOnNarrowViewport()
  }, [closeOnNarrowViewport])

  const renameProject = useCallback(
    (path: string, name: string) => actionsRef.current.onRenameProject(path, name),
    [],
  )
  const removeProject = useCallback((path: string) => actionsRef.current.onRemoveProject(path), [])
  const toggleProjectPin = useCallback((path: string) => actionsRef.current.onTogglePin(path), [])
  const renameSession = useCallback(
    (id: string, title: string) => actionsRef.current.onRenameSession(id, title),
    [],
  )
  const toggleSessionPin = useCallback(
    (id: string) => actionsRef.current.onToggleSessionPin?.(id),
    [],
  )
  const markSessionRead = useCallback(
    (id: string) => actionsRef.current.onMarkSessionRead?.(id),
    [],
  )
  const archiveSession = useCallback((id: string) => actionsRef.current.onArchiveSession?.(id), [])
  const restoreSession = useCallback((id: string) => actionsRef.current.onRestoreSession?.(id), [])
  const animateArchive = useArchiveMotion()
  const deleteSession = useCallback(
    (id: string) => {
      animateArchive([id], (ids) => {
        for (const sessionId of ids) actionsRef.current.onDeleteSession(sessionId)
      })
    },
    [animateArchive],
  )
  // Pinned chats and chats without a project are deleted without the archive motion.
  const deleteSessionAtOnce = useCallback(
    (id: string) => actionsRef.current.onDeleteSession(id),
    [],
  )
  const archiveProject = useCallback(
    (sessionIds: string[]) =>
      animateArchive(sessionIds, (ids) => actionsRef.current.onArchiveProject(ids)),
    [animateArchive],
  )
  const reorderSession = useCallback(
    (projectPath: string, sourceId: string, targetId: string, position: DropPosition) =>
      actionsRef.current.onReorderSession(projectPath, sourceId, targetId, position),
    [],
  )

  useEffect(() => {
    if (props.collapsed) return
    // Opening from the temporary reveal must dock in place: the flyout and
    // the grid rail occupy the same pixels, so the column animation is
    // suppressed for a frame — otherwise the rail visibly closed and
    // re-opened on the toggle click.
    const slot = slotRef.current
    const shell = slot?.closest<HTMLElement>('.shell')
    if (edgeRevealed.current && shell) {
      shell.dataset['resizing'] = ''
      requestAnimationFrame(() => requestAnimationFrame(() => delete shell.dataset['resizing']))
    }
    setEdgeReveal(false, false)
  }, [props.collapsed, setEdgeReveal])

  useEffect(() => {
    if (scope && !props.projects.some((project) => project.path === scope)) setScope('')
  }, [props.projects, scope])

  // A status push replaces one project in an otherwise retained tree. Keep
  // every unchanged projection stable so React only reconciles that project.
  const { orderedProjects, pinnedSessions, chatSessions, archivedSessions } = useMemo(
    () => sidebarRail(props.projects, props.heldSessionId),
    [props.projects, props.heldSessionId],
  )
  const needsYou = useMemo(
    () => needsYouSessions(props.projects, props.activeSessionId),
    [props.projects, props.activeSessionId],
  )
  const projectNames = useMemo(
    () => new Map(props.projects.map((project) => [project.path, displayName(project)])),
    [props.projects],
  )
  const [folderDropActive, setFolderDropActive] = useState(false)
  const folderDragDepth = useRef(0)
  const orderedProjectsRef = useRef(orderedProjects)
  orderedProjectsRef.current = orderedProjects
  const railBody = useRef<HTMLDivElement>(null)
  const projectDrag = useRowDrag({
    attribute: 'data-project-path',
    // A project only trades places inside its own group: pinned ones sit
    // together at the top, and a drop across the line would be refused.
    rows: (sourcePath) => {
      const projects = orderedProjectsRef.current
      const pinned = Boolean(projects.find((project) => project.path === sourcePath)?.pinned)
      const group = new Set(
        projects.filter((project) => Boolean(project.pinned) === pinned).map((p) => p.path),
      )
      return Array.from(
        railBody.current?.querySelectorAll<HTMLElement>('[data-project-path]') ?? [],
      ).filter((node) => group.has(node.getAttribute('data-project-path')!))
    },
    onReorder: props.onReorderProject
      ? (source, target, position) =>
          actionsRef.current.onReorderProject?.(source, target, position)
      : undefined,
    ignore: '.menuwrap, .rename',
  })
  // Pinned chats keep their order, but can still be dragged out to the chat area.
  const { dragOut } = useContext(SplitSidebarContext)
  const pinnedList = useRef<HTMLUListElement>(null)
  const pinnedDrag = useRowDrag({
    attribute: 'data-archive-session-id',
    rows: () =>
      Array.from(
        pinnedList.current?.querySelectorAll<HTMLElement>('[data-archive-session-id]') ?? [],
      ),
    onReorder: undefined,
    ignore: '.sess__actions',
    away: dragOut,
  })
  const [projectRenderLimit, setProjectRenderLimit] = useState(INITIAL_PROJECT_RENDER_COUNT)
  const { renderedProjects, renderedProjectCount } = useMemo(() => {
    let count = Math.min(projectRenderLimit, orderedProjects.length)
    if (count < orderedProjects.length && props.activeProjectPath) {
      const activeIndex = orderedProjects.findIndex(
        (project) => project.path === props.activeProjectPath,
      )
      if (activeIndex >= count) count = activeIndex + 1
    }
    return {
      renderedProjectCount: count,
      renderedProjects:
        count === orderedProjects.length ? orderedProjects : orderedProjects.slice(0, count),
    }
  }, [orderedProjects, projectRenderLimit, props.activeProjectPath])

  useEffect(() => {
    if (inbox || renderedProjectCount >= orderedProjects.length) return

    // Thirty collapsed rows already cover a normal rail viewport. Mount the
    // remaining dormant rows in short idle batches instead of making a large
    // project catalog consume the first frame. The active project bypasses
    // the limit above, so restoring a deep selection never waits for idle.
    const revealNextProjects = () => {
      setProjectRenderLimit((current) =>
        Math.min(
          orderedProjects.length,
          Math.max(current, renderedProjectCount) + DEFERRED_PROJECT_RENDER_COUNT,
        ),
      )
    }
    if (typeof window.requestIdleCallback === 'function') {
      const idle = window.requestIdleCallback(revealNextProjects, {
        timeout: DEFERRED_PROJECT_RENDER_TIMEOUT_MS,
      })
      return () => window.cancelIdleCallback(idle)
    }

    const timeout = window.setTimeout(revealNextProjects, 0)
    return () => window.clearTimeout(timeout)
  }, [inbox, orderedProjects.length, renderedProjectCount])

  const folderDropEnabled = canDropProjectFolders && props.onAddDroppedProjects !== undefined
  const hasDroppedFiles = (event: DragEvent<HTMLElement>) =>
    Array.from(event.dataTransfer.types ?? []).includes('Files')

  const showFolderDropTarget = (event: DragEvent<HTMLElement>) => {
    if (!folderDropEnabled || !hasDroppedFiles(event)) return
    event.preventDefault()
    folderDragDepth.current += 1
    if (folderDragDepth.current === 1) setFolderDropActive(true)
  }

  const hideFolderDropTarget = (event: DragEvent<HTMLElement>) => {
    if (!folderDropEnabled || !hasDroppedFiles(event)) return
    folderDragDepth.current = Math.max(0, folderDragDepth.current - 1)
    if (folderDragDepth.current === 0) setFolderDropActive(false)
  }

  const addDroppedProjects = (event: DragEvent<HTMLElement>) => {
    if (!folderDropEnabled || !hasDroppedFiles(event)) return
    event.preventDefault()
    folderDragDepth.current = 0
    setFolderDropActive(false)
    event.dataTransfer.dropEffect = 'copy'
    void droppedProjectFolderPaths(event.dataTransfer.files).then((paths) => {
      if (paths.length > 0) props.onAddDroppedProjects?.(paths)
    })
  }

  return (
    <div
      ref={slotRef}
      className={`rail-slot ${props.collapsed ? 'is-collapsed' : ''}`}
      onMouseEnter={cancelRevealHide}
    >
      {props.collapsed ? (
        <div
          className="rail__edge"
          aria-hidden
          onMouseEnter={() => {
            // A rail just folded by dragging stays folded, even though the
            // pointer is still resting on this strip.
            if (coolDown.current !== undefined) return
            setEdgeReveal(true)
          }}
        />
      ) : null}

      {!props.collapsed ? (
        <button
          type="button"
          className="rail__backdrop"
          aria-label="Close sidebar"
          tabIndex={-1}
          onPointerDown={props.onClose}
        />
      ) : null}

      <nav
        ref={railRef}
        className={`rail${folderDropActive ? ' is-folder-drop-target' : ''}`}
        inert={props.collapsed ? true : undefined}
        onDragEnter={showFolderDropTarget}
        onDragOver={(event) => {
          if (!folderDropEnabled || !hasDroppedFiles(event)) return
          event.preventDefault()
          event.dataTransfer.dropEffect = 'copy'
        }}
        onDragLeave={hideFolderDropTarget}
        onDrop={addDroppedProjects}
      >
        {folderDropActive ? (
          <div className="rail__folder-drop" role="status">
            <FolderOpen size={18} aria-hidden />
            <span>Drop folders to add projects</span>
          </div>
        ) : null}
        {inbox ? (
          <Suspense
            fallback={<InboxRailSkeleton pullRequests={Boolean(props.onOpenPullRequests)} />}
          >
            <InboxSidebar
              projects={props.projects}
              loading={props.projectsLoading}
              scope={scope}
              activeProjectPath={props.activeProjectPath}
              activeSessionId={props.activeSessionId}
              actions={props.inbox!}
              onScopeChange={setScope}
              onAddProject={addProject}
              onNewSession={newSession}
              onSelectSession={selectSession}
              onRenameSession={renameSession}
              onToggleSessionPin={toggleSessionPin}
              onArchiveSession={deleteSession}
              onArchiveSessions={archiveProject}
              pullRequestsActive={props.pullRequestsActive}
              onOpenPullRequests={props.onOpenPullRequests ? openPullRequests : undefined}
            />
          </Suspense>
        ) : (
          <>
            <div className={`rail__actions${bodyScrolled ? ' is-scrolled' : ''}`}>
              {/* Sable's brand row: the mark and the name, above the actions. */}
              <div className="rail__brand">
                <TasteCodeMark className="rail__brand-mark" size={18} />
                <span className="rail__wordmark">TasteCode</span>
              </div>
              {/* One row as in Sable: the new chat, then the tools at its end. */}
              <div className="rail__row">
                <button
                  className="navitem rail__new-chat"
                  aria-keyshortcuts={shortcutAria(keybindings.newChat)}
                  onClick={() => {
                    // From a chat without a project, the next one has none either.
                    const project =
                      props.projects.find(
                        (candidate) => candidate.path === props.activeProjectPath,
                      ) ?? props.projects.find((candidate) => !candidate.chat)
                    if (project) newSession(project.path)
                    else if (props.projects.length > 0 && props.onNewChatWithoutProject)
                      newChatWithoutProject()
                    else {
                      props.onAddProject()
                      closeOnNarrowViewport()
                    }
                  }}
                >
                  <span className="rail__new-icon">
                    <Plus size={15} aria-hidden />
                  </span>
                  <span>New chat</span>
                </button>
                <button
                  type="button"
                  className="rail__search"
                  onClick={() => props.onOpenSearch()}
                  aria-label="Search chats"
                  title="Search chats"
                  aria-keyshortcuts={shortcutAria(keybindings.searchSessions)}
                >
                  <Search size={15} aria-hidden />
                </button>
                {props.onOpenPullRequests ? (
                  <button
                    type="button"
                    className={`rail__tool rail__pull-requests${props.pullRequestsActive ? ' is-active' : ''}`}
                    aria-label="Pull requests"
                    title="Pull requests"
                    aria-current={props.pullRequestsActive ? 'page' : undefined}
                    aria-keyshortcuts={shortcutAria(keybindings.openPullRequests)}
                    onClick={openPullRequests}
                  >
                    <GitPullRequest size={15} aria-hidden />
                  </button>
                ) : null}
                <button
                  type="button"
                  className="rail__tool rail__new-project"
                  aria-label="New project"
                  title="New project"
                  aria-keyshortcuts={shortcutAria(keybindings.newProject)}
                  onClick={() => {
                    props.onAddProject()
                    closeOnNarrowViewport()
                  }}
                >
                  <FolderPen size={15} aria-hidden />
                </button>
              </div>
            </div>

            <div
              ref={railBody}
              className="rail__body"
              data-narrow={props.width < NARROW_RAIL_WIDTH ? '' : undefined}
              onScroll={(event) => setBodyScrolled(event.currentTarget.scrollTop > 0)}
              onClickCapture={projectDrag.onClickCapture}
            >
              {needsYou.length > 0 ? (
                <NeedsYouBand
                  entries={needsYou}
                  projectNames={projectNames}
                  onSelectSession={selectSession}
                  onMarkSessionRead={props.onMarkSessionRead ? markSessionRead : undefined}
                />
              ) : null}
              {pinnedSessions.length > 0 ? (
                <>
                  <div className="section section--group">
                    <span className="section__icon" aria-hidden>
                      <Pin size={15} />
                    </span>
                    <span className="section__name">Pinned</span>
                  </div>
                  <ul
                    ref={pinnedList}
                    className="proj__sessions pinned-sessions"
                    onClickCapture={pinnedDrag.onClickCapture}
                  >
                    {pinnedSessions.map(({ projectPath, session }) => (
                      <StandaloneSessionRow
                        key={session.id}
                        session={session}
                        projectPath={projectPath}
                        active={session.id === props.activeSessionId}
                        onSelectSession={selectSession}
                        onRenameSession={renameSession}
                        onDeleteSession={deleteSessionAtOnce}
                        onToggleSessionPin={toggleSessionPin}
                        drag={dragOut ? pinnedDrag : undefined}
                      />
                    ))}
                  </ul>
                </>
              ) : null}
              {orderedProjects.length === 0 ? (
                props.projectsLoading ? (
                  <SidebarTreeSkeleton />
                ) : (
                  <p className="rail__hint">Nothing here yet.</p>
                )
              ) : (
                renderedProjects.map((project) => (
                  <ProjectRow
                    key={project.path}
                    project={project}
                    activeSessionId={
                      project.path === props.activeProjectPath ? props.activeSessionId : undefined
                    }
                    active={project.path === props.activeProjectPath}
                    drag={props.onReorderProject ? projectDrag : undefined}
                    onNewSession={newSession}
                    onSelectSession={selectSession}
                    onRenameProject={renameProject}
                    onRemoveProject={removeProject}
                    onTogglePin={toggleProjectPin}
                    onRenameSession={renameSession}
                    onToggleSessionPin={props.onToggleSessionPin ? toggleSessionPin : undefined}
                    onDeleteSession={deleteSession}
                    onArchiveSession={props.onArchiveSession ? archiveSession : undefined}
                    onArchiveProject={archiveProject}
                    onReorderSession={reorderSession}
                  />
                ))
              )}
              {chatSessions.length > 0 ? (
                <>
                  <div className="section section--row section--group">
                    <span className="section__icon" aria-hidden>
                      <MessageSquare size={15} />
                    </span>
                    <span className="section__name">Chats</span>
                    {props.onNewChatWithoutProject ? (
                      <button
                        type="button"
                        className="section__add"
                        aria-label="New chat without a project"
                        title="New chat without a project"
                        onClick={newChatWithoutProject}
                      >
                        <Plus size={14} aria-hidden />
                      </button>
                    ) : null}
                  </div>
                  <ul className="proj__sessions pinned-sessions">
                    {chatSessions.map(({ projectPath, session }) => (
                      <StandaloneSessionRow
                        key={session.id}
                        session={session}
                        projectPath={projectPath}
                        active={session.id === props.activeSessionId}
                        onSelectSession={selectSession}
                        onRenameSession={renameSession}
                        onDeleteSession={deleteSessionAtOnce}
                        onToggleSessionPin={toggleSessionPin}
                        drag={undefined}
                      />
                    ))}
                  </ul>
                </>
              ) : null}
              {archivedSessions.length > 0 ? (
                <ArchivedSection
                  entries={archivedSessions}
                  projectNames={projectNames}
                  activeSessionId={props.activeSessionId}
                  onSelectSession={selectSession}
                  onRestoreSession={props.onRestoreSession ? restoreSession : undefined}
                  onDeleteSession={deleteSession}
                />
              ) : null}
            </div>
          </>
        )}

        <div className="rail__foot">
          <div className="account-card">
            <Menu
              drop="up"
              gap={8}
              label="Account"
              onTriggerIntent={props.usageStates ? prepareAccountLimits : undefined}
              triggerClassName="account-card__trigger"
              panelClassName="menu--compact menu--settings menu--account"
              panelRole="dialog"
              panelLabel="Account and plan limits"
              trigger={() => (
                // Sable's account row: the agent's mark, the name, then a short
                // meter and its figure. Without a known limit the profile's own
                // picture or seal takes the mark's place.
                <span className="account">
                  {usageLimit && usageRemaining !== undefined ? (
                    <span className="account__mark">
                      <ProviderIcon
                        className="account__usage-mark"
                        mark={providerMark(usageLimit.provider)}
                        size={12}
                      />
                    </span>
                  ) : (
                    <span className="account__avatar">
                      {props.profileIdentity?.avatarDataUrl ? (
                        <img src={props.profileIdentity.avatarDataUrl} alt="" />
                      ) : (
                        <GeneratedAvatar name={avatarSeedName(props.profileIdentity)} />
                      )}
                    </span>
                  )}
                  <span className="account__name">{profileDisplayName}</span>
                  {usageLimit && usageRemaining !== undefined ? (
                    <span
                      className="account__usage"
                      title={[
                        providerDisplayName(usageLimit.provider),
                        usageLimit.label,
                        `${usageRemaining}% left`,
                        ...(usageLimit.unknown.length > 0
                          ? [unknownLimitsLabel(usageLimit.unknown)]
                          : []),
                      ].join(' · ')}
                    >
                      <span
                        className="account__meter"
                        data-low={usageRemaining <= USAGE_LOW_PERCENT ? '' : undefined}
                        aria-hidden
                      >
                        <span style={{ transform: `scaleX(${usageRemaining / 100})` }} />
                      </span>
                      <span className="account__usage-value">{usageRemaining}% left</span>
                      {usageLimit.unknown.length > 0 ? (
                        <span className="account__usage-unknown" aria-hidden />
                      ) : null}
                    </span>
                  ) : null}
                </span>
              )}
            >
              {(close) => {
                const RenderedAccountLimits = resolvedAccountLimits ?? AccountLimits
                return (
                  <>
                    {props.usageStates ? (
                      <Suspense fallback={<AccountLimitsLoading states={props.usageStates} />}>
                        <RenderedAccountLimits
                          states={props.usageStates}
                          accountLabel={props.accountLabel}
                          activeAccount={props.activeAccount}
                          pools={props.accountPools}
                          onShow={props.onShowUsage}
                          onRetry={props.onRetryUsage ?? noop}
                          onRefresh={props.onRefreshUsage}
                          onConsumeReset={props.onConsumeReset}
                        />
                      </Suspense>
                    ) : null}
                    <div className="account-menu__actions">
                      <button
                        type="button"
                        className="menu__item"
                        onClick={() => {
                          props.onOpenSettings('profile')
                          closeOnNarrowViewport()
                          close()
                        }}
                      >
                        <DialogAction
                          icon={<UserRound size={14} aria-hidden />}
                          title="Edit profile"
                        />
                      </button>
                      {props.onSendFeedback ? (
                        <button
                          type="button"
                          className="menu__item"
                          onClick={() => {
                            props.onSendFeedback?.()
                            closeOnNarrowViewport()
                            close()
                          }}
                        >
                          <DialogAction
                            icon={<MessageSquare size={14} aria-hidden />}
                            title="Send feedback"
                          />
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="menu__item"
                        aria-keyshortcuts={shortcutAria(keybindings.settings)}
                        onClick={() => {
                          props.onOpenSettings()
                          closeOnNarrowViewport()
                          close()
                        }}
                      >
                        <DialogAction icon={<Settings size={14} aria-hidden />} title="Settings" />
                      </button>
                    </div>
                  </>
                )
              }}
            </Menu>
            <button
              type="button"
              className="account-card__settings"
              aria-label="Settings"
              title="Settings"
              aria-keyshortcuts={shortcutAria(keybindings.settings)}
              onClick={() => {
                props.onOpenSettings()
                closeOnNarrowViewport()
              }}
            >
              <Settings size={16} aria-hidden />
            </button>
          </div>
          {isDesktop ? <AppUpdateNotice /> : null}
        </div>
      </nav>
      <RailResizeHandle
        buttonRef={resizeHandleRef}
        hidden={props.collapsed}
        width={props.width}
        /* A revealed rail is already collapsed, so there is nothing to fold:
           the drag only resizes it, and the new width is what the next
           reveal and the next expand come back at. */
        foldable={!props.collapsed}
        onWidthChange={props.onWidthChange}
        onResizingChange={(active) => {
          resizing.current = active
          if (active) cancelRevealHide()
        }}
        onCollapse={(releaseX) => {
          foldedByDrag.current = true
          startCooldown(releaseX)
          props.onClose()
        }}
      />
    </div>
  )
}

function RailResizeHandle(props: {
  buttonRef: RefObject<HTMLButtonElement | null>
  hidden: boolean
  width: number
  /** False on a revealed rail: it is already collapsed, so the drag only sizes it. */
  foldable: boolean
  onWidthChange: (width: number) => void
  onResizingChange: (active: boolean) => void
  onCollapse: (releaseX: number) => void
}) {
  const hapticsPreference = useSyncExternalStore(
    subscribeAppHaptics,
    readAppHaptics,
    readAppHaptics,
  )
  const hapticsEnabled = appHapticsSupported() && hapticsPreference
  const drag = useRef<
    | {
        startX: number
        width: number
        current: number
        folded: boolean
        haptics: ResizeHaptics | undefined
      }
    | undefined
  >(undefined)

  /** Set while a fold or unfold is playing out, so tracking does not cut the
   *  animation off mid-flight on the next mouse move. */
  const settling = useRef<number | undefined>(undefined)
  useEffect(
    () => () => {
      if (settling.current !== undefined) clearTimeout(settling.current)
    },
    [],
  )

  const preview = (target: HTMLElement, width: number) => {
    target.closest<HTMLElement>('.shell')?.style.setProperty('--rail-w', `${width}px`)
  }

  const previewFold = (target: HTMLElement, folded: boolean) => {
    const shell = target.closest<HTMLElement>('.shell')
    if (!shell) return
    if (folded) shell.dataset['railFoldPreview'] = ''
    else delete shell.dataset['railFoldPreview']
  }

  /* The grid-column transition is for collapse and expand; while a pointer is
     dragging it made the rail rubber-band behind the cursor. */
  const setResizing = (target: HTMLElement, active: boolean) => {
    const shell = target.closest<HTMLElement>('.shell')
    if (!shell) return
    if (active) {
      shell.dataset['resizing'] = ''
      return
    }
    delete shell.dataset['resizing']
    // Re-enabling the transition and changing the width inside one event can
    // collapse into a single style recalculation that starts no animation —
    // which is why unfolding mid-drag used to jump. Reading a layout value
    // commits the transition-less state first, so the change animates.
    void shell.offsetWidth
  }

  const holdTransition = () => {
    if (settling.current !== undefined) clearTimeout(settling.current)
    settling.current = window.setTimeout(() => {
      settling.current = undefined
    }, RAIL_FOLD_MS)
  }

  const cancelResize = (event: PointerEvent<HTMLButtonElement>) => {
    const current = drag.current
    if (!current) return
    const target = event.currentTarget
    drag.current = undefined
    if (target.hasPointerCapture?.(event.pointerId)) {
      target.releasePointerCapture?.(event.pointerId)
    }
    previewFold(target, false)
    // Restore the last real width before handing input back to the titlebar or
    // the rest of the window.
    preview(target, current.current)
    setResizing(target, false)
    props.onResizingChange(false)
    props.onWidthChange(current.current)
  }

  const resizeWithKeyboard = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    if (event.key === 'ArrowLeft' && props.width <= MIN_RAIL_WIDTH) {
      props.onCollapse(Number.POSITIVE_INFINITY)
      return
    }
    props.onWidthChange(clampRailWidth(props.width + (event.key === 'ArrowLeft' ? -8 : 8)))
  }

  return (
    <button
      ref={props.buttonRef}
      type="button"
      hidden={props.hidden}
      className="rail__resize"
      role="separator"
      aria-label="Resize sidebar"
      aria-orientation="vertical"
      aria-valuemin={MIN_RAIL_WIDTH}
      aria-valuemax={MAX_RAIL_WIDTH}
      aria-valuenow={props.width}
      onKeyDown={resizeWithKeyboard}
      onPointerEnter={() => {
        if (hapticsEnabled) prepareAppHaptics()
      }}
      onPointerDown={(event: PointerEvent<HTMLButtonElement>) => {
        if (hapticsEnabled) prepareAppHaptics()
        previewFold(event.currentTarget, false)
        event.currentTarget.setPointerCapture?.(event.pointerId)
        setResizing(event.currentTarget, true)
        props.onResizingChange(true)
        drag.current = {
          startX: event.clientX,
          width: props.width,
          current: props.width,
          folded: false,
          haptics: hapticsEnabled
            ? new ResizeHaptics({
                startValue: props.width,
                startTime: event.timeStamp,
                minValue: MIN_RAIL_WIDTH,
                maxValue: MAX_RAIL_WIDTH,
              })
            : undefined,
        }
      }}
      onPointerMove={(event: PointerEvent<HTMLButtonElement>) => {
        if (!drag.current) return
        const raw = drag.current.width + event.clientX - drag.current.startX
        // Well past the stop the rail folds shut as a preview — the drag stays
        // alive, so pulling back right unfolds it again. Only releasing while
        // folded makes the collapse real. Both the fold and the unfold run
        // with the transition on; ordinary tracking keeps it off.
        const folded = props.foldable && raw <= COLLAPSE_WIDTH
        const next = clampRailWidth(raw)
        const tracking = !folded && settling.current === undefined && next !== drag.current.current
        const feedback = drag.current.haptics?.sample({
          rawValue: raw,
          value: next,
          tracking,
          time: event.timeStamp,
        })
        const foldChanged = folded !== drag.current.folded
        if (foldChanged) performAppHaptic('generic')
        else if (feedback) performAppHaptic(feedback)
        if (foldChanged) {
          drag.current.folded = folded
          if (!folded) {
            drag.current.current = next
          }
          setResizing(event.currentTarget, false)
          holdTransition()
          previewFold(event.currentTarget, folded)
          if (!folded) preview(event.currentTarget, drag.current.current)
          return
        }
        if (folded) return
        // Straight after a fold or unfold the transition stays on, so the rail
        // eases into the cursor rather than snapping out of a half-played
        // animation. Once it has settled, tracking is 1:1 again.
        if (settling.current === undefined) setResizing(event.currentTarget, true)
        drag.current.current = next
        preview(event.currentTarget, next)
      }}
      onPointerUp={(event: PointerEvent<HTMLButtonElement>) => {
        if (!drag.current) return
        const target = event.currentTarget
        const { current: width, folded } = drag.current
        drag.current = undefined
        target.releasePointerCapture?.(event.pointerId)
        props.onResizingChange(false)
        if (folded) {
          // The rail stays at the folded width here. Restoring the stored one
          // is the Sidebar's job on the commit that adds the collapsed class,
          // where the column reads 0 regardless; doing it now would widen the
          // column for real, because that class does not exist yet.
          // Suppression stays on and is cleared there too: this handle is
          // unmounted by then and could not do it itself.
          setResizing(target, true)
          props.onCollapse(event.clientX)
          return
        }
        setResizing(target, false)
        props.onWidthChange(width)
      }}
      onPointerCancel={cancelResize}
      onLostPointerCapture={cancelResize}
    />
  )
}

function clampRailWidth(width: number): number {
  return Math.min(MAX_RAIL_WIDTH, Math.max(MIN_RAIL_WIDTH, Math.round(width)))
}

const ProjectRow = memo(function ProjectRow(props: {
  project: Project
  activeSessionId: string | undefined
  active: boolean
  drag: RowDrag | undefined
  onNewSession: (path: string) => void
  onSelectSession: (id: string) => void
  onRenameProject: (path: string, name: string) => void
  onRemoveProject: (path: string) => void
  onTogglePin: (path: string) => void
  onRenameSession: (id: string, title: string) => void
  onToggleSessionPin: ((id: string) => void) | undefined
  onDeleteSession: (id: string) => void
  onArchiveSession: ((id: string) => void) | undefined
  onArchiveProject: (sessionIds: string[]) => void
  onReorderSession: (
    projectPath: string,
    sourceId: string,
    targetId: string,
    position: DropPosition,
  ) => void
}) {
  const count = props.project.sessions.length
  const projectPath = props.project.path
  const attention = useMemo(() => projectAttention(props.project), [props.project])
  const [initiallyOpen] = useState(() => props.active || wasProjectOpen(projectPath))
  const [open, setOpen] = useState(initiallyOpen)
  const [sessionsMounted, setSessionsMounted] = useState(initiallyOpen)
  const [sessionFold, setSessionFold] = useState<SessionFold>('folded')
  const [actionsReady, setActionsReady] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [confirming, setConfirming] = useState<'archive' | 'remove'>()
  const contextMenuTarget = useRef<HTMLButtonElement>(null)
  const finishRename = useRenameFocusReturn(renaming, setRenaming, contextMenuTarget)
  const previousCount = useRef(count)
  const openRef = useRef(initiallyOpen)
  const sessionUnmountTimer = useRef<number | undefined>(undefined)
  const expanded = open
  const folded = expanded ? undefined : attention

  const cancelSessionUnmount = useCallback(() => {
    if (sessionUnmountTimer.current === undefined) return
    window.clearTimeout(sessionUnmountTimer.current)
    sessionUnmountTimer.current = undefined
  }, [])

  const finishSessionUnmount = useCallback(() => {
    cancelSessionUnmount()
    setSessionsMounted(false)
  }, [cancelSessionUnmount])

  const setProjectOpen = useCallback(
    (next: boolean) => {
      if (next === openRef.current) return
      openRef.current = next
      rememberProjectOpen(projectPath, next)
      cancelSessionUnmount()
      if (next) {
        setSessionsMounted(true)
        setOpen(true)
        return
      }
      setOpen(false)
      sessionUnmountTimer.current = window.setTimeout(finishSessionUnmount, RAIL_FOLD_MS)
    },
    [cancelSessionUnmount, finishSessionUnmount, projectPath],
  )

  useEffect(() => {
    if (previousCount.current === 0 && count > 0) setProjectOpen(true)
    previousCount.current = count
  }, [count, setProjectOpen])

  // Reveal the active project without closing projects the user already opened.
  // Run before paint so a delayed mount effect cannot undo a manual toggle.
  useLayoutEffect(() => {
    if (props.active) setProjectOpen(true)
  }, [props.active, setProjectOpen])

  useEffect(() => cancelSessionUnmount, [cancelSessionUnmount])

  return (
    <section
      className={`proj${props.drag ? ' is-reorderable' : ''}`}
      data-open={expanded}
      data-project-path={props.project.path}
    >
      <div
        className="proj__head"
        onMouseEnter={() => setActionsReady(true)}
        onFocusCapture={() => setActionsReady(true)}
        onContextMenuCapture={() => setActionsReady(true)}
        onPointerDown={
          props.drag ? (event) => props.drag?.onPointerDown(props.project.path, event) : undefined
        }
        onPointerMove={props.drag?.onPointerMove}
        onPointerUp={props.drag?.onPointerUp}
        onPointerCancel={props.drag?.onPointerCancel}
        onLostPointerCapture={props.drag?.onLostPointerCapture}
      >
        {renaming ? (
          <InlineRename
            value={displayName(props.project)}
            ariaLabel={`Rename ${displayName(props.project)}`}
            onCommit={(name, fromKeyboard) => {
              props.onRenameProject(props.project.path, name)
              finishRename(fromKeyboard)
            }}
            onCancel={finishRename}
          />
        ) : (
          <>
            <button
              ref={contextMenuTarget}
              className="proj__toggle"
              onClick={() => {
                if (count === 0) {
                  setProjectOpen(!expanded)
                  return
                }
                if (expanded) setSessionFold('folded')
                setProjectOpen(!expanded)
              }}
              aria-expanded={expanded}
              aria-label={
                folded
                  ? `${displayName(props.project)}, ${folded.count} ${folded.count === 1 ? 'needs' : 'need'} you`
                  : undefined
              }
              title={props.project.path}
            >
              <span className="proj__mark" aria-hidden />
              <span className="proj__name">{displayName(props.project)}</span>
              {/* A folded project still says when something inside needs the user;
                  otherwise it says how many chats it holds, as Sable's folders do. */}
              {folded ? (
                <span className="proj__attention" data-attention={folded.attention} aria-hidden>
                  <span className={`sess__status-dot ${attentionTone(folded.attention)}`} />
                  {folded.count}
                </span>
              ) : !expanded && count > 0 ? (
                <span className="proj__count" aria-hidden>
                  {count}
                </span>
              ) : null}
            </button>

            <Menu
              drop="down"
              align="right"
              label="Project options"
              panelClassName="menu--sidebar"
              contextMenuTargetRef={contextMenuTarget}
              {...(actionsReady
                ? { trigger: projectMenuTrigger }
                : { contextMenuOnly: true as const })}
            >
              {(close) => (
                <>
                  <MenuItem
                    title={props.project.pinned ? 'Unpin' : 'Pin to top'}
                    icon={
                      props.project.pinned ? (
                        <PinOff size={14} aria-hidden />
                      ) : (
                        <Pin size={14} aria-hidden />
                      )
                    }
                    onClick={() => {
                      props.onTogglePin(props.project.path)
                      close()
                    }}
                  />
                  {isDesktop ? (
                    <MenuItem
                      title={openInFileManagerTitle()}
                      icon={<FolderOpen size={14} aria-hidden />}
                      onClick={() => {
                        void revealPath(props.project.path)
                        close()
                      }}
                    />
                  ) : null}
                  <MenuItem
                    title="Edit name"
                    icon={<Pencil size={14} aria-hidden />}
                    onClick={() => {
                      setRenaming(true)
                      close()
                    }}
                  />
                  <MenuItem
                    title="Delete chats"
                    disabled={props.project.sessions.some((session) =>
                      session.id.startsWith('pending:'),
                    )}
                    icon={<Trash size={14} aria-hidden />}
                    onClick={() => {
                      setConfirming('archive')
                      close()
                    }}
                  />
                  <MenuItem
                    title="Remove from sidebar"
                    icon={<PanelLeftClose size={14} aria-hidden />}
                    className="menu__item--danger"
                    onClick={() => {
                      setConfirming('remove')
                      close()
                    }}
                  />
                </>
              )}
            </Menu>

            <button
              className="icon-btn"
              onClick={() => props.onNewSession(props.project.path)}
              title="New chat here"
            >
              {actionsReady ? <SquarePen size={15} aria-hidden /> : null}
            </button>
          </>
        )}
      </div>

      {confirming ? (
        <Suspense fallback={null}>
          <SidebarConfirmDialog
            {...(confirming === 'archive'
              ? deleteChatsCopy(props.project)
              : removeProjectCopy(props.project))}
            path={props.project.path}
            onConfirm={() => {
              if (confirming === 'archive') {
                props.onArchiveProject(props.project.sessions.map((session) => session.id))
              } else {
                props.onRemoveProject(props.project.path)
              }
              setConfirming(undefined)
            }}
            onClose={() => setConfirming(undefined)}
          />
        </Suspense>
      ) : null}

      {/* Height comes from grid-template-rows in CSS, so the animation covers
          the drawer's real height. The old per-row cap was double the actual
          row height, which spent half the duration moving nothing — the main
          reason the sidebar read as sluggish. */}
      <div
        className="proj__drawer"
        data-open={expanded}
        aria-hidden={!expanded}
        onTransitionEnd={(event) => {
          if (
            event.target === event.currentTarget &&
            event.propertyName === 'grid-template-rows' &&
            !expanded
          ) {
            finishSessionUnmount()
          }
        }}
      >
        {sessionsMounted ? (
          <ProjectSessions
            project={props.project}
            activeSessionId={props.activeSessionId}
            fold={sessionFold}
            onFoldChange={setSessionFold}
            onSelectSession={props.onSelectSession}
            onRenameSession={props.onRenameSession}
            onDeleteSession={props.onDeleteSession}
            onArchiveSession={props.onArchiveSession}
            onToggleSessionPin={props.onToggleSessionPin}
            onReorderSession={props.onReorderSession}
          />
        ) : null}
      </div>
    </section>
  )
})

const ProjectSessions = memo(function ProjectSessions(props: {
  project: Project
  activeSessionId: string | undefined
  fold: SessionFold
  onFoldChange: (fold: SessionFold) => void
  onSelectSession: (id: string) => void
  onRenameSession: (id: string, title: string) => void
  onToggleSessionPin: ((id: string) => void) | undefined
  onDeleteSession: (id: string) => void
  onArchiveSession: ((id: string) => void) | undefined
  onReorderSession: (
    projectPath: string,
    sourceId: string,
    targetId: string,
    position: DropPosition,
  ) => void
}) {
  const count = props.project.sessions.length
  const virtualSessionList = useRef<HTMLUListElement>(null)
  const { dragOut } = useContext(SplitSidebarContext)
  const sessionDrag = useRowDrag({
    attribute: 'data-archive-session-id',
    rows: () =>
      Array.from(
        virtualSessionList.current?.querySelectorAll<HTMLElement>('[data-archive-session-id]') ??
          [],
      ),
    onReorder: (sourceId, targetId, position) =>
      props.onReorderSession(props.project.path, sourceId, targetId, position),
    ignore: '.sess__actions',
    away: dragOut,
  })
  // Folded, a project still lists every chat with news, which take its first rows.
  const listedSessions = useMemo(
    () =>
      props.fold === 'all'
        ? props.project.sessions
        : foldedProjectSessions(
            props.project.sessions,
            props.activeSessionId,
            props.fold === 'more' ? MORE_PROJECT_SESSION_COUNT : COLLAPSED_PROJECT_SESSION_COUNT,
          ),
    [props.activeSessionId, props.fold, props.project.sessions],
  )
  const listedCount = listedSessions.length
  const hiddenCount = count - listedCount
  const nextFold: SessionFold | undefined =
    hiddenCount > 0
      ? props.fold === 'folded'
        ? 'more'
        : 'all'
      : props.fold === 'folded'
        ? undefined
        : 'folded'
  const virtualized = listedCount > VIRTUALIZED_PROJECT_SESSION_COUNT
  const [virtualRange, setVirtualRange] = useState(() =>
    virtualSessionRange(0, VIRTUAL_SESSION_VIEWPORT_ROWS * VIRTUAL_SESSION_ROW_HEIGHT, listedCount),
  )
  const virtualRangeRef = useRef(virtualRange)
  const updateVirtualRange = useCallback(
    (top: number, height: number) => {
      const next = virtualSessionRange(top, height, listedCount)
      const current = virtualRangeRef.current
      if (current.start === next.start && current.end === next.end) return
      virtualRangeRef.current = next
      setVirtualRange(next)
    },
    [listedCount],
  )
  const visibleStart = virtualized ? virtualRange.start : 0
  const visibleSessions = virtualized
    ? listedSessions.slice(virtualRange.start, virtualRange.end)
    : listedSessions
  const virtualHeight = (listedCount + (nextFold ? 1 : 0)) * VIRTUAL_SESSION_ROW_HEIGHT
  const virtualListStyle = virtualized
    ? ({ '--virtual-session-height': `${virtualHeight}px` } as CSSProperties)
    : undefined

  // A long list keeps its full height and scrolls with the rail, so it never
  // gets a scrollbar of its own; only the rows near the rail's view mount.
  useLayoutEffect(() => {
    const list = virtualSessionList.current
    // Found through the DOM: on the rail's first commit its ref is not set yet.
    const scroller = list?.closest<HTMLElement>('.rail__body')
    if (!virtualized || !list || !scroller) return
    // Where the list starts in the rail's content changes only when something
    // above it resizes, comes or goes, so a scroll reads scrollTop alone.
    let offset = 0
    let height = 0
    const update = () => updateVirtualRange(scroller.scrollTop - offset, height)
    const measure = () => {
      offset =
        list.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop
      height = scroller.clientHeight
      update()
    }
    const resize = new ResizeObserver(measure)
    resize.observe(scroller)
    for (const child of scroller.children) resize.observe(child)
    const mutations = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) if (node instanceof Element) resize.observe(node)
        for (const node of record.removedNodes) if (node instanceof Element) resize.unobserve(node)
      }
      measure()
    })
    mutations.observe(scroller, { childList: true })
    scroller.addEventListener('scroll', update, { passive: true })
    measure()
    return () => {
      scroller.removeEventListener('scroll', update)
      mutations.disconnect()
      resize.disconnect()
    }
  }, [updateVirtualRange, virtualized])

  return (
    <ul
      ref={virtualSessionList}
      className={`proj__sessions${virtualized ? ' proj__sessions--virtual' : ''}`}
      style={virtualListStyle}
      aria-label={virtualized ? `${displayName(props.project)} chats` : undefined}
      onClickCapture={sessionDrag.onClickCapture}
    >
      {count === 0 ? <li className="rail__hint">No chats</li> : null}
      {visibleSessions.map((session, visibleIndex) => {
        const sessionIndex = visibleStart + visibleIndex
        return (
          <ProjectSessionRow
            key={session.id}
            session={session}
            projectPath={props.project.path}
            active={session.id === props.activeSessionId}
            onSelectSession={props.onSelectSession}
            onRenameSession={props.onRenameSession}
            onDeleteSession={props.onDeleteSession}
            onArchiveSession={props.onArchiveSession}
            onToggleSessionPin={props.onToggleSessionPin}
            drag={sessionDrag}
            virtualTop={virtualized ? sessionIndex * VIRTUAL_SESSION_ROW_HEIGHT : undefined}
            virtualPosition={virtualized ? sessionIndex + 1 : undefined}
            virtualSetSize={virtualized ? listedCount : undefined}
          />
        )
      })}
      {nextFold ? (
        <li
          className="proj__sessions-toggle-row"
          style={
            virtualized
              ? { transform: `translateY(${listedCount * VIRTUAL_SESSION_ROW_HEIGHT}px)` }
              : undefined
          }
        >
          <button
            type="button"
            className="proj__sessions-toggle"
            onClick={() => props.onFoldChange(nextFold)}
          >
            {nextFold === 'folded' ? 'Show less' : 'Show more'}
          </button>
        </li>
      ) : null}
    </ul>
  )
})

const ProjectSessionRow = memo(function ProjectSessionRow(props: {
  session: Session
  projectPath: string
  active: boolean
  onSelectSession: (id: string) => void
  onRenameSession: (id: string, title: string) => void
  onDeleteSession: (id: string) => void
  onArchiveSession: ((id: string) => void) | undefined
  onToggleSessionPin: ((id: string) => void) | undefined
  drag: RowDrag
  virtualTop: number | undefined
  virtualPosition: number | undefined
  virtualSetSize: number | undefined
}) {
  const { session } = props
  return (
    <SessionRow
      session={session}
      active={props.active}
      onSelect={() => props.onSelectSession(session.id)}
      onRename={(title) => props.onRenameSession(session.id, title)}
      onDelete={() => props.onDeleteSession(session.id)}
      onArchive={props.onArchiveSession ? () => props.onArchiveSession?.(session.id) : undefined}
      onTogglePin={() => props.onToggleSessionPin?.(session.id)}
      onOpenInExplorer={() => void revealPath(props.projectPath)}
      drag={props.drag}
      virtualTop={props.virtualTop}
      virtualPosition={props.virtualPosition}
      virtualSetSize={props.virtualSetSize}
    />
  )
})

/**
 * A row in the Pinned or Chats section. Memoised with stable callbacks so a
 * change elsewhere in the rail does not render every one of these rows again.
 */
const StandaloneSessionRow = memo(function StandaloneSessionRow(props: {
  session: Session
  projectPath: string
  active: boolean
  onSelectSession: (id: string) => void
  onRenameSession: (id: string, title: string) => void
  onDeleteSession: (id: string) => void
  onToggleSessionPin: (id: string) => void
  drag: RowDrag | undefined
}) {
  const { session } = props
  return (
    <SessionRow
      session={session}
      active={props.active}
      standalone
      onSelect={() => props.onSelectSession(session.id)}
      onRename={(title) => props.onRenameSession(session.id, title)}
      onDelete={() => props.onDeleteSession(session.id)}
      onTogglePin={() => props.onToggleSessionPin(session.id)}
      onOpenInExplorer={() => void revealPath(props.projectPath)}
      drag={props.drag}
    />
  )
})

function SessionRow(props: {
  session: Session
  active: boolean
  onSelect: () => void
  onRename: (title: string) => void
  onDelete: () => void
  /** Absent where a chat cannot be archived from, such as the Pinned section. */
  onArchive?: (() => void) | undefined
  onTogglePin: () => void
  onOpenInExplorer: () => void
  standalone?: boolean
  /** Absent where the row cannot be dragged, into a new order or out to the chat area. */
  drag: RowDrag | undefined
  virtualTop?: number | undefined
  virtualPosition?: number | undefined
  virtualSetSize?: number | undefined
}) {
  const [renaming, setRenaming] = useState(false)
  const contextMenuTarget = useRef<HTMLButtonElement>(null)
  const finishRename = useRenameFocusReturn(renaming, setRenaming, contextMenuTarget)
  // A running or waiting chat cannot be archived, and its state is never
  // covered: the hover action only takes the place of a quiet time.
  const archive =
    props.onArchive && !isLiveStatus(props.session.status) ? props.onArchive : undefined
  const archiveOnHover = archive && props.session.status !== 'failed' ? archive : undefined
  const split = useContext(SplitSidebarContext)
  const beside = !props.active && split.besideSessionId === props.session.id
  const openBeside =
    split.openBeside && !props.active && !beside
      ? () => split.openBeside?.(props.session.id)
      : undefined

  if (renaming) {
    return (
      <li
        className={`sessrow is-renaming${props.active ? ' is-active' : ''}${props.standalone ? ' is-pinned' : ''}`}
        style={virtualSessionStyle(props.virtualTop)}
        aria-posinset={props.virtualPosition}
        aria-setsize={props.virtualSetSize}
      >
        {props.active ? <ActiveIndicator /> : null}
        <InlineRename
          value={props.session.title}
          className="rename--chat rename--session"
          ariaLabel={`Rename ${props.session.title}`}
          onCommit={(title, fromKeyboard) => {
            props.onRename(title)
            finishRename(fromKeyboard)
          }}
          onCancel={finishRename}
        />
      </li>
    )
  }

  return (
    <li
      className={`sessrow ${props.active ? 'is-active' : ''} ${beside ? 'is-beside' : ''} ${props.standalone ? 'is-pinned' : ''} ${
        props.drag ? 'is-reorderable' : ''
      } ${props.session.unread ? 'is-unread' : ''} ${archiveOnHover ? 'has-action' : ''}`}
      data-archive-session-id={props.session.id}
      onPointerDown={
        props.drag ? (event) => props.drag?.onPointerDown(props.session.id, event) : undefined
      }
      onPointerMove={props.drag?.onPointerMove}
      onPointerUp={props.drag?.onPointerUp}
      onPointerCancel={props.drag?.onPointerCancel}
      onLostPointerCapture={props.drag?.onLostPointerCapture}
      style={virtualSessionStyle(props.virtualTop)}
      aria-posinset={props.virtualPosition}
      aria-setsize={props.virtualSetSize}
    >
      {props.active ? <ActiveIndicator /> : null}
      <button
        ref={contextMenuTarget}
        className={`sess ${props.active ? 'is-active' : ''}`}
        onClick={(event) => {
          // Alt+click opens the chat beside the active one, as in Claude desktop.
          if (event.altKey && openBeside) openBeside()
          else props.onSelect()
        }}
        onDoubleClick={() => setRenaming(true)}
        aria-label={sessionLabel(props.session)}
        title={sessionLabel(props.session)}
      >
        <span className="sess__provider" aria-hidden>
          <ProviderIcon
            mark={sessionSourcePresentation(props.session.provider, props.session.agent).mark}
            size={12}
          />
        </span>
        <span className="sess__title">{props.session.title}</span>
        <span className="sess__meta">
          <SessionStatus
            status={props.session.status}
            since={props.session.statusSince ?? props.session.createdAt}
          />
        </span>
      </button>

      {archiveOnHover ? (
        <span className="sess__actions">
          <button
            type="button"
            className="sess__action"
            onClick={archiveOnHover}
            aria-label={`Archive ${props.session.title}`}
            title="Archive chat"
          >
            <Archive size={14} aria-hidden />
          </button>
        </span>
      ) : null}

      <Menu
        drop="down"
        align="right"
        label={`Options for ${props.session.title}`}
        panelClassName="menu--sidebar"
        contextMenuTargetRef={contextMenuTarget}
        contextMenuOnly
      >
        {(close) => (
          <>
            {openBeside ? (
              <MenuItem
                title="Open beside"
                icon={<SplitColumns size={14} aria-hidden />}
                onClick={() => {
                  openBeside()
                  close()
                }}
              />
            ) : null}
            <MenuItem
              title={props.session.pinned ? 'Unpin chat' : 'Pin chat'}
              icon={
                props.session.pinned ? (
                  <PinOff size={14} aria-hidden />
                ) : (
                  <Pin size={14} aria-hidden />
                )
              }
              onClick={() => {
                props.onTogglePin()
                close()
              }}
            />
            <MenuItem
              title="Rename chat"
              icon={<Pencil size={14} aria-hidden />}
              onClick={() => {
                setRenaming(true)
                close()
              }}
            />
            {archive ? (
              <MenuItem
                title="Archive chat"
                icon={<Archive size={14} aria-hidden />}
                onClick={() => {
                  archive()
                  close()
                }}
              />
            ) : null}
            {isDesktop ? (
              <MenuItem
                title={openInFileManagerTitle()}
                icon={<FolderOpen size={14} aria-hidden />}
                onClick={() => {
                  props.onOpenInExplorer()
                  close()
                }}
              />
            ) : null}
            <MenuItem
              title="Delete chat"
              disabled={props.session.id.startsWith('pending:')}
              icon={<Trash size={14} aria-hidden />}
              className="menu__item--danger"
              onClick={() => {
                props.onDelete()
                close()
              }}
            />
          </>
        )}
      </Menu>
    </li>
  )
}

/** A chat in one of these states is running or waiting on the user. */
function isLiveStatus(status: Session['status']): boolean {
  return (
    status === 'starting' ||
    status === 'working' ||
    status === 'queued' ||
    status === 'approval' ||
    status === 'input'
  )
}

/** Archived rows mount in batches as the section is read, never all at once. */
const ARCHIVED_BATCH = 10

/**
 * Chats that are done but kept: folded at the end of the rail and found by
 * search. Opening one reads it where it is; sending to it brings it back to
 * its project.
 */
const ArchivedSection = memo(function ArchivedSection(props: {
  entries: PinnedSession[]
  projectNames: ReadonlyMap<string, string>
  activeSessionId: string | undefined
  onSelectSession: (id: string) => void
  onRestoreSession: ((id: string) => void) | undefined
  onDeleteSession: (id: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [limit, setLimit] = useState(ARCHIVED_BATCH)
  const activeIndex = props.entries.findIndex(({ session }) => session.id === props.activeSessionId)
  // The open chat is never hidden inside a folded section.
  const expanded = open || activeIndex >= 0
  const shown = props.entries.slice(0, Math.max(limit, activeIndex + 1))
  return (
    <section className="archived" aria-label="Archived">
      <button
        type="button"
        className="section archived__toggle"
        aria-expanded={expanded}
        aria-label={`Archived, ${chatCount(props.entries.length)}`}
        onClick={() => {
          setOpen(!expanded)
          setLimit(ARCHIVED_BATCH)
        }}
      >
        <span>Archived</span>
        <span className="archived__count">{props.entries.length}</span>
        <ChevronRight className="archived__chevron" size={12} aria-hidden />
      </button>
      {expanded ? (
        <ul className="proj__sessions archived__list">
          {shown.map(({ projectPath, session }) => (
            <ArchivedRow
              key={session.id}
              session={session}
              projectPath={projectPath}
              projectName={props.projectNames.get(projectPath) ?? basename(projectPath)}
              active={session.id === props.activeSessionId}
              onSelectSession={props.onSelectSession}
              onRestoreSession={props.onRestoreSession}
              onDeleteSession={props.onDeleteSession}
            />
          ))}
          {shown.length < props.entries.length ? (
            <li className="proj__sessions-toggle-row">
              <button
                type="button"
                className="proj__sessions-toggle"
                onClick={() => setLimit(shown.length + ARCHIVED_BATCH)}
              >
                Show more
              </button>
            </li>
          ) : null}
        </ul>
      ) : null}
    </section>
  )
})

const ArchivedRow = memo(function ArchivedRow(props: {
  session: Session
  projectPath: string
  projectName: string
  active: boolean
  onSelectSession: (id: string) => void
  onRestoreSession: ((id: string) => void) | undefined
  onDeleteSession: (id: string) => void
}) {
  const { session } = props
  const contextMenuTarget = useRef<HTMLButtonElement>(null)
  const restore = props.onRestoreSession
  const label = `${sessionLabel(session)}, archived, ${props.projectName}`
  return (
    <li
      className={`sessrow archived__row${props.active ? ' is-active' : ''}${session.unread ? ' is-unread' : ''}${restore ? ' has-action' : ''}`}
    >
      {props.active ? <ActiveIndicator /> : null}
      <button
        ref={contextMenuTarget}
        type="button"
        className={`sess ${props.active ? 'is-active' : ''}`}
        onClick={() => props.onSelectSession(session.id)}
        aria-label={label}
        title={label}
      >
        <span className="sess__provider" aria-hidden>
          <ProviderIcon
            mark={sessionSourcePresentation(session.provider, session.agent).mark}
            size={12}
          />
        </span>
        <span className="sess__title">{session.title}</span>
        <span className="sess__project">
          <span>{props.projectName}</span>
        </span>
      </button>
      {restore ? (
        <span className="sess__actions">
          <button
            type="button"
            className="sess__action"
            onClick={() => restore(session.id)}
            aria-label={`Restore ${session.title}`}
            title="Restore to project"
          >
            <Restore size={14} aria-hidden />
          </button>
        </span>
      ) : null}
      <Menu
        drop="down"
        align="right"
        label={`Options for ${session.title}`}
        panelClassName="menu--sidebar"
        contextMenuTargetRef={contextMenuTarget}
        contextMenuOnly
      >
        {(close) => (
          <>
            {restore ? (
              <MenuItem
                title="Restore to project"
                icon={<Restore size={14} aria-hidden />}
                onClick={() => {
                  restore(session.id)
                  close()
                }}
              />
            ) : null}
            <MenuItem
              title="Delete chat"
              disabled={session.id.startsWith('pending:')}
              icon={<Trash size={14} aria-hidden />}
              className="menu__item--danger"
              onClick={() => {
                props.onDeleteSession(session.id)
                close()
              }}
            />
          </>
        )}
      </Menu>
    </li>
  )
})

/** Rows the band shows before it folds the rest behind "+N more". A short
 *  window keeps fewer, so the tree below still has room. */
const NEEDS_YOU_VISIBLE = 5
const NEEDS_YOU_VISIBLE_SHORT = 3
const SHORT_WINDOW = '(max-height: 799px)'

function subscribeShortWindow(onChange: () => void): () => void {
  const query = window.matchMedia?.(SHORT_WINDOW)
  query?.addEventListener('change', onChange)
  return () => query?.removeEventListener('change', onChange)
}

function readShortWindow(): boolean {
  return window.matchMedia?.(SHORT_WINDOW).matches ?? false
}

/**
 * The chats waiting for the user, above everything else. It lists each one a
 * second time, beside its place in the tree, so it stays short: an entry
 * leaves once the chat is answered or read, and with nothing waiting the band
 * takes no space at all.
 */
const NeedsYouBand = memo(function NeedsYouBand(props: {
  entries: NeedsYouEntry[]
  projectNames: ReadonlyMap<string, string>
  onSelectSession: (id: string) => void
  onMarkSessionRead: ((id: string) => void) | undefined
}) {
  const [expanded, setExpanded] = useState(false)
  const short = useSyncExternalStore(subscribeShortWindow, readShortWindow, () => false)
  const visible = short ? NEEDS_YOU_VISIBLE_SHORT : NEEDS_YOU_VISIBLE
  const shown = expanded ? props.entries : props.entries.slice(0, visible)
  const folded = props.entries.length - shown.length
  return (
    <section className="needs-band" aria-label="Needs you">
      <p className="section" aria-hidden>
        Needs you
      </p>
      <ul className="proj__sessions needs-band__list">
        {shown.map((entry) => (
          <NeedsYouRow
            key={entry.session.id}
            entry={entry}
            projectName={props.projectNames.get(entry.projectPath) ?? basename(entry.projectPath)}
            onSelectSession={props.onSelectSession}
            onMarkSessionRead={props.onMarkSessionRead}
          />
        ))}
        {folded > 0 || (expanded && props.entries.length > visible) ? (
          <li className="proj__sessions-toggle-row">
            <button
              type="button"
              className="proj__sessions-toggle"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? 'Show less' : `+${folded} more`}
            </button>
          </li>
        ) : null}
      </ul>
    </section>
  )
})

const NeedsYouRow = memo(function NeedsYouRow(props: {
  entry: NeedsYouEntry
  projectName: string
  onSelectSession: (id: string) => void
  onMarkSessionRead: ((id: string) => void) | undefined
}) {
  const { session, attention } = props.entry
  // Approvals and questions leave only once they are answered, in the chat.
  const markRead =
    props.onMarkSessionRead && attention === 'failed' ? props.onMarkSessionRead : undefined
  const label = `${session.title}, ${attentionLabel(attention)}, ${props.projectName}`
  return (
    <li
      className={`sessrow needs-band__row${session.unread ? ' is-unread' : ''}${markRead ? ' has-action' : ''}`}
      data-attention={attention}
    >
      <button
        type="button"
        className="sess"
        onClick={() => props.onSelectSession(session.id)}
        aria-label={label}
        title={label}
      >
        <AttentionMark attention={attention} />
        <span className="sess__title">{session.title}</span>
        <span className="sess__project">
          <span>{props.projectName}</span>
        </span>
      </button>
      {markRead ? (
        <span className="sess__actions">
          <button
            type="button"
            className="sess__action"
            onClick={() => markRead(session.id)}
            aria-label={`Mark ${session.title} as read`}
            title="Mark as read"
          >
            <Check size={14} aria-hidden />
          </button>
        </span>
      ) : null}
    </li>
  )
})

/** One dot per reason, in the colour that names it; the same dots the tree uses. */
function AttentionMark(props: { attention: Attention }) {
  return (
    <span className="sess__mark" aria-hidden>
      <span className={`sess__status-dot ${attentionTone(props.attention)}`} />
    </span>
  )
}

function attentionTone(attention: Attention): string {
  return attention === 'failed' ? 'is-failed' : 'is-attention'
}

function attentionLabel(attention: Attention): string {
  switch (attention) {
    case 'approval':
      return 'waiting for approval'
    case 'input':
      return 'waiting for an answer'
    case 'failed':
      return 'failed'
  }
}

type ConfirmCopy = { title: string; body: string; action: string; destructive: boolean }

function chatCount(count: number): string {
  return `${count} chat${count === 1 ? '' : 's'}`
}

/** Removing only forgets the sidebar entry, so it is not styled as destructive.
 *  It does stop live turns, which is the one consequence worth naming. */
function removeProjectCopy(project: Project): ConfirmCopy {
  const chats = project.sessions.length
  const live = project.sessions.filter((session) =>
    ['starting', 'working', 'queued', 'approval', 'input'].includes(session.status),
  ).length
  const kept =
    chats === 0
      ? 'The folder stays where it is.'
      : `The folder and its ${chatCount(chats)} stay where they are. Add the folder again to bring them back.`
  return {
    title: `Remove ${displayName(project)} from the sidebar?`,
    body:
      live === 0
        ? kept
        : `${kept} ${live === 1 ? 'The running chat' : `${live} running chats`} will stop.`,
    action: 'Remove',
    destructive: false,
  }
}

function deleteChatsCopy(project: Project): ConfirmCopy {
  const chats = project.sessions.length
  return {
    title:
      chats === 0
        ? `Delete all chats in ${displayName(project)}?`
        : `Delete ${chatCount(chats)} in ${displayName(project)}?`,
    body: 'Their restore points go with them once the Undo window closes. Files in the folder stay untouched.',
    action: chats === 0 ? 'Delete chats' : `Delete ${chatCount(chats)}`,
    destructive: true,
  }
}

/** The one active-chat pill. Only the active row renders it, and it slides in
 *  from wherever the previous active row's pill stood. */
function ActiveIndicator() {
  return <span className="sessrow__indicator" ref={activeIndicatorRef} aria-hidden />
}

/** A live state takes the time's place: while a chat works or waits, that is
 *  the news, and how long ago it started is not. */
function SessionStatus(props: { status: Session['status']; since: number }) {
  if (props.status === 'starting' || props.status === 'working') {
    // The rotation sits on an HTML box, which the compositor can turn on its
    // own; a rotating <svg> is repainted on the main thread every frame.
    return (
      <span className="sess__spinner" aria-hidden>
        <LoaderCircle size={14} />
      </span>
    )
  }

  if (props.status === 'approval' || props.status === 'input' || props.status === 'queued') {
    return <span className="sess__status-dot is-attention" aria-hidden />
  }

  if (props.status === 'failed') {
    return <span className="sess__status-dot is-failed" aria-hidden />
  }

  if (props.status === 'ready') {
    return <span className="sess__status-dot is-success" aria-hidden />
  }

  return <SessionTime at={props.since} />
}

function SessionTime(props: { at: number }) {
  const now = useSyncExternalStore(subscribeSessionClock, readSessionClock, readSessionClock)
  if (!(props.at > 0)) return null
  return (
    <span className="sess__time" aria-hidden>
      {compactRelativeTime(props.at, now)}
    </span>
  )
}

function sessionLabel(session: Session): string {
  const source = sessionSourcePresentation(session.provider, session.agent).label
  const unread = session.unread ? ', unread' : ''
  const branch = session.worktreeBranch ? `, isolated on ${session.worktreeBranch}` : ''
  switch (session.status) {
    case 'starting':
    case 'working':
      return `${session.title}, ${source}, working${unread}${branch}`
    case 'queued':
      return `${session.title}, ${source}, queued${unread}${branch}`
    case 'approval':
      return `${session.title}, ${source}, waiting for approval${unread}${branch}`
    case 'input':
      return `${session.title}, ${source}, needs attention${unread}${branch}`
    case 'failed':
      return `${session.title}, ${source}, failed${unread}${branch}`
    case 'ready':
      return `${session.title}, ${source}, ready${unread}${branch}`
    default:
      return `${session.title}, ${source}${unread}${branch}`
  }
}

/**
 * The rows of a virtual list to mount when `top` pixels of it lie above the
 * rail's view (negative while it starts further down) and the view is
 * `height` tall. A list wholly out of view mounts none.
 */
function virtualSessionRange(top: number, height: number, count: number) {
  const first = Math.floor(top / VIRTUAL_SESSION_ROW_HEIGHT)
  const last = Math.floor((top + height) / VIRTUAL_SESSION_ROW_HEIGHT)
  const start = Math.min(count, Math.max(0, first - VIRTUAL_SESSION_OVERSCAN))
  const end = Math.min(count, Math.max(start, last + 1 + VIRTUAL_SESSION_OVERSCAN))
  return { start, end }
}

function virtualSessionStyle(top: number | undefined): CSSProperties | undefined {
  return top === undefined ? undefined : { transform: `translateY(${top}px)` }
}

/** Rename in place. Enter commits, Escape reverts, blur commits. */
/**
 * Ends an inline rename. The input replaced the row's button, so a rename
 * finished with Enter or Escape would leave focus on the document body; put it
 * back on the row. A rename that ends on blur leaves focus where the user went.
 */
function useRenameFocusReturn(
  renaming: boolean,
  setRenaming: (renaming: boolean) => void,
  row: RefObject<HTMLButtonElement | null>,
) {
  const returnFocus = useRef(false)
  useEffect(() => {
    if (renaming || !returnFocus.current) return
    returnFocus.current = false
    row.current?.focus()
  }, [renaming, row])
  return useCallback(
    (fromKeyboard: boolean) => {
      returnFocus.current = fromKeyboard
      setRenaming(false)
    },
    [setRenaming],
  )
}

function InlineRename(props: {
  value: string
  className?: string
  ariaLabel: string
  onCommit: (value: string, fromKeyboard: boolean) => void
  onCancel: (fromKeyboard: boolean) => void
}) {
  const [draft, setDraft] = useState(props.value)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    input.current?.select()
  }, [])

  const commit = (fromKeyboard: boolean) => {
    const trimmed = draft.trim()
    if (trimmed === '') props.onCancel(fromKeyboard)
    else props.onCommit(trimmed, fromKeyboard)
  }

  return (
    <input
      ref={input}
      className={`rename${props.className ? ` ${props.className}` : ''}`}
      value={draft}
      aria-label={props.ariaLabel}
      spellCheck={false}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => commit(false)}
      onKeyDown={(e) => {
        if (isComposingKey(e)) return
        // Without preventDefault the Enter keypress that follows lands on the
        // row button focus just returned to, and clicks it.
        if (isConfirmEnter(e)) {
          e.preventDefault()
          commit(true)
        }
        if (e.key === 'Escape') {
          e.preventDefault()
          props.onCancel(true)
        }
      }}
    />
  )
}

function displayName(project: Project): string {
  return project.name ?? basename(project.path)
}

function basename(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] ?? path
}

type CardUsageLimit = {
  provider: ProviderId
  label: string
  usedPercent: number
  /** Providers whose limits could not be read; any of them could be tighter. */
  unknown: ProviderId[]
}

/**
 * The card's one usage figure: the tightest percentage limit any provider
 * reports, shown with that provider's mark so it says what it measures. A
 * provider whose limits are unknown could be the tighter one, so the figure
 * then carries a muted marker that names it instead of disappearing.
 */
function tightestUsageLimit(
  states: readonly AccountLimitsState[] | undefined,
): CardUsageLimit | undefined {
  let tightest: Omit<CardUsageLimit, 'unknown'> | undefined
  const unknown: ProviderId[] = []
  for (const state of states ?? []) {
    if (limitsUnknown(state)) {
      unknown.push(state.provider)
      continue
    }
    const source = state.summary?.limitSource
    const limits = source
      ? source.status === 'ready'
        ? source.limits
        : []
      : (state.summary?.limits ?? [])
    for (const limit of limits) {
      if (limit.valueLabel !== undefined || !Number.isFinite(limit.usedPercent)) continue
      if (tightest && limit.usedPercent <= tightest.usedPercent) continue
      tightest = { provider: state.provider, label: limit.label, usedPercent: limit.usedPercent }
    }
  }
  return tightest ? { ...tightest, unknown } : undefined
}

/**
 * A read that failed with nothing on record, or a source not read yet. A
 * first read still running is not counted, so the marker does not flash.
 */
function limitsUnknown(state: AccountLimitsState): boolean {
  if (state.status === 'error' && !state.summary) return true
  const source = state.summary?.limitSource
  return source?.status === 'unavailable' && source.reason === 'failed'
}

function unknownLimitsLabel(providers: readonly ProviderId[]): string {
  const names = providers.map(providerDisplayName)
  const listed =
    names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? '')
  return `${listed} limits unknown`
}

function DialogAction(props: { icon: ReactNode; title: string }) {
  return (
    <span className="menu__name">
      <span className="menu__label">
        {props.icon}
        <span>{props.title}</span>
      </span>
    </span>
  )
}

function noop() {}

/** A chat row reorders while the pointer stays over the rail; past it, the row is dragged out. */
function railArea(row: HTMLElement): DOMRect | undefined {
  return row.closest('.rail')?.getBoundingClientRect()
}

type SidebarProps = Parameters<typeof SidebarComponent>[0]

/** Gives every chat row split view's state without threading it through each row. */
function SplitAwareSidebar(props: SidebarProps) {
  const actions = useRef(props)
  useLayoutEffect(() => {
    actions.current = props
  })
  const openBeside = useCallback((id: string) => {
    actions.current.onOpenSessionBeside?.(id)
    if (globalThis.matchMedia?.('(max-width: 700px)').matches) actions.current.onClose()
  }, [])
  const canOpenBeside = props.onOpenSessionBeside !== undefined
  const dropTarget = props.sessionDropTarget
  // A folded rail only shows as a flyout over the chat area; nothing is dragged out of it.
  const dragOut = useMemo(
    () => (dropTarget && !props.collapsed ? { area: railArea, target: dropTarget } : undefined),
    [dropTarget, props.collapsed],
  )
  const split = useMemo<SplitSidebar>(
    () => ({
      besideSessionId: props.besideSessionId,
      openBeside: canOpenBeside ? openBeside : undefined,
      dragOut,
    }),
    [props.besideSessionId, canOpenBeside, openBeside, dragOut],
  )
  return (
    <SplitSidebarContext.Provider value={split}>
      <SidebarComponent {...props} />
    </SplitSidebarContext.Provider>
  )
}

/**
 * Memoised: the app root re-renders on every streamed frame, and this subtree
 * does not change while an answer arrives. The owner keeps every callback and
 * composite prop stable, so streamed text does not reconcile the session rail.
 */
export const Sidebar = memo(SplitAwareSidebar)
