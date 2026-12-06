import { memo, useEffect, useRef, useState } from 'react'
import {
  IconGitPullRequest as GitPullRequest,
  IconLayoutSidebar as PanelLeft,
  IconLayoutBottombar as PanelBottom,
  IconLayoutSidebarRightCollapse as PanelRightClose,
  IconLayoutSidebarRightExpand as PanelRightOpen,
} from '@tabler/icons-react'
import {
  IconTrash as Trash,
  IconCommand as Command,
  IconDots as Ellipsis,
  IconFolder as Folder,
  IconFolderOpen as FolderOpen,
  IconGitBranch as GitBranch,
  IconHistory as History,
  IconKeyboard as Keyboard,
  IconPencil as Pencil,
  IconPinned as Pin,
  IconPinnedOff as PinOff,
  IconSearch as Search,
  IconSettings as Settings,
  IconEdit as SquarePen,
  IconTerminal2 as SquareTerminal,
  IconX as Close,
} from './sable-icons.js'
import { isDesktop, revealPath, openInFileManagerTitle } from '../bridge.js'
import {
  DEFAULT_KEYBINDINGS,
  isComposingKey,
  isConfirmEnter,
  shortcutAria,
  type KeybindingId,
  type Keybindings,
} from '../shortcuts.js'
import { IconMorph } from './IconMorph.js'
import type { ProviderMark } from '../provider-presentation.js'
import { ProviderIcon } from './ProviderIcon.js'
import { Menu, MenuItem } from './Menu.js'

type StageHeaderMenuActions = Pick<
  Record<KeybindingId, () => void>,
  | 'commandPalette'
  | 'keybindings'
  | 'newChat'
  | 'openPullRequests'
  | 'searchSessions'
  | 'settings'
  | 'toggleSidebar'
  | 'toggleTerminal'
  | 'toggleWorkspace'
>

export const PanelToggles = memo(function PanelToggles(props: {
  projectPath: string | undefined
  terminalOpen: boolean
  workspacePanelOpen: boolean
  terminalShortcutActive?: boolean | undefined
  keybindings?: Keybindings | undefined
  onPrepareTerminal?: (() => void) | undefined
  onPrepareWorkspace?: (() => void) | undefined
  onToggleWorkspace: () => void
  onToggleTerminal: () => void
}) {
  const keybindings = props.keybindings ?? DEFAULT_KEYBINDINGS

  return (
    <div
      className={`panel-toggles${props.workspacePanelOpen ? ' is-workspace-open' : ''}`}
      aria-label="Panel controls"
    >
      {props.projectPath ? (
        <button
          type="button"
          className={`stagehead__action panel-toggles__terminal${props.terminalOpen ? ' is-open' : ''}`}
          aria-label={props.terminalOpen ? 'Hide bottom panel' : 'Show bottom panel'}
          aria-pressed={props.terminalOpen}
          aria-keyshortcuts={
            props.terminalShortcutActive === false
              ? undefined
              : shortcutAria(keybindings.toggleTerminal)
          }
          title={props.terminalOpen ? 'Hide bottom panel' : 'Show bottom panel'}
          onPointerEnter={props.onPrepareTerminal}
          onFocus={props.onPrepareTerminal}
          onClick={props.onToggleTerminal}
        >
          <PanelBottom size={16} aria-hidden />
        </button>
      ) : null}
      <button
        type="button"
        className={`stagehead__action panel-toggles__workspace${props.workspacePanelOpen ? ' is-open' : ''}`}
        aria-label={props.workspacePanelOpen ? 'Hide workspace tools' : 'Show workspace tools'}
        aria-pressed={props.workspacePanelOpen}
        aria-keyshortcuts={shortcutAria(keybindings.toggleWorkspace)}
        title={props.workspacePanelOpen ? 'Hide workspace tools' : 'Show workspace tools'}
        onPointerEnter={props.onPrepareWorkspace}
        onFocus={props.onPrepareWorkspace}
        onClick={props.onToggleWorkspace}
      >
        <IconMorph active={props.workspacePanelOpen ? 1 : 0}>
          <PanelRightOpen size={16} aria-hidden />
          <PanelRightClose size={16} aria-hidden />
        </IconMorph>
      </button>
    </div>
  )
})

function closeThenRun(close: () => void, action: () => void) {
  close()
  action()
}

type RenameTarget = { id: string; title: string | undefined }

/**
 * A new chat keeps a provisional id until its thread starts. The same chat
 * then takes the real id with its title unchanged; another chat would not.
 */
function startedAs(target: RenameTarget, sessionId: string | undefined, title: string | undefined) {
  return (
    target.id.startsWith('pending:') &&
    sessionId !== undefined &&
    !sessionId.startsWith('pending:') &&
    title === target.title
  )
}

/** Chat identity and direct workspace actions above the thread. */
function StageHeaderComponent(props: {
  sessionId: string | undefined
  title: string | undefined
  pinned: boolean
  projectPath: string | undefined
  /** The chat's provider mark, drawn before the title (Sable's header); none for a new chat. */
  mark?: ProviderMark | undefined
  /** The project's name, shown dim after the title with a folder (Sable's header). */
  folder?: string | undefined
  checkpointCount: number
  worktreeBranch: string | undefined
  keybindings?: Keybindings | undefined
  menuActions: StageHeaderMenuActions
  onOpenRollback: () => void
  onRenameSession: (id: string, title: string) => void
  onToggleSessionPin: (id: string) => void
  onArchiveSession: (id: string) => void
  /** Present in split view: closes this pane and keeps the other chat. */
  onClosePane?: (() => void) | undefined
}) {
  const keybindings = props.keybindings ?? DEFAULT_KEYBINDINGS
  const [renameTarget, setRenameTarget] = useState<RenameTarget>()
  const [draft, setDraft] = useState(props.title ?? '')
  const renameInput = useRef<HTMLInputElement>(null)
  const identity = useRef<HTMLDivElement>(null)
  /** Set when Enter or Escape ends the rename, which unmounts the focused field. */
  const returnFocus = useRef(false)
  const renaming =
    renameTarget !== undefined &&
    (renameTarget.id === props.sessionId || startedAs(renameTarget, props.sessionId, props.title))

  useEffect(() => {
    if (!renaming) setDraft(props.title ?? '')
  }, [props.title, renaming])

  useEffect(() => {
    if (renaming) renameInput.current?.select()
  }, [renaming])

  // Like a sidebar rename, a keyboard rename hands focus back to where it
  // started (the chat's menu) instead of dropping it on the page. A rename
  // that ends on blur leaves focus where the user went.
  useEffect(() => {
    if (renaming || !returnFocus.current) return
    returnFocus.current = false
    identity.current?.querySelector<HTMLButtonElement>('.stagehead__menu-trigger')?.focus()
  }, [renaming])

  const commitRename = () => {
    const title = draft.trim()
    if (title && renameTarget) props.onRenameSession(renameTarget.id, title)
    setRenameTarget(undefined)
  }

  // Chat shortcuts still run while the field has focus. The draft belongs to
  // the chat it was typed for, so a switch saves it there and closes the field.
  useEffect(() => {
    if (renameTarget === undefined || renameTarget.id === props.sessionId) return
    if (startedAs(renameTarget, props.sessionId, props.title))
      setRenameTarget({ id: props.sessionId!, title: props.title })
    else commitRename()
  }, [props.sessionId])

  return (
    <header className="stagehead">
      <span className="stagehead__drag-region" aria-hidden />
      <div className="stagehead__identity" ref={identity}>
        {renaming ? (
          <input
            ref={renameInput}
            className="rename stagehead__rename rename--chat"
            value={draft}
            aria-label="Rename chat"
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commitRename}
            onKeyDown={(event) => {
              if (isComposingKey(event)) return
              // Without preventDefault the Enter keypress that follows lands
              // on the menu button focus just returned to, and opens it.
              if (isConfirmEnter(event)) {
                event.preventDefault()
                returnFocus.current = true
                commitRename()
              }
              if (event.key === 'Escape') {
                event.preventDefault()
                returnFocus.current = true
                setRenameTarget(undefined)
              }
            }}
          />
        ) : (
          <>
            {props.mark ? (
              <span className="stagehead__mark" aria-hidden>
                <ProviderIcon mark={props.mark} size={14} />
              </span>
            ) : null}
            <span className="stagehead__title" title={props.title ?? 'New chat'}>
              {props.title ?? 'New chat'}
            </span>
            {props.folder ? (
              <span className="stagehead__folder" title={props.projectPath}>
                <Folder size={14} aria-hidden />
                <span>{props.folder}</span>
              </span>
            ) : null}
          </>
        )}

        <Menu
          drop="down"
          align="left"
          label={`Options for ${props.title ?? 'New chat'}`}
          triggerClassName="stagehead__menu-trigger"
          panelClassName="menu--compact stagehead__options-menu"
          trigger={() => <Ellipsis size={16} aria-hidden />}
        >
          {(close) => (
            <>
              <MenuItem
                title="Toggle sidebar"
                shortcutAria={shortcutAria(keybindings.toggleSidebar)}
                icon={<PanelLeft size={14} aria-hidden />}
                onClick={() => closeThenRun(close, props.menuActions.toggleSidebar)}
              />
              <MenuItem
                title="Toggle terminal"
                detail={props.projectPath ? undefined : 'Select a project first'}
                shortcutAria={shortcutAria(keybindings.toggleTerminal)}
                icon={<SquareTerminal size={14} aria-hidden />}
                disabled={!props.projectPath}
                onClick={() => closeThenRun(close, props.menuActions.toggleTerminal)}
              />
              <MenuItem
                title="Toggle workspace tools"
                detail={props.projectPath ? undefined : 'Select a project first'}
                shortcutAria={shortcutAria(keybindings.toggleWorkspace)}
                icon={<PanelRightOpen size={14} aria-hidden />}
                disabled={!props.projectPath}
                onClick={() => closeThenRun(close, props.menuActions.toggleWorkspace)}
              />
              {/* The project's, so a new chat offers it too, not only a saved one. */}
              {isDesktop && props.projectPath ? (
                <MenuItem
                  title={openInFileManagerTitle()}
                  icon={<FolderOpen size={14} aria-hidden />}
                  onClick={() => {
                    void revealPath(props.projectPath!)
                    close()
                  }}
                />
              ) : null}

              <div className="menu__rule" role="separator" />

              <MenuItem
                title="New chat"
                shortcutAria={shortcutAria(keybindings.newChat)}
                icon={<SquarePen size={14} aria-hidden />}
                onClick={() => closeThenRun(close, props.menuActions.newChat)}
              />
              <MenuItem
                title="Search chats"
                shortcutAria={shortcutAria(keybindings.searchSessions)}
                icon={<Search size={14} aria-hidden />}
                onClick={() => closeThenRun(close, props.menuActions.searchSessions)}
              />
              <MenuItem
                title="Command palette"
                shortcutAria={shortcutAria(keybindings.commandPalette)}
                icon={<Command size={14} aria-hidden />}
                onClick={() => closeThenRun(close, props.menuActions.commandPalette)}
              />
              <MenuItem
                title="Pull requests"
                shortcutAria={shortcutAria(keybindings.openPullRequests)}
                icon={<GitPullRequest size={14} aria-hidden />}
                onClick={() => closeThenRun(close, props.menuActions.openPullRequests)}
              />

              <div className="menu__rule" role="separator" />

              <MenuItem
                title="Settings"
                shortcutAria={shortcutAria(keybindings.settings)}
                icon={<Settings size={14} aria-hidden />}
                onClick={() => closeThenRun(close, props.menuActions.settings)}
              />
              <MenuItem
                title="Keyboard shortcuts"
                shortcutAria={shortcutAria(keybindings.keybindings)}
                icon={<Keyboard size={14} aria-hidden />}
                onClick={() => closeThenRun(close, props.menuActions.keybindings)}
              />

              {props.sessionId ? (
                <>
                  <div className="menu__rule" role="separator" />

                  <MenuItem
                    title={props.pinned ? 'Unpin chat' : 'Pin chat'}
                    shortcutAria={shortcutAria(keybindings.toggleSessionPin)}
                    icon={
                      props.pinned ? (
                        <PinOff size={14} aria-hidden />
                      ) : (
                        <Pin size={14} aria-hidden />
                      )
                    }
                    onClick={() => {
                      props.onToggleSessionPin(props.sessionId!)
                      close()
                    }}
                  />
                  <MenuItem
                    title="Rename chat"
                    icon={<Pencil size={14} aria-hidden />}
                    onClick={() => {
                      setRenameTarget({ id: props.sessionId!, title: props.title })
                      close()
                    }}
                  />
                  <MenuItem
                    title="Delete chat"
                    disabled={props.sessionId.startsWith('pending:')}
                    shortcutAria={shortcutAria(keybindings.archiveSession)}
                    icon={<Trash size={14} aria-hidden />}
                    onClick={() => {
                      props.onArchiveSession(props.sessionId!)
                      close()
                    }}
                  />
                  {props.checkpointCount > 0 ? (
                    <MenuItem
                      title={`Checkpoint history (${props.checkpointCount})`}
                      shortcutAria={shortcutAria(keybindings.rollback)}
                      icon={<History size={14} aria-hidden />}
                      onClick={() => {
                        props.onOpenRollback()
                        close()
                      }}
                    />
                  ) : null}
                  {props.worktreeBranch ? (
                    <MenuItem
                      title="Isolated checkout"
                      detail={props.worktreeBranch}
                      icon={<GitBranch size={14} aria-hidden />}
                      disabled
                      onClick={() => {}}
                    />
                  ) : null}
                </>
              ) : null}
            </>
          )}
        </Menu>
      </div>
      {props.onClosePane ? (
        <button
          type="button"
          className="stagehead__action stagehead__close-pane"
          aria-label={`Close ${props.title ?? 'New chat'} pane`}
          title="Close pane"
          onClick={props.onClosePane}
        >
          <Close size={16} aria-hidden />
        </button>
      ) : null}
    </header>
  )
}

/** Kept out of the streamed-frame render path through stable owner callbacks. */
export const StageHeader = memo(StageHeaderComponent)
