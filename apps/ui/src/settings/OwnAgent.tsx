/**
 * Settings › Agents: an agent of the person's own, any tool that speaks the Agent Client Protocol,
 * by the command that starts it (`harnesses.*`). The form unfolds under the agents; the server asks
 * the tool a first question before it is kept, so one that can't work says why here and not in its
 * first chat. On its own page stands how it is started, and Remove.
 */
import { useRef, useState } from 'react'
import type { Agent, OwnAgent } from '@yolren/contracts'
import { logoFor } from '../agents'
import { addOwnAgent, dropOwnAgent } from '../features/agentset/store'
import { Fold } from '../Fold'
import { RunningIcon } from '../icons'
import { ProviderLogo } from '../ProviderLogo'
import { Field } from '../Settings'
import { Acts } from './Acts'
import { useEscapeCloses } from './escape'
import { Heading, SettingRow, useInSight } from './parts'

export function OwnAgentForm({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState('')
  const [command, setCommand] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const form = useRef<HTMLFormElement>(null)
  /** Ends the wait for an agent that may take minutes to answer, or never does. */
  const waiting = useRef<AbortController>(null)
  useInSight(form)
  const leave = () => {
    waiting.current?.abort()
    onClose()
  }
  useEscapeCloses(true, leave)
  const ready = name.trim() !== '' && command.trim() !== '' && !busy
  const add = async () => {
    if (!ready) return
    setBusy(true)
    setError('')
    const { signal } = (waiting.current = new AbortController())
    const failed = await addOwnAgent(name.trim(), command.trim(), signal)
    if (signal.aborted) return
    setBusy(false)
    if (failed === undefined) onClose()
    else setError(failed || 'It couldn’t be added.')
  }
  return (
    <>
      <Heading title="Your own agent" />
      <div className="yl-set__sheet">
        <form
          ref={form}
          className="yl-set__form"
          aria-label="Your own agent"
          onSubmit={(e) => {
            e.preventDefault()
            void add()
          }}
        >
          <div className="yl-set__form-row">
            <Field label="Name" value={name} placeholder="My agent" focus onChange={setName} />
            <Field
              label="Command"
              value={command}
              mono
              placeholder="my-agent --acp"
              onChange={(next) => {
                setCommand(next)
                setError('')
              }}
            />
          </div>
          <div className="yl-set__form-row yl-set__form-row--foot">
            <span className="yl-set__about" role="status">
              {busy
                ? 'Starting it to see if it answers'
                : 'Any agent that speaks the Agent Client Protocol'}
            </span>
            <button type="button" className="yl-set__btn" onClick={leave}>
              Cancel
            </button>
            <button
              className="yl-set__btn yl-set__submit"
              data-ink=""
              type="submit"
              disabled={!ready}
            >
              {busy && <RunningIcon kind="chase" />}
              Add
            </button>
          </div>
          <Fold>
            {error && (
              <p className="yl-set__note yl-set__note--error" role="alert">
                {error}
              </p>
            )}
          </Fold>
        </form>
      </div>
    </>
  )
}

export function OwnAgentPage({
  agent,
  own,
  onGone,
}: {
  agent: Agent
  own: OwnAgent
  onGone: () => void
}) {
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEscapeCloses(asking && !busy, () => setAsking(false))
  const remove = async () => {
    setBusy(true)
    const failed = await dropOwnAgent(own.id)
    setBusy(false)
    setAsking(false)
    if (failed === undefined) onGone()
    else setError(failed || 'It couldn’t be removed.')
  }
  return (
    <div className="yl-set__sheet">
      <SettingRow
        icon={<ProviderLogo src={logoFor(agent)} />}
        label={asking ? `Remove ${own.name}?` : 'Started with'}
        detail={
          asking ? (
            'Chats on it can’t go on'
          ) : (
            <code className="f-agentset-own" title={own.command}>
              {own.command}
            </code>
          )
        }
      >
        {asking ? (
          <Acts at="asks">
            <button className="yl-set__btn" disabled={busy} onClick={() => setAsking(false)}>
              Cancel
            </button>
            <button
              className="yl-set__btn"
              data-ink=""
              disabled={busy}
              onClick={() => void remove()}
            >
              {busy && <RunningIcon kind="chase" />}
              Remove
            </button>
          </Acts>
        ) : (
          <Acts at="acts">
            <button className="yl-set__btn" onClick={() => setAsking(true)}>
              Remove
            </button>
          </Acts>
        )}
      </SettingRow>
      <Fold>
        {error && (
          <p className="yl-set__note yl-set__note--error" role="alert">
            {error}
          </p>
        )}
      </Fold>
    </div>
  )
}
