/**
 * Settings › Agents › API connections: models from a service billed by use (OpenAI,
 * Anthropic, OpenRouter, ...), reached with a key of yours (`connections.*`). Each connection
 * is a row that opens to its address, a field to give it a new key, and Remove (asked in
 * place); the tray adds one: the service, a name, its address (filled in for the services
 * TasteCode knows) and the key. The key goes to the server once and is never shown again; a
 * connection only says whether one is saved. Shown only where the server keeps connections.
 */
import { Fold } from '../Fold'
import { Acts } from './Acts'
import { useState, type FormEvent } from 'react'
import type { ApiConnection as Connection, ApiProtocol, ApiService } from '@yolren/contracts'
import { logoFor } from '../agents'
import { PlusIcon, RunningIcon } from '../icons'
import { ChevronIcon } from '../pages/NavIcons'
import { ProviderLogo } from '../ProviderLogo'
import { Field, Heading } from '../Settings'
import { Pick, SettingRow } from './parts'
import { validUrl } from '../engine/agents/connections'
import { dropConnection, saveConnection } from '../features/agentset/store'
import { useEscapeCloses } from './escape'
import { whenCut } from './cut'
import '../styles/features/agentset.css'

/** The services the server can reach, with the address and the way it speaks to each.
    The addresses are the services' public API roots (an assumption: the server on this
    branch keeps no connections to check them against); Other takes any. */
const SERVICES: { id: ApiService; label: string; url: string; protocol: ApiProtocol }[] = [
  { id: 'openai', label: 'OpenAI', url: 'https://api.openai.com/v1', protocol: 'openai-responses' },
  {
    id: 'anthropic',
    label: 'Anthropic',
    url: 'https://api.anthropic.com/v1',
    protocol: 'anthropic-messages',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    url: 'https://openrouter.ai/api/v1',
    protocol: 'openai-compatible',
  },
  { id: 'kimi', label: 'Kimi', url: 'https://api.moonshot.ai/v1', protocol: 'openai-compatible' },
  { id: 'zai', label: 'Z.ai', url: 'https://api.z.ai/api/paas/v4', protocol: 'openai-compatible' },
  { id: 'custom', label: 'Other', url: '', protocol: 'openai-compatible' },
]
const serviceOf = (id: ApiService) => SERVICES.find((one) => one.id === id) ?? SERVICES.at(-1)!

/** A key's field: like the form's others, its letters hidden. */
function KeyField({
  value,
  onChange,
  label = 'Key',
}: {
  value: string
  onChange: (value: string) => void
  label?: string
}) {
  return (
    <label className="yl-np__field">
      <span className="yl-np__label">{label}</span>
      <input
        className="yl-np__input"
        data-mono=""
        type="password"
        value={value}
        placeholder="sk-…"
        spellCheck={false}
        autoComplete="off"
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  )
}

function ConnectionRow({ connection }: { connection: Connection }) {
  const [open, setOpen] = useState(false)
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState<'key' | 'remove' | null>(null)
  const [asking, setAsking] = useState(false)
  useEscapeCloses(asking, () => setAsking(false))
  const [error, setError] = useState('')
  const state = connection.problem
    ? { text: connection.problem, high: true }
    : connection.keySaved
      ? { text: 'Key saved' }
      : { text: 'No key yet', high: true }

  const saveKey = async (e: FormEvent) => {
    e.preventDefault()
    if (!key.trim() || busy) return
    setBusy('key')
    setError('')
    const { id, name, service, protocol, url, model, on } = connection
    const failed = await saveConnection(
      { id, name, service, protocol, url, on, ...(model ? { model } : {}) },
      key.trim(),
    )
    setBusy(null)
    if (failed !== undefined) return setError(failed || 'The key wasn’t saved.')
    setKey('')
  }

  const remove = async () => {
    setBusy('remove')
    const failed = await dropConnection(connection.id)
    setBusy(null)
    if (failed !== undefined) {
      setAsking(false)
      setError(failed || 'It couldn’t be removed.')
    }
  }

  return (
    <div className="yl-set__account" data-open={open ? '' : undefined}>
      <div className="yl-set__line">
        <button className="yl-set__row" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className="yl-set__icon">
            <ProviderLogo src={logoFor({ id: `api:${connection.id}`, logo: connection.service })} />
          </span>
          <span className="yl-set__name" {...whenCut(connection.name)}>
            {connection.name}
          </span>
          <span className="yl-set__plan">{serviceOf(connection.service).label}</span>
          <span className="yl-set__state" data-high={state.high ? '' : undefined}>
            {state.text}
          </span>
          <ChevronIcon className="yl-dd__chevron" />
        </button>
      </div>
      <div className="yl-acc" data-open={open ? '' : undefined} inert={!open}>
        <div className="yl-acc__inner">
          <div className="yl-set__detail">
            <p className="yl-set__note">
              <code className="yl-set__path">{connection.url}</code>
            </p>
            <form className="f-agentset-key" onSubmit={(e) => void saveKey(e)}>
              <KeyField
                label={connection.keySaved ? 'New key' : 'Key'}
                value={key}
                onChange={setKey}
              />
              <button
                className="yl-set__btn"
                data-ink=""
                type="submit"
                disabled={!key.trim() || busy !== null}
              >
                {busy === 'key' && <RunningIcon kind="chase" />}
                Save
              </button>
            </form>
            <Fold>{error && <p className="yl-set__note yl-set__note--error">{error}</p>}</Fold>
            {asking ? (
              <Acts at="asks">
                <span>Remove {connection.name}? Chats on it can’t go on.</span>
                <button
                  className="yl-set__btn"
                  disabled={busy !== null}
                  onClick={() => setAsking(false)}
                >
                  Cancel
                </button>
                <button
                  className="yl-set__btn"
                  data-ink=""
                  disabled={busy !== null}
                  onClick={() => void remove()}
                >
                  {busy === 'remove' && <RunningIcon kind="chase" />}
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
          </div>
        </div>
      </div>
    </div>
  )
}

const BLANK = { service: 'openai' as ApiService, name: '', url: SERVICES[0]!.url, key: '' }

/** A new connection's id: its name made plain, and a few random letters. */
const idOf = (name: string) =>
  `${
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'connection'
  }-${crypto.randomUUID().slice(0, 6)}`

export function ApiConnections({ connections }: { connections: Connection[] }) {
  const [adding, setAdding] = useState(false)
  const [form, setForm] = useState(BLANK)
  useEscapeCloses(adding, () => setAdding(false))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const service = serviceOf(form.service)
  const ready = form.name.trim() !== '' && validUrl(form.url) && form.key.trim() !== '' && !busy

  const add = async () => {
    if (!ready) return
    setBusy(true)
    setError('')
    const failed = await saveConnection(
      {
        id: idOf(form.name),
        name: form.name.trim(),
        service: form.service,
        protocol: service.protocol,
        url: form.url.trim(),
        on: true,
      },
      form.key.trim(),
    )
    setBusy(false)
    if (failed !== undefined) return setError(failed || 'It couldn’t be added.')
    setAdding(false)
    setForm(BLANK)
  }

  return (
    <>
      <Heading title="API connections" />
      <div className="yl-set__sheet">
        <div className="yl-set__card">
          {connections.map((connection) => (
            <ConnectionRow key={connection.id} connection={connection} />
          ))}
        </div>
        <button
          className="yl-set__add"
          aria-expanded={adding}
          onClick={() => {
            setAdding(!adding)
            setError('')
          }}
        >
          <span className="yl-set__icon yl-set__plus" data-open={adding || undefined}>
            <PlusIcon />
          </span>
          Add an API connection
          {connections.length === 0 && !adding && (
            <span className="yl-set__end">Your own key, kept on this computer</span>
          )}
        </button>
        <div className="yl-acc" data-open={adding || undefined} inert={!adding}>
          <div className="yl-acc__inner">
            <form
              className="yl-set__form"
              onSubmit={(e) => {
                e.preventDefault()
                void add()
              }}
            >
              <SettingRow label="Service">
                <Pick
                  label="Service"
                  value={form.service}
                  options={SERVICES.map((one) => ({ id: one.id, label: one.label }))}
                  onChange={(id) => {
                    const next = serviceOf(id)
                    // The address follows the service, unless you typed your own.
                    const typed = !SERVICES.some((one) => one.url === form.url)
                    setForm({ ...form, service: id, url: typed ? form.url : next.url })
                  }}
                />
              </SettingRow>
              <div className="yl-set__form-row">
                <Field
                  label="Name"
                  value={form.name}
                  placeholder={`For example: ${service.id === 'custom' ? 'My models' : service.label}`}
                  focus={adding}
                  onChange={(name) => setForm({ ...form, name })}
                />
                <Field
                  label="Address"
                  value={form.url}
                  mono
                  placeholder="https://api.example.com/v1"
                  onChange={(url) => setForm({ ...form, url })}
                />
                <KeyField value={form.key} onChange={(key) => setForm({ ...form, key })} />
              </div>
              <div className="yl-set__form-row yl-set__form-row--foot">
                <span className="yl-set__about">Your own key, kept on this computer</span>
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
                {form.url.trim() !== '' && !validUrl(form.url) && (
                  <p className="yl-set__note yl-set__note--error">
                    The address needs https, or http on 127.0.0.1.
                  </p>
                )}
              </Fold>
              <Fold>{error && <p className="yl-set__note yl-set__note--error">{error}</p>}</Fold>
            </form>
          </div>
        </div>
      </div>
    </>
  )
}
