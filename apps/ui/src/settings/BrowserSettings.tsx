/**
 * Settings › Browser: the browser you already use, then the in-app Browser's extensions and what
 * sites may use. Built from Settings' own sheets, rows and switches, as Skills is:
 *
 * - Your own browser: the ways into it for your agents (OwnBrowser.tsx).
 * - History: the pages you opened (BrowserHistory.tsx).
 * - Extensions: each unpacked Chrome extension a row with its switch; the row opens to Remove
 *   (asked first in place). "Add unpacked extension" picks a folder in the shell, which copies
 *   it into the app's data folder and loads it into the Browser's session only.
 * - Sites: each site that asked for the camera, microphone or notifications, with what it was
 *   given, and Forget, so it asks again.
 *
 * A group with nothing in it says in one line what comes there, its words where the rows' are.
 * Desktop app only: the shell keeps both (apps/desktop browser-profile.ts).
 */
import { Fold, FoldEach } from '../Fold'
import { Acts } from './Acts'
import { useEffect, useRef, useState } from 'react'
import { CameraIcon, GlobeIcon, PlusIcon, RunningIcon, ToolIcon, TrashIcon } from '../icons'
import { ChevronIcon } from '../pages/NavIcons'
import {
  browserShell,
  type BrowserExtension,
  type ExtensionsAnswer,
  type SitePermissionEntry,
} from '../features/browser/shell'
import { forgetVisits } from '../features/browser/history'
import { Heading } from '../Settings'
import { BrowserHistory } from './BrowserHistory'
import { OwnBrowser } from './OwnBrowser'
import { Sign } from './parts'
import { useEscapeCloses } from './escape'
import '../styles/features/browser-page.css'

const NONE: never[] = []
/** As long as an extension's words may be to stand in its row whole. */
const ROW_WORDS = 60

const KIND_WORDS = { camera: 'Camera', microphone: 'Microphone', notifications: 'Notifications' }

function ExtensionRow({
  extension,
  onAnswer,
}: {
  extension: BrowserExtension
  onAnswer: (answer: Promise<ExtensionsAnswer> | undefined) => void
}) {
  const shell = browserShell()
  const [open, setOpen] = useState(false)
  const [removing, setRemoving] = useState(false)
  useEscapeCloses(removing, () => setRemoving(false))
  const about = extension.error
    ? `Didn’t load: ${extension.error}`
    : [extension.version && `Version ${extension.version}`, extension.description]
        .filter(Boolean)
        .join(' · ')
  return (
    <div className="yl-set__account" data-open={open || undefined}>
      <div className="yl-set__line" data-big="">
        <button
          className="yl-set__row yl-set__row--two"
          aria-expanded={open}
          onClick={() => {
            setOpen(!open)
            setRemoving(false)
          }}
        >
          <span className="yl-set__icon">
            <ToolIcon />
          </span>
          <span className="yl-set__words">
            <span className="yl-set__name" title={extension.name}>
              {extension.name}
            </span>
            {about && (
              <span
                className="yl-set__about"
                data-high={extension.error ? '' : undefined}
                title={about}
              >
                {about}
              </span>
            )}
          </span>
          <ChevronIcon className="yl-dd__chevron" />
        </button>
        <button
          className="f-bpage-switch"
          role="switch"
          aria-checked={extension.enabled}
          aria-label={`${extension.name} on`}
          onClick={() =>
            onAnswer(shell.setBrowserExtensionEnabled?.(extension.folder, !extension.enabled))
          }
        >
          <span className="yl-switch" data-on={extension.enabled ? '' : undefined} aria-hidden />
        </button>
      </div>
      <div className="yl-acc" data-open={open || undefined} inert={!open}>
        <div className="yl-acc__inner">
          <div className="yl-set__detail">
            {/* The row has a short one in full, and cuts a longer one. */}
            {about.length > ROW_WORDS && <p className="yl-set__note">{about}</p>}
            {removing ? (
              <Acts at="asks">
                <span>Remove {extension.name}?</span>
                <button className="yl-set__btn" onClick={() => setRemoving(false)}>
                  Cancel
                </button>
                <button
                  className="yl-set__btn"
                  data-ink=""
                  onClick={() => onAnswer(shell.removeBrowserExtension?.(extension.folder))}
                >
                  Remove
                </button>
              </Acts>
            ) : (
              <Acts at="acts">
                <button className="yl-set__btn" onClick={() => setRemoving(true)}>
                  Remove
                </button>
              </Acts>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

function siteWords(entry: SitePermissionEntry): string {
  return (Object.keys(KIND_WORDS) as (keyof typeof KIND_WORDS)[])
    .filter((kind) => entry.permissions[kind])
    .map(
      (kind) =>
        `${KIND_WORDS[kind]} ${entry.permissions[kind] === 'allow' ? 'allowed' : 'blocked'}`,
    )
    .join(' · ')
}

/** Read once and kept: the page is whole the moment it comes up again. */
let known: { extensions: BrowserExtension[] | null; sites: SitePermissionEntry[] | null } = {
  extensions: null,
  sites: null,
}

export function BrowserSettings({ onLeave = () => {} }: { onLeave?: () => void }) {
  const shell = browserShell()
  const [extensions, setExtensions] = useState(known.extensions)
  const [sites, setSites] = useState(known.sites)
  useEffect(() => {
    known = { extensions, sites }
  }, [extensions, sites])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [clearing, setClearing] = useState<'ask' | 'busy' | 'done' | 'failed' | null>(null)
  const asksClear = clearing === 'ask' || clearing === 'busy'
  const clear = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    let live = true
    const shell = browserShell()
    void shell
      .browserExtensions?.()
      .then((answer) => live && setExtensions(answer.extensions))
      .catch(() => live && setExtensions([]))
    void shell
      .browserSitePermissions?.()
      .then((list) => live && setSites(list))
      .catch(() => live && setSites([]))
    return () => {
      live = false
    }
  }, [])

  const take = (answer: Promise<ExtensionsAnswer> | undefined) => {
    if (!answer) return
    setBusy(true)
    void answer
      .then((next) => {
        setExtensions(next.extensions)
        setError(next.error ?? '')
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)))
      .finally(() => setBusy(false))
  }

  /** The question is answered: the keyboard goes back to the row that asked. */
  const answerClear = (next: 'busy' | null) => {
    setClearing(next)
    clear.current?.focus({ preventScroll: true })
  }
  useEscapeCloses(clearing === 'ask', () => answerClear(null))
  const clearData = () =>
    void shell
      .clearBrowserData?.()
      .then(
        () => {
          forgetVisits()
          setClearing('done')
        },
        () => setClearing('failed'),
      )
      // Clearing forgets the sites' permissions first, also when a session could not be cleared:
      // the list says what is left.
      .then(() => shell.browserSitePermissions?.())
      .then((list) => list && setSites(list))
      .catch(() => {})

  return (
    <>
      <OwnBrowser />
      <BrowserHistory onLeave={onLeave} />
      <Heading title="Chrome extensions" />
      <div className="yl-set__sheet">
        <div className="yl-set__card">
          <Fold>
            {extensions === null ? (
              <p className="yl-set__loading">
                <RunningIcon kind="chase" />
                Reading them…
              </p>
            ) : null}
          </Fold>
          <FoldEach items={extensions ?? NONE} keyOf={(extension) => extension.folder}>
            {(extension) => <ExtensionRow extension={extension} onAnswer={take} />}
          </FoldEach>
        </div>
        <Fold>{error && <p className="yl-set__note">{error}</p>}</Fold>
        <button
          className="yl-set__add"
          aria-busy={busy || undefined}
          disabled={busy}
          onClick={() => take(shell.addBrowserExtension?.())}
        >
          <span className="yl-set__icon yl-set__plus">
            <PlusIcon />
          </span>
          Add from a folder…
        </button>
      </div>
      <Heading title="Site permissions" />
      <div className="yl-set__sheet">
        <div className="yl-set__card">
          <Fold>
            {sites === null ? (
              <p className="yl-set__loading">
                <RunningIcon kind="chase" />
                Reading them…
              </p>
            ) : sites.length === 0 ? (
              <p className="yl-set__loading">
                <Sign>
                  <CameraIcon />
                </Sign>
                Sites that ask for your camera, microphone or notifications show up here.
              </p>
            ) : null}
          </Fold>
          <FoldEach items={sites ?? NONE} keyOf={(entry) => entry.site}>
            {(entry) => (
              <div className="yl-set__line" data-big="">
                <span className="yl-set__row yl-set__row--two">
                  <span className="yl-set__icon">
                    <GlobeIcon />
                  </span>
                  <span className="yl-set__words">
                    <span className="yl-set__name" title={entry.site}>
                      {entry.site.replace(/^https:\/\//, '')}
                    </span>
                    <span className="yl-set__about" title={siteWords(entry)}>
                      {siteWords(entry)}
                    </span>
                  </span>
                </span>
                <button
                  className="yl-set__btn"
                  onClick={() =>
                    void shell
                      .forgetBrowserSite?.(entry.site)
                      .then(setSites)
                      .catch(() => {})
                  }
                >
                  Forget
                </button>
              </div>
            )}
          </FoldEach>
        </div>
      </div>
      <Heading title="Browsing data" />
      <div className="yl-set__sheet">
        {/* It stays while it asks under itself, so the keyboard stays on it as well. */}
        <button
          ref={clear}
          className="yl-set__add"
          aria-expanded={asksClear}
          onClick={() => clearing !== 'busy' && setClearing(asksClear ? null : 'ask')}
        >
          <span className="yl-set__icon">
            <TrashIcon />
          </span>
          Clear browsing data
          {clearing === 'done' && <span className="yl-set__end">Cleared</span>}
        </button>
        <Fold>
          {asksClear && (
            <div className="yl-set__detail">
              <div className="yl-set__ask">
                <span>Sign out of every site, and clear their data and your history?</span>
                <button
                  className="yl-set__btn"
                  disabled={clearing === 'busy'}
                  onClick={() => answerClear(null)}
                >
                  Cancel
                </button>
                <button
                  className="yl-set__btn"
                  data-ink=""
                  disabled={clearing === 'busy'}
                  onClick={() => {
                    answerClear('busy')
                    clearData()
                  }}
                >
                  {clearing === 'busy' && <RunningIcon kind="chase" />}
                  Clear
                </button>
              </div>
            </div>
          )}
        </Fold>
        <Fold>
          {clearing === 'failed' && (
            <p className="yl-set__note yl-set__note--error" role="alert">
              Not everything could be cleared. Try again.
            </p>
          )}
        </Fold>
      </div>
    </>
  )
}
