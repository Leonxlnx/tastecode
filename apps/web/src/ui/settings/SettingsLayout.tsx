import {
  createContext,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { IconArrowLeft as ArrowLeft } from '@tabler/icons-react'
import { EmptyState } from '../EmptyState.js'
import { NoticeBody } from '../Notice.js'
import { Skeleton, SkeletonStatus } from '../Skeleton.js'
import '../../styles/settings-system.css'

/*
 * Settings: the app's own surfaces. Every tab opens on its title, set as the
 * new chat's heading is, over quiet section headings and runs of rows that
 * settings-system.css joins into one soft card.
 */

function classes(...names: Array<string | false | undefined>): string {
  return names.filter(Boolean).join(' ')
}

/**
 * The stage's header bar, which the Settings shell owns. A page puts two
 * things there: its way back, when it was opened from inside another page,
 * and a small copy of its title that the bar shows once the page's own title
 * has scrolled away.
 */
export const SettingsHeadSlot = createContext<HTMLElement | null>(null)

/**
 * Marks the strip by how far the page has scrolled under it: its rule once
 * the page has moved at all, the title's copy once the page's own title is
 * gone. Set on the element, so a scroll renders nothing.
 */
export function markSettingsHead(head: HTMLElement, scrollTop: number): void {
  head.toggleAttribute('data-scrolled', scrollTop > 6)
  head.toggleAttribute('data-titled', scrollTop > 44)
}

/** A page opened from inside a tab, and the page it returns to. */
export type SettingsBack = { label: string; onBack: () => void }

/** Elements that answer Escape themselves before a page may go back. */
const OWNS_ESCAPE = '[role="menu"], [role="listbox"], [role="dialog"], [role="alertdialog"], form'

/**
 * The tab itself: its title (the nav label), an optional line under it and
 * actions on the title's line. A page opened from inside a tab (`back`) has a
 * back button in the stage's header bar, opens at its top with focus on its
 * title, and goes back on Escape rather than closing Settings.
 */
export function SettingsPage(props: {
  title: string
  description?: ReactNode
  actions?: ReactNode
  className?: string | undefined
  back?: SettingsBack | undefined
  children: ReactNode
}) {
  const titleId = useId()
  const slot = useContext(SettingsHeadSlot)
  const page = useRef<HTMLElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const back = props.back
  const opened = back !== undefined
  useLayoutEffect(() => {
    if (!opened) return
    const scroller = page.current?.closest<HTMLElement>('.settings__main')
    if (scroller) scroller.scrollTop = 0
    // Its scroll event comes a frame later; the strip must not show the page
    // it replaced as scrolled until then.
    if (slot) markSettingsHead(slot, 0)
    heading.current?.focus({ preventScroll: true })
  }, [opened, slot])
  const goBack = (event: KeyboardEvent<HTMLElement>) => {
    if (!back || event.key !== 'Escape' || event.defaultPrevented) return
    if (event.nativeEvent.isComposing) return
    // A menu, form or dialog inside the page answers first; Settings itself, around it, does not.
    const owner = event.target instanceof Element ? event.target.closest(OWNS_ESCAPE) : null
    if (owner && !owner.contains(event.currentTarget)) return
    event.preventDefault()
    back.onBack()
  }
  const backButton = back ? (
    <button
      className="set-page__back"
      type="button"
      aria-label={`Back to ${back.label}`}
      onClick={back.onBack}
    >
      <ArrowLeft size={14} aria-hidden />
      {back.label}
    </button>
  ) : null
  return (
    <section
      className={classes('settings__panel set-page', props.className)}
      aria-labelledby={titleId}
      onKeyDown={back ? goBack : undefined}
      ref={page}
    >
      {slot
        ? createPortal(
            <>
              {backButton}
              <span className="set-page__bar-title" aria-hidden>
                {props.title}
              </span>
            </>,
            slot,
          )
        : null}
      {backButton && !slot ? <div className="set-page__back-row">{backButton}</div> : null}
      <header className="set-page__head">
        <div className="set-page__heading">
          <h1
            className="settings__title"
            id={titleId}
            ref={heading}
            tabIndex={opened ? -1 : undefined}
          >
            {props.title}
          </h1>
          {props.description ? <p className="set-page__description">{props.description}</p> : null}
        </div>
        {props.actions ? <div className="set-page__actions">{props.actions}</div> : null}
      </header>
      {props.children}
    </section>
  )
}

/**
 * A run of rows under a quiet heading, with an optional note and one quiet
 * action. A section without a visible heading can still be named for
 * assistive technology with `label`.
 */
export function SettingsSection(props: {
  title?: ReactNode
  searchId?: string | undefined
  label?: string | undefined
  note?: ReactNode
  action?: ReactNode
  children: ReactNode
}) {
  const titleId = useId()
  const titled = props.title !== undefined
  return (
    <section
      data-settings-id={props.searchId}
      className="set-section"
      aria-labelledby={titled ? titleId : undefined}
      aria-label={titled ? undefined : props.label}
    >
      {titled || props.action ? (
        <div className="set-section__head">
          {titled ? (
            <h2 className="set-section__title" id={titleId}>
              {props.title}
            </h2>
          ) : null}
          {props.action ? <div className="set-section__action">{props.action}</div> : null}
        </div>
      ) : null}
      {props.note ? <p className="set-section__note">{props.note}</p> : null}
      {props.children}
    </section>
  )
}

export type SettingsRowTone = 'muted' | 'active' | 'error'

/**
 * One setting: its name with an optional note under it, and the value at the
 * far edge. Rows that follow one another join into one card. The span between
 * name and value draws nothing at rest; a row that shows work in flight
 * (recording a shortcut) runs a line along it.
 */
export function SettingsRow(props: {
  name: ReactNode
  searchId?: string | undefined
  note?: ReactNode
  tone?: SettingsRowTone | undefined
  className?: string | undefined
  children?: ReactNode
}) {
  return (
    <div
      className={classes('set-row', props.className)}
      data-tone={props.tone}
      data-settings-id={props.searchId}
    >
      <p className="set-row__name">{props.name}</p>
      <span className="set-leader" aria-hidden />
      <div className="set-row__value">{props.children}</div>
      {props.note ? <p className="set-row__note">{props.note}</p> : null}
    </div>
  )
}

/** A page-level message above the rows it concerns. A row-level error stays a RowIssue. */
export function SettingsNotice(props: {
  tone: 'info' | 'progress' | 'error'
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <div
      className="set-notice"
      data-notice-tone={props.tone}
      role={props.tone === 'error' ? 'alert' : 'status'}
    >
      <NoticeBody
        tone={props.tone}
        actions={props.action ? <div className="set-notice__action">{props.action}</div> : null}
      >
        {props.children}
      </NoticeBody>
    </div>
  )
}

// Fixed per position: a placeholder that reshuffles between renders jitters.
const ENTITY_SKELETON_NAME_WIDTHS = [112, 148, 88] as const
const ENTITY_SKELETON_DETAIL_WIDTHS = [236, 184, 212] as const

/**
 * Listed entities (skills, MCP servers) before their list arrives: each row
 * a name, a status at its end and one detail line, announced as `label`.
 */
export function SettingsEntitySkeleton(props: { label: string; rows?: number | undefined }) {
  return (
    <SkeletonStatus label={props.label}>
      {Array.from({ length: props.rows ?? 3 }, (_, index) => {
        const at = index % ENTITY_SKELETON_NAME_WIDTHS.length
        return (
          <div className="set-entity" key={index} aria-hidden>
            <div className="set-entity__main">
              <div className="set-entity__head">
                <Skeleton width={ENTITY_SKELETON_NAME_WIDTHS[at]} height={11} />
                <span className="set-leader" />
                <Skeleton width={52} height={9} />
              </div>
              <Skeleton
                className="set-entity__skeleton-detail"
                width={ENTITY_SKELETON_DETAIL_WIDTHS[at]}
                height={8}
              />
            </div>
          </div>
        )
      })}
    </SkeletonStatus>
  )
}

/** Nothing to list yet: the app's one empty state, where the rows would start. */
export function SettingsEmpty(props: {
  icon?: ReactNode
  title: ReactNode
  detail?: ReactNode
  action?: ReactNode
}) {
  return (
    <EmptyState className="set-empty" icon={props.icon} title={props.title} detail={props.detail}>
      {props.action}
    </EmptyState>
  )
}
