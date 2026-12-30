/**
 * Settings › Skills: every agent's skills for the project as TasteCode's server finds them,
 * and the skills that come with TasteCode, which every agent's chats can use; the page's only
 * lists. Built from the page's own parts (a sheet, rows that open downwards to what they are,
 * a form that unfolds in the tray).
 *
 * One agent at a time, picked from the chip in the heading (Connections shows the same one).
 * A skill turns on or off with the switch beside its row where the agent lets TasteCode
 * change it; one can be installed into the project from a folder (the desktop's folder
 * picker asks for it; in a plain browser its path is typed). Answered by the engine's
 * `skills` service (engine/skills/service.ts), as the classic client's Settings › Skills did.
 */
import { Fold } from '../Fold'
import { useEffect, useRef, useState } from 'react'
import type { AgentSkill, AgentSkillsState } from '@yolren/contracts'
import { AgentPicker } from '../features/mcp/AgentPicker'
import { SharedWith, useToolsOf } from '../features/mcp/ToolsOf'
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
import { PRODUCT_NAME } from '../product'
import { PlusIcon, RefreshIcon, RunningIcon, ToolIcon } from '../icons'
import { ChevronIcon } from '../pages/NavIcons'
import { Field, Heading, PageTop } from '../Settings'
import { Nothing, Sign, useInSight } from './parts'
import { Tip } from '../Tip'
import { useEscapeCloses } from './escape'
import { whenCut } from './cut'
import { Looking } from './Looking'
import '../styles/features/mcp.css'
import { possessive } from '../possessive'

/** As long as a skill's words may be to stand in its row whole. */
const ROW_WORDS = 60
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
      <div className="yl-set__line" data-big="">
        <button
          className="yl-set__row yl-set__row--two"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <Sign>
            <ToolIcon />
          </Sign>
          <span className="yl-set__words">
            <span className="yl-set__name" {...whenCut(skill.name)}>
              {skill.name}
            </span>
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
            {/* The row has a short one in full. */}
            {skill.description.length > ROW_WORDS && (
              <p className="yl-set__note">{skill.description}</p>
            )}
            {skill.missing.map((one) => (
              <p key={one.dependency} className="yl-set__note yl-set__note--error">
                It needs {one.dependency}: {one.message}
              </p>
            ))}
            <Fold>{error && <p className="yl-set__note yl-set__note--error">{error}</p>}</Fold>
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
  agentName,
  onDone,
}: {
  state: AgentSkillsState
  agentName: string
  onDone: (text: string) => void
}) {
  const [typing, setTyping] = useState(false)
  const [folder, setFolder] = useState('')
  useEscapeCloses(typing, () => setTyping(false))
  const box = useRef<HTMLFormElement>(null)
  useInSight(box, typing)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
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
    onDone(`Installed ${done.name}. ${possessive(agentName)} chats in this project can use it.`)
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
        {/* A folder, not a plus: it stays still while the form is open (only his + turns). */}
        <span className="yl-set__icon">
          {busy && state.picker ? <RunningIcon kind="chase" /> : <PlusIcon />}
        </span>
        {busy && state.picker ? 'Installing…' : 'Install from a folder…'}
      </button>
      {state.picker ? (
        <Fold>
          {error && <p className="yl-set__note yl-set__note--error f-mcp-tray-error">{error}</p>}
        </Fold>
      ) : (
        <div className="yl-acc" data-open={typing || undefined} inert={!typing}>
          <div className="yl-acc__inner">
            <form
              ref={box}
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
              <Fold>{error && <p className="yl-set__note yl-set__note--error">{error}</p>}</Fold>
            </form>
          </div>
        </div>
      )}
    </>
  )
}

export function SkillList({
  cwd,
  only,
}: {
  cwd: string
  /** The agent whose page this is on: there is none to pick then. */
  only?: string
}) {
  const state = useAgentSkills()
  const [picked, setAgent] = useState(keptAgent)
  const agent = only ?? picked
  const [made, setMade] = useState('')
  const { name: agentName, others, none } = useToolsOf(state, only)

  useEffect(() => {
    if (host.engine) watchSkills(agent, cwd)
  }, [agent, cwd])
  useEffect(() => () => void (host.engine && unwatchSkills()), [])

  if (!host.engine || !state) return null
  const current = state.cwd === cwd ? state : null
  const pick = (id: string) => {
    keepAgent(id)
    setAgent(id)
    setMade('')
  }

  // The project's own and those that come along everywhere, each under its name once there are both.
  const own = current?.skills.filter((one) => one.scope === 'project') ?? []
  const everywhere = current?.skills.filter((one) => one.scope !== 'project') ?? []
  const both = own.length > 0 && everywhere.length > 0
  const first = own.length > 0 ? own : everywhere
  const rows = (skills: typeof first) =>
    current &&
    skills.map((skill) => (
      <SkillRow
        key={`${state.agent}:${skill.id}`}
        skill={skill}
        state={current}
        toggle={current.can.toggle}
      />
    ))
  const listing = !!current?.known && current.listed && current.skills.length > 0

  return (
    <>
      <PageTop title="Skills">
        <span className="f-mcp-tools-head">
          {!only && <AgentPicker agents={state.agents} value={state.agent} onPick={pick} />}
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
      </PageTop>
      {listing && <Heading title={own.length > 0 ? 'In this project' : 'In every project'} />}
      <div className="yl-set__sheet">
        <div className="yl-set__card">
          {!state.agentsKnown ? (
            <Looking className="yl-set__loading" running />
          ) : none ? (
            <Nothing
              of="skills"
              title={
                none === 'missing'
                  ? `${agentName} isn’t installed`
                  : `${agentName} can’t use skills`
              }
            />
          ) : !state.agent ? (
            <Nothing
              of="skills"
              title="No agent is installed yet"
              about="Set one up under Agents."
            />
          ) : !cwd ? (
            <Nothing
              of="skills"
              title="Open a project first"
              about="Every project has its own skills."
            />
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
            <Nothing
              of="skills"
              title={`${possessive(agentName)} skills can’t be shown here`}
              about="It still uses them in its chats."
            />
          ) : current.skills.length === 0 ? (
            <Nothing
              of="skills"
              title="No skills yet"
              about={
                current.error || `A skill teaches ${agentName} how to do one kind of work well.`
              }
            />
          ) : (
            rows(first)
          )}
        </div>
        <Fold>
          {made && (
            <div className="yl-set__made" key={made}>
              <span>{made}</span>
            </div>
          )}
        </Fold>
        {current?.known && current.can.install && (
          <Install
            key={`install:${state.agent}`}
            state={current}
            agentName={agentName}
            onDone={setMade}
          />
        )}
      </div>
      {both && (
        <>
          <Heading title="In every project" />
          <div className="yl-set__sheet">
            <div className="yl-set__card">{rows(everywhere)}</div>
          </div>
        </>
      )}
      {current?.known && current.error && current.skills.length > 0 && (
        <p className="yl-set__hint yl-set__hint--after f-mcp-error">{current.error}</p>
      )}
      {current?.problems.map((problem) => (
        <p key={`${problem.path}:${problem.message}`} className="yl-set__hint f-mcp-error">
          Couldn’t read <span className="yl-set__path">{problem.path}</span>: {problem.message}
        </p>
      ))}
      {current?.known && (current.listed || current.can.install) && <SharedWith others={others} />}
      {current?.known && current.included.length > 0 && (
        <>
          <Heading title={`Included with ${PRODUCT_NAME}, for every agent`} />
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
