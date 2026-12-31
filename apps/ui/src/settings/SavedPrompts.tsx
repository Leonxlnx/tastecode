/**
 * Settings › General › Saved prompts: texts of yours the chat box's `/` menu puts into the box
 * (features/prompts/prompts.ts). Built from Settings' own sheets, rows and forms, as Schedules
 * is: a row for each opens to its text, Edit and Remove. "New prompt" and Edit put the form where
 * the row was.
 */
import { Fold, FoldEach } from '../Fold'
import { Acts } from './Acts'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { PromptsState, SavedPrompt } from '@yolren/contracts'
import { removePrompt, savePrompt, typedName, usePrompts } from '../features/prompts/prompts'
import { nameOf } from '../features/schedules/schedules'
import { SlashIcon } from '../icons'
import { ChevronIcon } from '../pages/NavIcons'
import { Heading } from '../Settings'
import { whenCut } from './cut'
import { useEscapeCloses } from './escape'
import { AddRow, Form, InPlace, Text, Title } from './Form'
import '../styles/features/prompts.css'

/** As the server takes them (packages/contracts, `SavedPromptSchema`). */
const NAME_MAX = 60
const TEXT_MAX = 20_000

export function SavedPrompts() {
  const prompts = usePrompts()
  const [chosen, setEditing] = useState<SavedPrompt | null>(null)
  // One that is removed meanwhile takes its form with it.
  const editing = prompts.list.some((one) => one.id === chosen?.id) ? chosen : null
  /** Counts the openings of the form: one that is still closing is not the next one. */
  const [run, setRun] = useState(0)
  const [adding, setAdding] = useState(false)
  const close = useCallback(() => {
    setAdding(false)
    setEditing(null)
  }, [])
  const open = (one: SavedPrompt | null) => {
    setRun(run + 1)
    setEditing(one)
    setAdding(!one)
  }
  const formOpen = adding || editing !== null
  useEscapeCloses(formOpen, close)
  if (!prompts.known || !prompts.available) return null
  const form = <PromptForm key={run} editing={editing} prompts={prompts} onDone={close} />
  return (
    <>
      <Heading title="Saved prompts">
        <span className="f-set__aside">Type / to use one</span>
      </Heading>
      <div className="yl-set__sheet">
        <Fold>
          {prompts.list.length > 0 && (
            <div className="yl-set__card">
              <FoldEach items={prompts.list} keyOf={(prompt) => prompt.id}>
                {(prompt) => (
                  <InPlace form={editing?.id === prompt.id && form}>
                    <PromptRow prompt={prompt} onEdit={() => open(prompt)} />
                  </InPlace>
                )}
              </FoldEach>
            </div>
          )}
        </Fold>
        <AddRow label="New prompt" open={adding} onOpen={() => open(null)}>
          {form}
        </AddRow>
        <Fold>
          {prompts.failed && !formOpen && (
            <p className="yl-set__note yl-set__note--error" role="alert">
              {prompts.failed}
            </p>
          )}
        </Fold>
      </div>
    </>
  )
}

function PromptRow({ prompt, onEdit }: { prompt: SavedPrompt; onEdit: () => void }) {
  const [open, setOpen] = useState(false)
  const [asking, setAsking] = useState(false)
  useEscapeCloses(asking, () => setAsking(false))
  return (
    <div className="yl-set__account" data-open={open || undefined}>
      <div className="yl-set__line">
        <button
          className="yl-set__row"
          aria-expanded={open}
          onClick={() => {
            setOpen(!open)
            setAsking(false)
          }}
        >
          <span className="yl-set__icon">
            <SlashIcon />
          </span>
          <span className="yl-set__name" {...whenCut(prompt.name)}>
            {prompt.name}
          </span>
          {/* The name once more, as it is typed: a long one gives way to the name itself. */}
          <span className="yl-set__state">
            <span className="yl-set__state-text">/{typedName(prompt.name)}</span>
          </span>
          <ChevronIcon className="yl-dd__chevron" />
        </button>
      </div>
      <div className="yl-acc" data-open={open || undefined} inert={!open}>
        <div className="yl-acc__inner">
          <div className="yl-set__detail">
            <p className="yl-set__note f-prompts-text">{prompt.text}</p>
            {asking ? (
              <Acts at="asks">
                <span>Remove {prompt.name}?</span>
                <button className="yl-set__btn" onClick={() => setAsking(false)}>
                  Cancel
                </button>
                <button className="yl-set__btn" data-ink="" onClick={() => removePrompt(prompt.id)}>
                  Remove
                </button>
              </Acts>
            ) : (
              <Acts at="acts">
                <button className="yl-set__btn" onClick={onEdit}>
                  Edit
                </button>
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

function PromptForm({
  editing,
  prompts,
  onDone,
}: {
  editing: SavedPrompt | null
  prompts: PromptsState
  onDone: () => void
}) {
  const [name, setName] = useState(editing?.name ?? '')
  const [text, setText] = useState(editing?.text ?? '')
  // Closes once what it sent is kept, and stays with its words where that was refused.
  const sent = useRef<PromptsState | null>(null)
  // The reason of the last refusal is kept, also of a form that has been closed: only what came of
  // this one is said in it.
  const [refused, setRefused] = useState(false)
  useEffect(() => {
    if (!sent.current || prompts === sent.current || prompts.saving) return
    sent.current = null
    if (prompts.failed) setRefused(true)
    else onDone()
  }, [prompts, onDone])
  // It goes by its first words until it has a name.
  const named = name.trim() || nameOf(text).slice(0, NAME_MAX)
  const ok = named !== '' && text.trim() !== ''
  return (
    <Form
      name={editing ? `Change ${editing.name}` : 'New prompt'}
      verb={editing ? 'Save' : 'Add'}
      ok={ok}
      busy={prompts.saving}
      error={refused ? prompts.failed : undefined}
      note={named ? `Type /${typedName(named)} to use it` : undefined}
      onSubmit={() => {
        sent.current = prompts
        savePrompt({
          ...(editing ? { id: editing.id } : {}),
          name: named.slice(0, NAME_MAX),
          text: text.trim().slice(0, TEXT_MAX),
        })
      }}
      onCancel={onDone}
    >
      <Title
        value={name}
        placeholder="Name (optional)"
        max={NAME_MAX}
        focus={!editing}
        onChange={setName}
      />
      <Text
        label="Prompt"
        value={text}
        placeholder="What to ask for, like: Review the changes and list what needs a fix."
        max={TEXT_MAX}
        focus={editing !== null}
        onChange={setText}
      />
    </Form>
  )
}
