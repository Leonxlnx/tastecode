import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { IconX as X } from '@tabler/icons-react'
import {
  ProjectDesignSchema,
  TASTE_TEXT_MAX_CHARACTERS,
  TasteProfileSchema,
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
 * What TasteCode remembers for the user so they do not explain it to every
 * agent again: their own taste profile, which every chat reads, and design
 * notes per project. Both show the user's text, the facts agents saved (each
 * one deletable) and how much of it a chat gets. One switch turns all of it off.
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
  // A server from before these methods answers with nothing usable: the page goes without them.
  const [unavailable, setUnavailable] = useState(false)
  const [switching, setSwitching] = useState(false)
  const titleId = useId()

  useEffect(() => {
    let cancelled = false
    const load = () => {
      void Promise.resolve()
        .then(() => transport.request('taste.profile', {}))
        .then((reply) => {
          if (cancelled) return
          const next = TasteProfileSchema.safeParse(reply)
          if (!next.success) {
            setUnavailable(true)
            return
          }
          setUnavailable(false)
          setProfile(next.data)
          setError(undefined)
        })
        .catch((cause: unknown) => {
          if (!cancelled) setError(message(cause))
        })
    }
    load()
    // An agent saved a fact, or another window edited the profile.
    const off = transport.on('taste.changed', (change) => {
      if (change?.projectPath === undefined) load()
    })
    return () => {
      cancelled = true
      if (typeof off === 'function') off()
    }
  }, [transport])

  /** Whether the change went through; a failure is shown above the rows. */
  const change = async (request: () => Promise<unknown>): Promise<boolean> => {
    setError(undefined)
    try {
      const next = TasteProfileSchema.safeParse(await request())
      if (!next.success) throw new Error('The taste profile could not be saved.')
      setProfile(next.data)
      return true
    } catch (cause) {
      setError(message(cause))
      return false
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
              What agents know about you and how you like things. Every chat reads it.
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
                  ? 'Agents read your taste and each project’s design notes, and save what they learn.'
                  : 'Agents get none of it and cannot add to it. Your notes stay here.'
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
            <NotesEditor
              label="About you"
              placeholder="How you like interfaces to look, fonts and colours you like or avoid, how you want answers, the tools you use."
              saved={profile.text}
              hint={
                !profile.enabled
                  ? OFF_HINT
                  : profile.promptWords > 0
                    ? `Each chat gets about ${profile.promptWords} ${profile.promptWords === 1 ? 'word' : 'words'} of this, saved facts included.`
                    : 'Nothing goes to chats yet.'
              }
              onSave={(text) => change(() => transport.request('taste.updateProfile', { text }))}
            />
            <SavedFacts
              facts={profile.facts}
              empty="Nothing yet. Agents save short facts about you here as they learn them."
              onForget={(fact) =>
                change(() => transport.request('taste.forgetFact', { id: fact.id }))
              }
            />
          </>
        ) : error ? null : (
          <SkeletonStatus label="Loading taste profile…">
            <SkeletonRows rows={2} />
          </SkeletonStatus>
        )}
      </section>
      <ProjectDesignSettings
        transport={transport}
        projects={props.projects}
        projectPath={props.projectPath}
        enabled={profile?.enabled}
      />
    </>
  )
}

function ProjectDesignSettings(props: {
  transport: Transport
  projects?: readonly TasteProject[] | undefined
  projectPath?: string | undefined
  /** The profile's switch, which covers these notes too; undefined until it is known. */
  enabled: boolean | undefined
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

  useEffect(() => {
    if (selected === undefined) return
    let cancelled = false
    setDesign(undefined)
    const load = () => {
      void Promise.resolve()
        .then(() => transport.request('taste.project', { projectPath: selected }))
        .then((reply) => {
          if (cancelled) return
          const next = ProjectDesignSchema.safeParse(reply)
          if (!next.success) throw new Error('The design notes could not be read.')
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

  const change = async (request: () => Promise<unknown>): Promise<boolean> => {
    setError(undefined)
    try {
      const next = ProjectDesignSchema.safeParse(await request())
      if (!next.success) throw new Error('The design notes could not be saved.')
      // The answer of a project the user has since left is not this one's.
      if (next.data.projectPath === selected) setDesign(next.data)
      return true
    } catch (cause) {
      setError(message(cause))
      return false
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
            project read it.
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
              options={projects.map((project) => ({
                value: project.path,
                label: projectName(project),
              }))}
              onChange={(value) => {
                setError(undefined)
                setChosen(value)
              }}
            />
          </SettingsRow>
          {error ? <SettingsNotice tone="error">{error}</SettingsNotice> : null}
          {current ? (
            <>
              <NotesEditor
                // A draft belongs to the project it was typed for.
                key={selected}
                label="Design notes"
                placeholder="The project’s brand, palette, type and components, and what to avoid."
                saved={current.text}
                hint={
                  props.enabled === false
                    ? OFF_HINT
                    : current.promptWords > 0
                      ? `Each chat in this project gets about ${current.promptWords} ${current.promptWords === 1 ? 'word' : 'words'} of this, saved facts included.`
                      : 'Nothing goes to this project’s chats yet.'
                }
                onSave={(text) =>
                  change(() =>
                    transport.request('taste.updateProject', { projectPath: selected, text }),
                  )
                }
              />
              <SavedFacts
                facts={current.facts}
                empty="Nothing yet. Agents save short facts about this project’s design here."
                onForget={(fact) =>
                  change(() =>
                    transport.request('taste.forgetProjectFact', {
                      projectPath: selected,
                      id: fact.id,
                    }),
                  )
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

const OFF_HINT = 'Chats get none of this while the taste profile is off.'

/**
 * The user's own text and its Save button. What the server kept replaces the
 * field after a save, and a change from elsewhere replaces it only while the
 * user has not typed over it.
 */
function NotesEditor(props: {
  label: string
  placeholder: string
  saved: string
  hint: string
  /** Resolves to whether the text was saved. */
  onSave: (text: string) => Promise<boolean>
}) {
  const [draft, setDraft] = useState(props.saved)
  const [saving, setSaving] = useState(false)
  const shown = useRef(props.saved)
  useEffect(() => {
    const before = shown.current
    shown.current = props.saved
    setDraft((current) => (current === before ? props.saved : current))
  }, [props.saved])
  const dirty = draft !== props.saved

  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (!dirty || saving) return
    setSaving(true)
    // The field shows what was sent until the kept text arrives in its place.
    shown.current = draft
    // A draft that could not be saved is the user's again, not something to replace.
    if (!(await props.onSave(draft))) shown.current = props.saved
    setSaving(false)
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
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
        <small className="set-form__hint">{props.hint}</small>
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
  facts: readonly TasteFact[]
  empty: string
  onForget: (fact: TasteFact) => Promise<boolean>
}) {
  const [forgetting, setForgetting] = useState<ReadonlySet<string>>(new Set())
  const forget = async (fact: TasteFact) => {
    setForgetting((current) => new Set(current).add(fact.id))
    await props.onForget(fact)
    setForgetting((current) => {
      const next = new Set(current)
      next.delete(fact.id)
      return next
    })
  }
  return (
    <SettingsSection title="Saved by agents" note={props.facts.length ? undefined : props.empty}>
      {props.facts.map((fact) => (
        <SettingsRow key={fact.id} name={fact.text}>
          <SettingsMeta>{factDay(fact.date)}</SettingsMeta>
          <button
            className="set-button set-button--quiet set-button--icon"
            type="button"
            aria-label={`Delete: ${fact.text}`}
            title="Delete"
            disabled={forgetting.has(fact.id)}
            onClick={() => void forget(fact)}
          >
            <X size={14} aria-hidden />
          </button>
        </SettingsRow>
      ))}
    </SettingsSection>
  )
}

const DAY = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })

/** A saved fact's YYYY-MM-DD as a date in the user's own format. */
export function factDay(date: string): string {
  const [year, month, day] = date.split('-').map(Number)
  if (!year || !month || !day) return date
  return DAY.format(new Date(year, month - 1, day))
}

function projectName(project: TasteProject): string {
  return project.name ?? project.path.split(/[\\/]/).filter(Boolean).pop() ?? project.path
}

function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}
