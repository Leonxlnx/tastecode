import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { IconX as X } from '@tabler/icons-react'
import {
  ProjectDesignSchema,
  TASTE_TEXT_MAX_CHARACTERS,
  TasteProfileSchema,
  isCalendarDay,
  type ProjectDesign,
  type TasteFact,
  type TasteProfile,
} from '@harness/contracts'
import type { Transport } from '../transport.js'
import { AppSelect } from './AppSelect.js'
import { SkeletonRows, SkeletonStatus } from './Skeleton.js'
import {
  SettingsEmpty,
  SettingsNotice,
  SettingsRow,
  SettingsSection,
} from './settings/SettingsLayout.js'
import { SettingsMeta } from './SettingsStatus.js'
import '../styles/switch.css'

/** A project the user can keep design notes for. */
export type TasteProject = {
  path: string
  name?: string | undefined
  /** A folder made for a chat without a project; the profile already covers those. */
  chat?: boolean | undefined
}

/**
 * Text typed and not saved yet, by what it is for (the profile, or one
 * project). It outlives the editor: choosing another project, another
 * Settings tab or closing Settings must not throw the user's words away.
 */
const drafts = new Map<string, string>()
const PROFILE_SCOPE = 'profile'
const projectScope = (projectPath: string) => `project:${projectPath}`

/** Forgets every unsaved text; for tests, which share this module. */
export function clearTasteDrafts(): void {
  drafts.clear()
}

/** A server from before the taste methods says so in these words. */
const isUnsupported = (cause: unknown): boolean => /^unknown method\b/i.test(message(cause))

/**
 * What TasteCode remembers for the user so they do not explain it to every
 * agent again: their own taste profile, which every chat reads when it starts,
 * and design notes per project. Both show the user's text, the facts agents
 * saved (each one deletable) and how much of it a chat gets. One switch turns
 * all of it off, and stays usable when a file behind it is broken.
 *
 * A server that does not know the feature leaves nothing here: no section and
 * no error, and the rest of the page as it was.
 */
export function TasteProfileSettings(props: {
  transport: Transport
  projects?: readonly TasteProject[] | undefined
  /** The project open in the app, chosen first. */
  projectPath?: string | undefined
}) {
  const { transport } = props
  const [profile, setProfile] = useState<TasteProfile>()
  const [error, setError] = useState<string>()
  const [unavailable, setUnavailable] = useState(false)
  const [switching, setSwitching] = useState(false)
  const titleId = useId()
  // Replies can arrive out of order; only one sent after the last applied one counts.
  const sent = useRef(0)
  const applied = useRef(0)

  useEffect(() => {
    let cancelled = false
    const load = () => {
      const order = (sent.current += 1)
      void Promise.resolve()
        .then(() => transport.request('taste.profile', {}))
        .then((reply) => {
          if (cancelled || order < applied.current) return
          const next = TasteProfileSchema.safeParse(reply)
          if (!next.success) {
            setUnavailable(true)
            return
          }
          applied.current = order
          setUnavailable(false)
          setProfile(next.data)
          setError(undefined)
        })
        .catch((cause: unknown) => {
          if (cancelled) return
          if (isUnsupported(cause)) setUnavailable(true)
          else setError(message(cause))
        })
    }
    load()
    // An agent saved a fact, or another window edited the profile.
    const off = transport.on('taste.changed', (change) => {
      if (change?.projectPath === undefined) load()
    })
    // Connected again, perhaps to a server that knows the feature now.
    const offState =
      typeof transport.onState === 'function'
        ? transport.onState((state) => {
            if (state === 'open') load()
          })
        : undefined
    return () => {
      cancelled = true
      if (typeof off === 'function') off()
      if (typeof offState === 'function') offState()
    }
  }, [transport])

  /** The profile as the server kept it, or nothing when the change failed; a failure is shown above the rows. */
  const change = async (request: () => Promise<unknown>): Promise<TasteProfile | undefined> => {
    setError(undefined)
    const order = (sent.current += 1)
    try {
      const next = TasteProfileSchema.safeParse(await request())
      if (!next.success) throw new Error('The taste profile could not be saved.')
      if (order >= applied.current) {
        applied.current = order
        setProfile(next.data)
      }
      return next.data
    } catch (cause) {
      setError(message(cause))
      return undefined
    }
  }

  const toggle = async () => {
    if (!profile) return
    setSwitching(true)
    await change(() => transport.request('taste.updateProfile', { enabled: !profile.enabled }))
    setSwitching(false)
  }

  if (unavailable) return null
  return (
    <>
      <section className="profile-section" aria-labelledby={titleId}>
        <div className="profile-section__head">
          <div className="profile-section__heading">
            <h2 className="profile-section__title" id={titleId}>
              Taste
            </h2>
            <p className="profile-section__note">
              What agents know about you and how you like things. Every chat reads it when it
              starts.
            </p>
          </div>
        </div>
        {error ? <SettingsNotice tone="error">{error}</SettingsNotice> : null}
        {profile ? (
          <>
            <SettingsRow
              searchId="taste-profile"
              name="Use taste profile"
              note={
                profile.enabled
                  ? 'Chats you start from now on read your taste and their project’s design notes, and agents save what they learn.'
                  : 'Chats you start from now on get none of it, and agents cannot add to it. A chat that is already open keeps what it was told. Your notes stay here.'
              }
            >
              <button
                className={`switch${profile.enabled ? ' is-on' : ''}`}
                type="button"
                role="switch"
                aria-label="Use taste profile"
                aria-checked={profile.enabled}
                disabled={switching}
                onClick={() => void toggle()}
              >
                <span className="switch__thumb" />
              </button>
            </SettingsRow>
            {profile.error ? (
              <SettingsNotice tone="error">{profile.error}</SettingsNotice>
            ) : (
              <>
                <NotesEditor
                  scope={PROFILE_SCOPE}
                  label="About you"
                  placeholder="How you like interfaces to look, fonts and colours you like or avoid, how you want answers, the tools you use."
                  saved={profile.text}
                  hint={
                    !profile.enabled
                      ? OFF_HINT
                      : profile.promptWords > 0
                        ? `A new chat gets about ${profile.promptWords} ${profile.promptWords === 1 ? 'word' : 'words'} of this, saved facts included.`
                        : 'Nothing goes to chats yet.'
                  }
                  onSave={async (text) =>
                    (await change(() => transport.request('taste.updateProfile', { text })))?.text
                  }
                />
                <SavedFacts
                  scope={PROFILE_SCOPE}
                  facts={profile.facts}
                  empty="Nothing yet. Agents save short facts about your taste here as they learn them."
                  onForget={async (fact) =>
                    (await change(() => transport.request('taste.forgetFact', { id: fact.id }))) !==
                    undefined
                  }
                />
              </>
            )}
          </>
        ) : error ? null : (
          <SkeletonStatus label="Loading taste profile…">
            <SkeletonRows rows={2} />
          </SkeletonStatus>
        )}
      </section>
      {/* Asked for only once the profile answered: an older server is asked once, not twice. */}
      {profile ? (
        <ProjectDesignSettings
          transport={transport}
          projects={props.projects}
          projectPath={props.projectPath}
          enabled={profile.enabled}
        />
      ) : null}
    </>
  )
}

function ProjectDesignSettings(props: {
  transport: Transport
  projects?: readonly TasteProject[] | undefined
  projectPath?: string | undefined
  /** The profile's switch, which covers these notes too. */
  enabled: boolean
}) {
  const { transport } = props
  const projects = (props.projects ?? []).filter((project) => !project.chat)
  const [chosen, setChosen] = useState<string>()
  const selected =
    projects.find((project) => project.path === chosen)?.path ??
    projects.find((project) => project.path === props.projectPath)?.path ??
    projects[0]?.path
  const [design, setDesign] = useState<ProjectDesign>()
  const [error, setError] = useState<string>()
  const titleId = useId()
  // What is on screen now. A reply is for the project it was asked for, and counts
  // only while that project is still the one shown and nothing newer was applied.
  const shown = useRef(selected)
  shown.current = selected
  const sent = useRef(0)
  const applied = useRef(0)

  useEffect(() => {
    if (selected === undefined) return
    let cancelled = false
    setDesign(undefined)
    setError(undefined)
    applied.current = sent.current
    const load = () => {
      const order = (sent.current += 1)
      void Promise.resolve()
        .then(() => transport.request('taste.project', { projectPath: selected }))
        .then((reply) => {
          if (cancelled || order < applied.current) return
          const next = ProjectDesignSchema.safeParse(reply)
          if (!next.success || next.data.projectPath !== selected) {
            throw new Error('The design notes could not be read.')
          }
          applied.current = order
          setDesign(next.data)
          setError(undefined)
        })
        .catch((cause: unknown) => {
          if (!cancelled) setError(message(cause))
        })
    }
    load()
    const off = transport.on('taste.changed', (change) => {
      if (change?.projectPath === selected) load()
    })
    return () => {
      cancelled = true
      if (typeof off === 'function') off()
    }
  }, [transport, selected])

  /**
   * The notes as the server kept them, or nothing when the change failed. The
   * answer and any failure belong to the project the change was made in: when
   * the user has moved on to another one, neither is shown there.
   */
  const change = async (
    projectPath: string,
    request: () => Promise<unknown>,
  ): Promise<ProjectDesign | undefined> => {
    if (shown.current === projectPath) setError(undefined)
    const order = (sent.current += 1)
    try {
      const next = ProjectDesignSchema.safeParse(await request())
      if (!next.success || next.data.projectPath !== projectPath) {
        throw new Error('The design notes could not be saved.')
      }
      if (shown.current === projectPath && order >= applied.current) {
        applied.current = order
        setDesign(next.data)
      }
      return next.data
    } catch (cause) {
      if (shown.current === projectPath) setError(message(cause))
      return undefined
    }
  }
  const current = design?.projectPath === selected ? design : undefined

  return (
    <section className="profile-section" aria-labelledby={titleId}>
      <div className="profile-section__head">
        <div className="profile-section__heading">
          <h2 className="profile-section__title" id={titleId}>
            Project design
          </h2>
          <p className="profile-section__note">
            A project’s brand, palette, type, components and things to avoid. Only chats in that
            project read it, when they start.
          </p>
        </div>
      </div>
      {selected === undefined ? (
        <SettingsEmpty title="Add a project to keep design notes for it." />
      ) : (
        <>
          <SettingsRow searchId="taste-project" name="Project">
            <AppSelect
              className="set-select--inline"
              ariaLabel="Project"
              align="right"
              value={selected}
              options={projectOptions(projects)}
              onChange={setChosen}
            />
          </SettingsRow>
          {error ? <SettingsNotice tone="error">{error}</SettingsNotice> : null}
          {current?.error ? (
            <SettingsNotice tone="error">{current.error}</SettingsNotice>
          ) : current ? (
            <>
              <NotesEditor
                // Each project has its own editor, and its own unsaved text.
                key={selected}
                scope={projectScope(selected)}
                label="Design notes"
                placeholder="The project’s brand, palette, type and components, and what to avoid."
                saved={current.text}
                hint={
                  !props.enabled
                    ? OFF_HINT
                    : current.promptWords > 0
                      ? `A new chat in this project gets about ${current.promptWords} ${current.promptWords === 1 ? 'word' : 'words'} of this, saved facts included.`
                      : 'Nothing goes to this project’s chats yet.'
                }
                onSave={async (text) =>
                  (
                    await change(selected, () =>
                      transport.request('taste.updateProject', { projectPath: selected, text }),
                    )
                  )?.text
                }
              />
              <SavedFacts
                key={selected}
                scope={projectScope(selected)}
                facts={current.facts}
                empty="Nothing yet. Agents save short facts about this project’s design here."
                onForget={async (fact) =>
                  (await change(selected, () =>
                    transport.request('taste.forgetProjectFact', {
                      projectPath: selected,
                      id: fact.id,
                    }),
                  )) !== undefined
                }
              />
            </>
          ) : error ? null : (
            <SkeletonStatus label="Loading design notes…">
              <SkeletonRows rows={2} />
            </SkeletonStatus>
          )}
        </>
      )}
    </section>
  )
}

const OFF_HINT = 'New chats get none of this while the taste profile is off.'

/**
 * The user's own text and its Save button. Unsaved text is kept by `scope`
 * while the editor is away. After a save the field shows what the server kept,
 * unless the user has typed on meanwhile; a change from elsewhere replaces the
 * field only while the user has not typed over it.
 */
function NotesEditor(props: {
  scope: string
  label: string
  placeholder: string
  saved: string
  hint: string
  /** Resolves to the text as it was kept, or to nothing when it was not saved. */
  onSave: (text: string) => Promise<string | undefined>
}) {
  const { scope } = props
  const [draft, setDraftState] = useState(() => drafts.get(scope) ?? props.saved)
  const [saving, setSaving] = useState(false)
  const hintId = useId()
  const shown = useRef(props.saved)
  const latest = useRef(draft)
  const setDraft = (value: string, saved: string) => {
    latest.current = value
    if (value === saved) drafts.delete(scope)
    else drafts.set(scope, value)
    setDraftState(value)
  }
  useEffect(() => {
    const before = shown.current
    shown.current = props.saved
    // Not typed over: follow the change. Typed over: the user's text stays.
    if (latest.current === before) setDraft(props.saved, props.saved)
  }, [props.saved])
  const dirty = draft !== props.saved

  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (!dirty || saving) return
    const submitted = draft
    setSaving(true)
    const kept = await props.onSave(submitted)
    setSaving(false)
    if (kept === undefined) return
    // The server tidies the text. Show what it kept, unless the user typed on meanwhile.
    shown.current = kept
    if (latest.current === submitted) setDraft(kept, kept)
    else if (latest.current === kept) drafts.delete(scope)
  }

  return (
    <form className="set-form" onSubmit={(event) => void save(event)}>
      <label className="set-form__wide">
        {props.label}
        <textarea
          className="set-input"
          rows={7}
          maxLength={TASTE_TEXT_MAX_CHARACTERS}
          placeholder={props.placeholder}
          aria-describedby={hintId}
          data-taste-notes={scope}
          value={draft}
          onChange={(event) => setDraft(event.target.value, props.saved)}
        />
        <small className="set-form__hint" id={hintId}>
          {props.hint}
        </small>
      </label>
      <footer className="set-form__actions">
        <button className="set-button" type="submit" disabled={!dirty || saving}>
          {saving ? 'Saving…' : 'Save'}
        </button>
      </footer>
    </form>
  )
}

/** What agents saved, newest first; each fact with its day and a way to delete it. */
function SavedFacts(props: {
  /** The editor these facts sit under, which takes the keyboard when the last one is deleted. */
  scope: string
  facts: readonly TasteFact[]
  empty: string
  /** Resolves to whether the fact was deleted. */
  onForget: (fact: TasteFact) => Promise<boolean>
}) {
  const { scope } = props
  const [forgetting, setForgetting] = useState<ReadonlySet<string>>(new Set())
  const marked = <E extends HTMLElement>(name: 'tasteFact' | 'tasteNotes'): E[] =>
    Array.from(
      document.querySelectorAll<E>(
        name === 'tasteFact' ? '[data-taste-fact]' : '[data-taste-notes]',
      ),
    ).filter((element) => element.dataset[name] === scope)
  // Where the keyboard was when its fact went away: the fact that took its place gets it,
  // and after the last one the text above the list.
  const refocus = useRef<number | undefined>(undefined)
  useEffect(() => {
    const index = refocus.current
    if (index === undefined) return
    refocus.current = undefined
    const buttons = marked<HTMLButtonElement>('tasteFact')
    ;(buttons[Math.min(index, buttons.length - 1)] ?? marked('tasteNotes')[0])?.focus()
  }, [props.facts])

  const forget = async (fact: TasteFact, index: number) => {
    const focused = document.activeElement
    const hadFocus = focused instanceof HTMLElement && focused.dataset['tasteFact'] === scope
    setForgetting((current) => new Set(current).add(fact.id))
    const deleted = await props.onForget(fact)
    if (deleted && hadFocus) refocus.current = index
    setForgetting((current) => {
      const next = new Set(current)
      next.delete(fact.id)
      return next
    })
  }
  return (
    <SettingsSection title="Saved by agents" note={props.facts.length ? undefined : props.empty}>
      {props.facts.map((fact, index) => (
        <SettingsRow key={fact.id} name={fact.text}>
          <SettingsMeta>{factDay(fact.date)}</SettingsMeta>
          <button
            className="set-button set-button--quiet set-button--icon"
            type="button"
            aria-label={`Delete: ${fact.text}`}
            title="Delete"
            data-taste-fact={scope}
            disabled={forgetting.has(fact.id)}
            onClick={() => void forget(fact, index)}
          >
            <X size={14} aria-hidden />
          </button>
        </SettingsRow>
      ))}
    </SettingsSection>
  )
}

const DAY = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })

/**
 * A saved fact's YYYY-MM-DD as a date in the user's own format. A value that
 * is not a real calendar day is shown as it is rather than as some other day.
 */
export function factDay(date: string): string {
  if (!isCalendarDay(date)) return date
  const [year, month, day] = date.split('-').map(Number) as [number, number, number]
  // Built field by field: the constructor reads a year under 100 as 19xx.
  const local = new Date(2000, 0, 1)
  local.setFullYear(year, month - 1, day)
  return DAY.format(local)
}

const folders = (projectPath: string): string[] => projectPath.split(/[\\/]+/).filter(Boolean)

function projectName(project: TasteProject): string {
  return project.name ?? folders(project.path).pop() ?? project.path
}

/** One option per project. Projects that share a name also say where they are. */
function projectOptions(projects: readonly TasteProject[]) {
  const names = new Map<string, number>()
  for (const project of projects) {
    names.set(projectName(project), (names.get(projectName(project)) ?? 0) + 1)
  }
  return projects.map((project) => {
    const name = projectName(project)
    return {
      value: project.path,
      label: (names.get(name) ?? 0) > 1 ? `${name} · ${project.path}` : name,
    }
  })
}

function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}
