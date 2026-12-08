/**
 * Settings › Skills, under the host's own "Skills and commands" group (Claude Code's, read
 * from its folders): every agent's skills for the project as TasteCode's server finds them,
 * and the skills that come with TasteCode, which every agent's chats can use. Built from the
 * page's own parts (a sheet, rows that open downwards to what they are, a form that unfolds
 * in the tray), so the groups read as one page.
 *
 * One agent at a time, picked from the chip in the heading (Connections shows the same one).
 * A skill turns on or off with the switch beside its row where the agent lets TasteCode
 * change it; one can be installed into the project from a folder (the desktop's folder
 * picker asks for it; in a plain browser its path is typed). Answered by the engine's
 * `skills` service (engine/skills/service.ts), as the classic client's Settings › Skills did.
 */
import { useEffect, useState } from 'react'
import type { AgentSkill, AgentSkillsState } from '@yolren/contracts'
import { AgentPicker } from '../features/mcp/AgentPicker'
import {
  installSkill,
  keepAgent,
  keptAgent,
  refreshSkills,
  setSkill,
  unwatchSkills,
  useAgentSkills,
  watchSkills,
} from '../features/mcp/store'
import { host } from '../host'
import { FolderPlusIcon, RefreshIcon, RunningIcon, ToolIcon } from '../icons'
import { ChevronIcon } from '../pages/NavIcons'
import { Field, Heading } from '../Settings'
import { Tip } from '../Tip'
import '../styles/features/mcp.css'

/** The product's name, until the shared brand constant lands (panels' `src/product.ts`). */
const PRODUCT_NAME = 'TasteCode'

const MAC = navigator.userAgent.includes('Mac')

function SkillRow({
  skill,
  state,
  toggle,
}: {
  skill: AgentSkill
  state: AgentSkillsState
  toggle: boolean
}) {
  const [open, setOpen] = useState(false)
  const [on, setOn] = useState(skill.on)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // The list's word wins once it changes (a push, a read again).
  const [seen, setSeen] = useState(skill.on)
  if (seen !== skill.on) {
    setSeen(skill.on)
    setOn(skill.on)
  }
  const flip = async () => {
    setBusy(true)
    setError('')
    setOn(!on)
    const done = await setSkill(state.agent, state.cwd, skill.id, !on)
    setBusy(false)
    if (!done.ok) {
      setOn(on)
      setError(done.error ?? 'It couldn’t be changed.')
      setOpen(true)
    }
  }
  return (
    <div className="yl-set__account" data-open={open || undefined}>
      <div className="yl-set__line">
        <button
          className="yl-set__row yl-set__row--two"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <span className="yl-set__icon">
            <ToolIcon />
          </span>
          <span className="yl-set__words">
            <span className="yl-set__name">{skill.name}</span>
            {skill.description && <span className="yl-set__about">{skill.description}</span>}
          </span>
          {skill.missing.length > 0 ? (
            <span className="yl-set__state" data-high="">
              Needs {skill.missing[0]!.dependency}
            </span>
          ) : (
            !toggle && !skill.on && <span className="yl-set__state">Off</span>
          )}
          <ChevronIcon className="yl-dd__chevron" />
        </button>
        {toggle && (
          <button
            type="button"
            className="f-mcp-switch"
            role="switch"
            aria-checked={on}
            aria-label={`${skill.name} for ${state.agents.find((one) => one.id === state.agent)?.name ?? 'this agent'}`}
            disabled={busy}
            onClick={() => void flip()}
          >
            <span className="yl-switch" data-on={on ? '' : undefined} aria-hidden />
          </button>
        )}
      </div>
      <div className="yl-acc" data-open={open || undefined} inert={!open}>
        <div className="yl-acc__inner">
          <div className="yl-set__detail">
            {skill.description && <p className="yl-set__note">{skill.description}</p>}
            {skill.missing.map((one) => (
              <p key={one.dependency} className="yl-set__note yl-set__note--error">
                It needs {one.dependency}: {one.message}
              </p>
            ))}
            {error && <p className="yl-set__note yl-set__note--error">{error}</p>}
            <p className="yl-set__note">
              {skill.path ? (
                <span className="yl-set__path">{skill.path}</span>
              ) : (
                'Kept by the agent itself.'
              )}
            </p>
          </div>
        </div>
      </div>
    </div>
  )
}

/** Installs a skill from a folder: the system's picker asks for it, or its path is typed. */
function Install({
  state,
  onDone,
}: {
  state: AgentSkillsState
  onDone: (text: string) => void
}) {
  const [typing, setTyping] = useState(false)
  const [folder, setFolder] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const agentName = state.agents.find((one) => one.id === state.agent)?.name ?? ''
  const install = async (typed?: string) => {
    if (busy) return
    setBusy(true)
    setError('')
    const done = await installSkill(state.agent, state.cwd, typed)
    setBusy(false)
    if (!done.ok) return setError(done.error ?? 'It couldn’t be installed.')
    if (!done.name) return
    setTyping(false)
    setFolder('')
    onDone(`Installed ${done.name}. ${agentName}’s chats in this project can use it.`)
  }
  return (
    <>
      <button
        className="yl-set__add"
        aria-expanded={state.picker ? undefined : typing}
        disabled={busy && state.picker}
        onClick={() => {
          setError('')
          if (state.picker) void install()
          else setTyping(!typing)
        }}
      >
        <span
          className="yl-set__icon yl-set__plus"
          data-open={(!state.picker && typing) || undefined}
        >
          {busy && state.picker ? <RunningIcon kind="chase" /> : <FolderPlusIcon />}
        </span>
        {busy && state.picker ? 'Installing…' : 'Install from a folder…'}
      </button>
      {state.picker ? (
        error && <p className="yl-set__note yl-set__note--error f-mcp-tray-error">{error}</p>
      ) : (
        <div className="yl-acc" data-open={typing || undefined} inert={!typing}>
          <div className="yl-acc__inner">
            <form
              className="yl-set__form"
              onSubmit={(e) => {
                e.preventDefault()
                if (folder.trim()) void install(folder.trim())
              }}
            >
              <Field
                label="The skill’s folder, with its SKILL.md"
                value={folder}
                mono
                placeholder={MAC ? '~/skills/release-notes' : 'D:\\skills\\release-notes'}
                focus={typing}
                onChange={setFolder}
              />
              <div className="yl-set__form-row yl-set__form-row--foot">
                <span className="f-mcp-for">Copied into this project, for {agentName}</span>
                <button
                  className="yl-set__btn yl-set__submit"
                  data-ink=""
                  type="submit"
                  disabled={!folder.trim() || busy}
                >
                  {busy && <RunningIcon kind="chase" />}
                  Install
                </button>
              </div>
              {error && <p className="yl-set__note yl-set__note--error">{error}</p>}
            </form>
          </div>
        </div>
      )}
    </>
  )
}

export function SkillList({ cwd, project }: { cwd: string; project: string | null }) {
  const state = useAgentSkills()
  const [agent, setAgent] = useState(keptAgent)
  const [made, setMade] = useState('')

  useEffect(() => {
    if (host.engine) watchSkills(agent, cwd)
  }, [agent, cwd])
  useEffect(() => () => void (host.engine && unwatchSkills()), [])

  if (!host.engine || !state) return null
  const current = state.cwd === cwd ? state : null
  const agentName = state.agents.find((one) => one.id === state.agent)?.name ?? ''
  const pick = (id: string) => {
    keepAgent(id)
    setAgent(id)
    setMade('')
  }

  return (
    <>
      <Heading title="Every agent’s skills">
        <span className="f-mcp-tools-head">
          <AgentPicker agents={state.agents} value={state.agent} onPick={pick} />
          <button
            className="yl-tool yl-set__spin"
            aria-label="Read again"
            data-spinning={current?.loading || undefined}
            disabled={!cwd || !state.agent}
            onClick={refreshSkills}
          >
            <RefreshIcon />
            <Tip label="Read again" end />
          </button>
        </span>
      </Heading>
      <p className="yl-set__hint">
        {agentName
          ? `The skills ${agentName} finds${project ? ` in ${project}` : ''}. One that’s off stays in its folder, but ${agentName}’s chats don’t use it.`
          : `Each agent’s skills, as ${PRODUCT_NAME} finds them.`}
      </p>
      <div className="yl-set__sheet">
        <div className="yl-set__card">
          {!state.agentsKnown ? (
            <p className="yl-set__loading">
              <RunningIcon kind="chase" />
              Looking for your agents…
            </p>
          ) : !state.agent ? (
            <p className="yl-set__loading">No agent is installed yet.</p>
          ) : !cwd ? (
            <p className="yl-set__loading">Pick a project in the sidebar first.</p>
          ) : !current?.known ? (
            current?.error ? (
              <p className="yl-set__loading">{current.error}</p>
            ) : (
              <p className="yl-set__loading">
                <RunningIcon kind="chase" />
                Asking {agentName}…
              </p>
            )
          ) : !current.listed ? (
            <p className="yl-set__loading">
              {agentName}’s own skills load in its chats, but can’t be shown here.
            </p>
          ) : current.skills.length === 0 ? (
            <p className="yl-set__loading">{current.error || 'No skills in this project yet.'}</p>
          ) : (
            current.skills.map((skill) => (
              <SkillRow
                key={`${state.agent}:${skill.id}`}
                skill={skill}
                state={current}
                toggle={current.can.toggle}
              />
            ))
          )}
        </div>
        {made && (
          <div className="yl-set__made" key={made}>
            <span>{made}</span>
          </div>
        )}
        {current?.known && current.can.install && (
          <Install key={`install:${state.agent}`} state={current} onDone={setMade} />
        )}
      </div>
      {current?.known && current.error && current.skills.length > 0 && (
        <p className="yl-set__hint yl-set__hint--after f-mcp-error">{current.error}</p>
      )}
      {current?.problems.map((problem) => (
        <p key={`${problem.path}:${problem.message}`} className="yl-set__hint f-mcp-error">
          Couldn’t read <span className="yl-set__path">{problem.path}</span>: {problem.message}
        </p>
      ))}
      {current?.known && current.included.length > 0 && (
        <>
          <Heading title={`Included with ${PRODUCT_NAME}`} />
          <p className="yl-set__hint">
            Every agent’s chats can use these. An agent opens one only when the task calls for
            it.
          </p>
          <div className="yl-set__sheet">
            <div className="yl-set__card">
              {current.included.map((skill) => (
                <SkillRow key={skill.id} skill={skill} state={current} toggle={false} />
              ))}
            </div>
          </div>
        </>
      )}
    </>
  )
}
