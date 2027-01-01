/**
 * Settings › Memory: what you said once and every agent is told from then on, one short sentence
 * each. On top the switch for all of it and a line to write a new one on, with where it holds;
 * under it the sentences, those for every project first and then each project's under its name.
 * Pressed, a sentence turns into the form that changes it or moves it; the cross takes it away,
 * with Undo in its place. An agent keeps one here itself when you ask it to in a chat.
 *
 * A project's menu and a chat's info open the page at their project: it comes into sight, and a
 * new sentence is for it.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { Memory } from '@yolren/contracts'
import { useCurrentChat, useSummary } from '../chat/store'
import { Fold, FoldEach } from '../Fold'
import {
  finishRemoving,
  LONGEST,
  type Memories as MemoriesNow,
  MOST,
  readMemories,
  removeWithUndo,
  saveMemory,
  switchMemory,
  takeMemoryAsked,
  undoRemoving,
  useMemories,
  useMemoryAsked,
} from '../features/memories/memories'
import { MemoryIcon } from '../features/memories/MemoryIcon'
import { GlobeIcon, RunningIcon } from '../icons'
import { reachable } from '../pages/focusReturn'
import { CloseIcon, ProjectIcon } from '../pages/NavIcons'
import { folderName, type Project } from '../places'
import { colorClass } from '../projectLook'
import { PageTop, Toggle } from '../Settings'
import { allProjects, settingsProjectOf, useWorkspace } from '../workspace'
import { useEscapeCloses } from './escape'
import { Form, InPlace, Text } from './Form'
import { Nothing, Pick } from './parts'
import '../styles/features/memories.css'

/** Stands for every project where a folder would stand. */
const EVERY = '*'
const EVERY_NAME = 'Every project'
/** From here on the field says how long a sentence is. */
const NEARLY = LONGEST - 50

const placeOf = (memory: Memory) => memory.project ?? EVERY

/** A place and how it looks: one the sidebar lists, or a folder that is not in it any more. */
type Where = { id: string; name: string; project?: Project | undefined }
const whereOf = (id: string, projects: readonly Project[]): Where => {
  const project = projects.find((one) => one.id === id)
  return { id, name: id === EVERY ? EVERY_NAME : (project?.name ?? folderName(id)), project }
}

const WhereIcon = ({ where, size = 14 }: { where: Where; size?: number }) =>
  where.id === EVERY ? (
    <GlobeIcon size={size} />
  ) : (
    <ProjectIcon
      size={size}
      className={colorClass(where.project?.color)}
      {...(where.project?.icon ? { id: where.project.icon } : {})}
    />
  )

export function Memories() {
  const memories = useMemories()
  const asked = useMemoryAsked()
  const workspace = useWorkspace()
  // Settings lies over the chat one works in: what is written here is for its project at first.
  const chat = useSummary(useCurrentChat())
  const here = settingsProjectOf(workspace, chat?.cwd)?.id ?? EVERY
  /** What was chosen for a new one, for as long as one works in the same project. */
  const [chosen, setChosen] = useState<{ here: string; where: string } | null>(null)
  const where = chosen?.here === here ? chosen.where : here
  const root = useRef<HTMLDivElement>(null)

  const [editingAt, setEditing] = useState<{ id: number; place: string } | null>(null)
  /** Counts the openings of the form: one that is still closing is not the next one. */
  const [run, setRun] = useState(0)
  const close = useCallback(() => setEditing(null), [])
  const { known, available, on, leaving } = memories
  // Changed in its place only: once it holds somewhere else, here or in another window, that is done.
  const editing = memories.list.find(
    (one) => one.id === editingAt?.id && placeOf(one) === editingAt.place,
  )
  useEscapeCloses(editing !== undefined, close)
  useEffect(() => {
    if (!editingAt || editing) return
    close()
    if (reachable(document.activeElement)) return
    const rows =
      root.current?.querySelectorAll(`[data-memory="${editingAt.id}"] .yl-set__row`) ?? []
    for (const row of rows) if (reachable(row)) row.focus({ preventScroll: true })
  }, [editingAt, editing, close])

  useEffect(() => {
    if (!known) return
    const ask = takeMemoryAsked()
    if (!ask) return
    const at = ask.project ?? EVERY
    setChosen({ here, where: at })
    // Once Settings is there and has put its page to its top.
    setTimeout(() => {
      const groups = root.current?.querySelectorAll<HTMLElement>('[data-where]') ?? []
      for (const group of groups)
        if (group.dataset['where'] === at) group.scrollIntoView({ block: 'nearest' })
    }, 60)
  }, [asked, known, here])
  // Left, nobody can press Undo any more.
  useEffect(() => finishRemoving, [])

  if (!known) {
    const unread = memories.failed?.what === 'read' ? memories.failed.why : undefined
    return (
      <>
        <PageTop title="Memory" />
        <div className="yl-set__sheet">
          {unread ? (
            <div className="yl-set__ask f-mem-unread" role="alert">
              <span>What is remembered could not be read. {unread}</span>
              <button className="yl-set__btn" onClick={readMemories}>
                Try again
              </button>
            </div>
          ) : (
            <p className="yl-set__loading">
              <RunningIcon kind="chase" />
              Looking for what is remembered…
            </p>
          )}
        </div>
      </>
    )
  }
  if (!available) {
    return (
      <>
        <PageTop title="Memory" />
        <p className="yl-set__hint">Memory works in the desktop app only.</p>
      </>
    )
  }

  const projects = allProjects(workspace.opened)
  const all = new Map<string, Memory[]>()
  for (const one of memories.list) all.set(placeOf(one), [...(all.get(placeOf(one)) ?? []), one])
  const groups = [
    EVERY,
    ...projects.map((one) => one.id),
    ...[...all.keys()]
      .filter((id) => id !== EVERY && !projects.some((one) => one.id === id))
      .sort((a, b) => folderName(a).localeCompare(folderName(b))),
  ].filter((id) => all.has(id))

  return (
    <div className="f-mem" ref={root} data-off={on ? undefined : ''}>
      <PageTop title="Memory" />
      <div className="yl-set__sheet">
        <Toggle
          icon={<MemoryIcon />}
          label="Use memory"
          info={
            on
              ? 'Agents keep what you ask them to remember'
              : 'Off. Nothing new is saved, and no agent gets these'
          }
          on={on}
          onChange={switchMemory}
        />
        <Fold>
          {memories.failed?.what === 'switch' && (
            <p className="yl-set__note yl-set__note--error" role="alert">
              {memories.failed.why}
            </p>
          )}
        </Fold>
        <SentenceForm
          memories={memories}
          projects={projects}
          where={where}
          onWhere={(next) => setChosen({ here, where: next })}
        />
      </div>
      <FoldEach items={groups} keyOf={(id) => id}>
        {(id) => (
          <Group where={whereOf(id, projects)} list={all.get(id) ?? []}>
            {(memory) => (
              <>
                <InPlace
                  form={
                    editing?.id === memory.id &&
                    !leaving.has(memory.id) && (
                      <EditForm
                        key={run}
                        memories={memories}
                        projects={projects}
                        memory={memory}
                        onDone={close}
                      />
                    )
                  }
                >
                  <Sentence
                    memory={memory}
                    leaving={leaving.has(memory.id)}
                    onEdit={() => {
                      setRun(run + 1)
                      setEditing({ id: memory.id, place: placeOf(memory) })
                    }}
                  />
                </InPlace>
                <Fold>
                  {memories.failed?.what === 'remove' &&
                    memories.failed.id === memory.id &&
                    !leaving.has(memory.id) && (
                      <p className="yl-set__note yl-set__note--error f-mem__why" role="alert">
                        {memories.failed.why}
                      </p>
                    )}
                </Fold>
              </>
            )}
          </Group>
        )}
      </FoldEach>
      <Fold>
        {groups.length === 0 && (
          <div className="yl-set__sheet">
            <Nothing
              of="memory"
              title="Nothing remembered yet"
              about={
                on
                  ? 'Say “from now on” in a chat, or write it above.'
                  : 'Turn memory on to add something.'
              }
            />
          </div>
        )}
      </Fold>
    </div>
  )
}

/** The sentences that hold in one place, under its name. */
function Group({
  where,
  list,
  children,
}: {
  where: Where
  list: readonly Memory[]
  children: (memory: Memory) => ReactNode
}) {
  const gone = list.some((one) => one.gone)
  return (
    <section data-where={where.id} className="f-mem__group" aria-label={where.name}>
      <div className="yl-set__heading">
        <span className="f-mem__icon" aria-hidden>
          <WhereIcon where={where} />
        </span>
        <h2 className="f-mem__name" title={where.id === EVERY ? undefined : where.id}>
          {where.name}
        </h2>
        {gone ? (
          <span className="f-set__aside" title={`${where.id} is gone (moved or deleted)`}>
            Folder not found
          </span>
        ) : (
          list.length >= MOST - 5 && (
            <span className="f-set__aside f-mem__count">
              {list.length} of {MOST}
            </span>
          )
        )}
      </div>
      <div className="yl-set__sheet">
        <FoldEach items={list} keyOf={(memory) => String(memory.id)}>
          {children}
        </FoldEach>
      </div>
    </section>
  )
}

/** One sentence, whole however long it is: pressed, it is changed. Removed, Undo has its place. */
function Sentence({
  memory,
  leaving,
  onEdit,
}: {
  memory: Memory
  leaving: boolean
  onEdit: () => void
}) {
  const line = useRef<HTMLDivElement>(null)
  const was = useRef(leaving)
  useEffect(() => {
    if (was.current === leaving) return
    was.current = leaving
    // The keyboard was on the button that went.
    if (reachable(document.activeElement)) return
    line.current?.querySelector('button')?.focus({ preventScroll: true })
  }, [leaving])
  if (leaving)
    return (
      <div className="yl-set__line f-mem__line" ref={line} data-gone="" role="status">
        <span className="f-mem__text">Removed</span>
        <button className="yl-set__btn" onClick={() => undoRemoving(memory.id)}>
          Undo
        </button>
      </div>
    )
  return (
    <div className="yl-set__line f-mem__line" ref={line} data-memory={memory.id}>
      <button type="button" className="yl-set__row" title="Change" onClick={onEdit}>
        <span className="f-mem__text">{memory.text}</span>
      </button>
      <button
        type="button"
        className="yl-tool f-mem__drop"
        aria-label={`Remove: ${memory.text}`}
        title="Remove"
        onClick={() =>
          removeWithUndo(
            memory.id,
            () => line.current?.matches(':hover, :has(:focus-visible)') ?? false,
          )
        }
      >
        <CloseIcon size={14} />
      </button>
    </div>
  )
}

/** The form in a sentence's place: its words, and where it holds. */
function EditForm({
  memories,
  projects,
  memory,
  onDone,
}: {
  memories: MemoriesNow
  projects: readonly Project[]
  memory: Memory
  onDone: () => void
}) {
  const [where, setWhere] = useState(placeOf(memory))
  return (
    <SentenceForm
      memories={memories}
      projects={projects}
      editing={memory}
      where={where}
      onWhere={setWhere}
      onDone={onDone}
    />
  )
}

/** Writes a new one (`editing` absent: it stays there, empty again), or changes one. */
function SentenceForm({
  memories,
  projects,
  editing,
  where,
  onWhere,
  onDone,
}: {
  memories: MemoriesNow
  projects: readonly Project[]
  editing?: Memory
  where: string
  onWhere: (where: string) => void
  onDone?: () => void
}) {
  const [text, setText] = useState(editing?.text ?? '')
  // Closes once what it sent is kept, and stays with its words where that was refused.
  const sent = useRef<MemoriesNow | null>(null)
  const [sending, setSending] = useState(false)
  /** Why that was refused, until something is changed. */
  const [refused, setRefused] = useState('')
  /** Where the last one went, until the next is begun: its row can be far down the page. */
  const [kept, setKept] = useState('')
  const field = useRef<HTMLTextAreaElement>(null)
  // Another form can be waiting for its answer, too: only what came of this one is said in it.
  const { failed, saving } = memories
  const why = failed?.what === 'save' && failed.id === editing?.id ? failed.why : ''
  useEffect(() => {
    if (!sent.current || memories === sent.current || (saving && !why)) return
    sent.current = null
    setSending(false)
    // The keyboard was on the button, which can't be pressed meanwhile.
    if (!reachable(document.activeElement)) field.current?.focus({ preventScroll: true })
    if (why) return setRefused(why)
    if (onDone) return onDone()
    setText('')
    setKept(where)
  }, [memories, saving, why, onDone, where])

  const words = text.trim()
  const off = !editing && !memories.on
  const stays = editing !== undefined && placeOf(editing) === where
  const there = memories.list.filter(
    (one) => placeOf(one) === where && !memories.leaving.has(one.id),
  ).length
  const full = !stays && there >= MOST
  const same = stays && words === editing.text
  const note = off
    ? ''
    : full
      ? `${there} of ${MOST}. Remove one first.`
      : text.length >= NEARLY
        ? `${text.length} of ${LONGEST}`
        : kept && !text
          ? `Kept for ${kept === EVERY ? 'every project' : whereOf(kept, projects).name}`
          : ''
  const listed = projects.some((one) => one.id === where) || where === EVERY
  const options = [EVERY, ...(listed ? [] : [where]), ...projects.map((one) => one.id)].map(
    (id) => {
      const one = whereOf(id, projects)
      return { id, label: one.name, icon: <WhereIcon where={one} size={16} /> }
    },
  )
  return (
    <Form
      name={editing ? 'Change what is remembered' : 'New memory'}
      verb={editing ? 'Save' : 'Add'}
      ok={words !== '' && !full && !off}
      busy={sending}
      error={refused || undefined}
      sight={editing !== undefined}
      choices={
        <>
          <Pick
            label="Holds for"
            value={where}
            width={220}
            toEnd={false}
            disabled={off}
            options={options}
            onChange={(next) => {
              setRefused('')
              setKept('')
              onWhere(next)
            }}
          />
          <span className="f-form__word f-mem__note" role="status">
            {note}
          </span>
        </>
      }
      onSubmit={() => {
        // Nothing to change: it is closed as it is.
        if (same) return onDone?.()
        sent.current = memories
        setSending(true)
        setRefused('')
        saveMemory({
          ...(editing ? { id: editing.id } : {}),
          text: words,
          project: where === EVERY ? undefined : where,
        })
      }}
      onCancel={onDone}
    >
      <Text
        field={field}
        label={editing ? 'What to remember' : 'New memory'}
        value={text}
        placeholder="One short sentence, like: No em dashes."
        max={LONGEST}
        focus={editing !== undefined}
        small
        sentence
        disabled={off}
        onChange={(next) => {
          setRefused('')
          setText(next)
        }}
      />
    </Form>
  )
}
