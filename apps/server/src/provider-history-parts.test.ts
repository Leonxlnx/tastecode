import {
  appendFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  utimes,
  writeFile,
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { afterAll, describe, expect, it } from 'vitest'
import { createCodexHistorySource, type CodexHistoryOptions } from '@harness/adapter-codex'
import type { DomainEvent } from '@harness/contracts'
import { ProviderHistory } from './provider-history.js'
import { orderProviderHistory, orderedTurnId } from './provider-history-order.js'
import { Store } from './store.js'

/**
 * A long session is read in parts, on from where the last read ended. Whatever happened in it,
 * and wherever the parts began and ended, the chat has to be the one a whole read gives a chat
 * that never read any of it.
 */

const CHAT = 'external:codex:long'
const PROJECT = path.resolve('/project')
/** `from:to` runs other sessions than the ones kept here. */
const [first = 1, last = 24] = (process.env.PARTS_SEEDS ?? '')
  .split(':')
  .filter(Boolean)
  .map(Number)
/** How often the reads came across each thing they have to get right. */
const met = { on: 0, more: 0, late: 0, gone: 0, goneItems: 0, again: 0, own: 0, cutShort: 0 }

const roots: string[] = []
afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })))
})

function mulberry32(seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let value = Math.imul(state ^ (state >>> 15), 1 | state)
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

type SavedTurn = {
  id: string
  ended: boolean
  prompted: boolean
  mine?: true
  /** Calls without a finished step. */
  open: string[]
  bytes: number
  /** Where it begins in its file. */
  at: number
}
type Rollout = { file: string; text: string; written: number; turns: SavedTurn[] }

/** A session as Codex writes it, one change after the other, and what the app ran of it itself. */
class Session {
  readonly random: () => number
  clock = Date.parse('2026-12-01T10:00:00.000Z')
  made = 0
  files: Rollout[] = []
  hidden: Rollout | undefined
  local: DomainEvent[] = []
  widest = 0

  constructor(
    seed: number,
    readonly folder: string,
  ) {
    this.random = mulberry32(seed)
    // Codex went on in a second file, and an older build only knew that one.
    if (this.pick(5) === 0) {
      this.hidden = this.open()
      for (let turns = 1 + this.pick(3); turns > 0; turns -= 1) this.turn(true)
      this.files = []
    }
    this.open()
    // Before 0.100 no record named a turn.
    if (this.pick(5) === 0) for (let turns = 1 + this.pick(3); turns > 0; turns -= 1) this.old()
  }

  pick = (count: number) => Math.floor(this.random() * count)
  get rollout(): Rollout {
    return this.files.at(-1)!
  }
  get newest(): SavedTurn | undefined {
    return this.rollout.turns.at(-1)
  }

  open(base?: { rolloutId: string; bytes: number }): Rollout {
    const id = this.files.length === 0 ? 'long' : `r${++this.made}`
    const stamp = new Date((this.clock += 1000)).toISOString().slice(0, 19).replaceAll(':', '-')
    const rollout: Rollout = {
      file: path.join(this.folder, `rollout-${stamp}-${base ? `long_${id}` : 'long'}.jsonl`),
      text: '',
      written: 0,
      turns: [],
    }
    this.files.push(rollout)
    this.write('session_meta', {
      id: 'long',
      cwd: PROJECT,
      timestamp: this.clock,
      ...(base ? { history_base: { thread_id: base.rolloutId, end_byte_offset: base.bytes } } : {}),
    })
    return rollout
  }

  write(type: string, payload: Record<string, unknown>, turn?: SavedTurn): number {
    const at = Buffer.byteLength(this.rollout.text)
    const line = JSON.stringify({ timestamp: new Date(this.clock).toISOString(), type, payload })
    this.rollout.text += `${line}\n`
    this.clock += 200 + this.pick(900)
    if (turn) this.widest = Math.max(this.widest, (turn.bytes += line.length))
    return at
  }
  event(type: string, payload: Record<string, unknown>, turn?: SavedTurn) {
    return this.write('event_msg', { type, ...payload }, turn)
  }
  finished(turn: SavedTurn, type: string, item: Record<string, unknown>) {
    this.event('item_completed', { turn_id: turn.id, item: { type, ...item } }, turn)
  }
  words() {
    return ['continue', 'Go on', 'continue', `Do ${++this.made}`][this.pick(4)]!
  }
  says(turn: SavedTurn, text: string) {
    turn.prompted = true
    if (this.pick(2) === 0)
      this.write(
        'response_item',
        { type: 'message', role: 'user', content: [{ type: 'input_text', text }] },
        turn,
      )
    this.event('user_message', { message: text }, turn)
  }

  turn(ends = this.pick(3) > 0, mine = false): SavedTurn {
    // The same words come again within a minute, and much later.
    this.clock += this.pick(3) === 0 ? 90_000 : 2_000 + this.pick(20_000)
    const id = `t${++this.made}`
    const turn: SavedTurn = { id, ended: false, prompted: false, open: [], bytes: 0, at: 0 }
    const began = this.clock
    const text = this.words()
    const local = this.pick(4) === 0 ? `mine-${id}` : id
    if (mine) {
      turn.mine = true
      this.local.push(
        {
          type: 'turn.started',
          turn: { id: local, threadId: CHAT, status: 'running', createdAt: began },
        },
        {
          type: 'item.completed',
          item: {
            id: `${id}-prompt`,
            turnId: local,
            type: 'message',
            role: 'user',
            status: 'completed',
            text,
            createdAt: began,
          },
        },
      )
      this.clock += 100
    }
    turn.at = this.event('task_started', { turn_id: id }, turn)
    this.rollout.turns.push(turn)
    if (this.pick(2) === 0) this.write('turn_context', { turn_id: id }, turn)
    this.says(turn, text)
    for (let steps = this.pick(4); steps > 0; steps -= 1) this.step(turn)
    if (ends || mine) this.end(turn)
    if (mine) {
      this.local.push({
        type: 'turn.completed',
        turnId: local,
        status: 'completed',
        completedAt: this.clock,
      })
      this.clock += 100
    }
    return turn
  }
  old() {
    this.clock += 5_000
    const turn = {
      id: '',
      ended: false,
      prompted: false,
      open: [],
      bytes: 0,
      at: Buffer.byteLength(this.rollout.text),
    }
    this.rollout.turns.push(turn)
    this.says(turn, `${this.words()} ${++this.made}`)
    if (this.pick(3) > 0) this.event('agent_message', { message: `old ${++this.made}` }, turn)
  }
  end(turn: SavedTurn) {
    turn.ended = true
    this.event(['task_complete', 'turn_aborted', 'task_failed'][this.pick(3)]!, {
      turn_id: turn.id,
    })
  }

  step(turn: SavedTurn) {
    const id = `s${++this.made}`
    const said = (text: string) => {
      const kinds = this.pick(3)
      if (kinds === 2)
        this.finished(turn, 'AgentMessage', { id: `m${id}`, content: [{ type: 'Text', text }] })
      this.event('agent_message', { message: text }, turn)
      if (kinds > 0)
        this.write(
          'response_item',
          { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] },
          turn,
        )
    }
    const call = (name: string, output: string) => {
      this.write(
        'response_item',
        { type: 'function_call', call_id: id, name, arguments: JSON.stringify({ cmd: id }) },
        turn,
      )
      this.write('response_item', { type: 'function_call_output', call_id: id, output }, turn)
    }
    switch (this.pick(9)) {
      case 0:
      case 1:
        call('exec_command', 'x'.repeat(this.pick(300)))
        return this.command(turn, id, 'done')
      case 2:
        // It goes on by itself, and can be over long after its turn.
        call('exec_command', 'still running')
        turn.open.push(id)
        return
      case 3:
        return call('update_plan', 'ok')
      case 4:
        return this.changed(turn, id)
      case 5:
        return void this.event('agent_reasoning', { text: `thinks ${this.pick(3)}` }, turn)
      case 6:
        return this.says(turn, this.words())
      case 7:
        // Codex names the turn it is in again after it shortened the conversation.
        this.write('compacted', { message: 'x'.repeat(this.pick(500)) })
        this.write('turn_context', { turn_id: turn.id }, turn)
        return
      default:
        return said(['Fertig 🎉', 'Same', `a${id}`][this.pick(3)]!)
    }
  }
  changed(turn: SavedTurn, id: string) {
    this.finished(turn, 'FileChange', {
      id,
      status: 'completed',
      changes: {
        [path.join(PROJECT, `f${this.pick(3)}.txt`)]: {
          type: 'update',
          unified_diff: `@@ -1 +1 @@\n-a${id}\n+b${id}\n`,
        },
      },
    })
  }
  command(turn: SavedTurn, id: string, output: string) {
    this.finished(turn, 'CommandExecution', {
      id,
      command: ['run', id],
      aggregated_output: output,
      exit_code: this.pick(2),
      status: 'completed',
    })
  }
  /** A review as Codex 0.166 saves it: no record starts its turn, and none ends the reviewer's. */
  review() {
    this.clock += 5_000
    const id = `t${++this.made}`
    const turn: SavedTurn = { id, ended: false, prompted: false, open: [], bytes: 0, at: 0 }
    const reviewer = { ...turn, id: `${id}-inner` }
    turn.at = Buffer.byteLength(this.rollout.text)
    this.rollout.turns.push(turn)
    this.finished(turn, 'EnteredReviewMode', { id: `${id}-in` })
    this.event('task_started', { turn_id: reviewer.id, root_turn_id: id }, turn)
    this.finished(reviewer, 'UserMessage', {
      id: `${id}-ask`,
      content: [{ type: 'text', text: 'You are the reviewer' }],
    })
    this.command(reviewer, `${id}-c`, 'read')
    this.finished(turn, 'ExitedReviewMode', { id: `${id}-out` })
    this.event('agent_message', { message: `Review ${id}` }, turn)
    turn.bytes += reviewer.bytes
    this.widest = Math.max(this.widest, turn.bytes)
    if (this.pick(4) > 0) this.end(turn)
  }

  change() {
    const { turns } = this.rollout
    const newest = this.newest
    const choice = this.pick(20)
    if (!newest || (newest.ended && choice < 9)) return void this.turn(undefined, choice < 3)
    if (choice < 9) return newest.id ? this.step(newest) : this.old()
    if (choice === 9) return void this.turn()
    if (choice === 10) return this.review()
    if (choice === 11 && newest.id && !newest.ended) return this.end(newest)
    if (choice < 14) {
      // Prompts are taken back with all that came after them, as far as the app has none there.
      const own = turns.findLastIndex(({ mine }) => mine)
      const most = turns.slice(own + 1).filter(({ prompted }) => prompted).length
      if (most === 0) return
      let count = 1 + this.pick(Math.min(most, 1 + this.pick(5)))
      this.event('thread_rolled_back', { num_turns: count })
      while (count > 0) if (turns.pop()!.prompted) count -= 1
      if (this.pick(3) > 0) this.turn()
      return
    }
    if (choice < 17) {
      const earlier = turns.filter(({ id }) => id && id !== newest.id)
      const turn = earlier[this.pick(earlier.length)]
      if (!turn) return
      const id = turn.open.splice(this.pick(turn.open.length), 1)[0]
      if (id) this.command(turn, id, 'done late')
      else if (!turn.ended) this.end(turn)
      else if (this.pick(3) === 0) this.changed(turn, `s${++this.made}`)
      else
        this.finished(turn, 'SubAgentActivity', {
          id: `s${++this.made}`,
          kind: 'interacted',
          agent_path: '/a',
        })
      return
    }
    if (choice === 17 && this.files.length < 4) {
      // Goes on in a new file: after all of this one, or before the prompt that was edited.
      if (this.pick(2) === 0) return void (this.open(), this.turn())
      const own = turns.findLastIndex(({ mine }) => mine)
      const kept = own + 1 + this.pick(turns.length - own)
      const bytes = turns[kept]?.at ?? Buffer.byteLength(this.rollout.text)
      const name = path.basename(this.rollout.file, '.jsonl')
      const rolloutId = name.includes('_') ? name.slice(name.indexOf('_') + 1) : 'long'
      // Two files of one name end the same: which one is meant is not told then.
      if (this.files.filter(({ file }) => file.endsWith(`${rolloutId}.jsonl`)).length > 1) return
      if (this.hidden) return
      this.files = [this.rollout]
      this.open({ rolloutId, bytes })
      return void this.turn()
    }
    if (choice === 18 && this.hidden) {
      this.files.unshift(this.hidden)
      this.hidden = undefined
    }
  }

  /** Writes what is new to disk; `whole`, or only up to somewhere in a record. */
  async flush(whole: boolean) {
    for (const rollout of this.files) {
      const text = Buffer.from(rollout.text)
      if (rollout.written === 0) await writeFile(rollout.file, '')
      const end =
        whole || rollout !== this.rollout
          ? text.length
          : Math.max(rollout.written, text.length - this.pick(400))
      await appendFile(rollout.file, text.subarray(rollout.written, end))
      rollout.written = end
    }
  }
}

function newChat(): Store {
  const store = new Store(':memory:')
  store.addProject(PROJECT)
  return store
}
async function read(
  store: Store,
  home: string,
  options: Omit<CodexHistoryOptions, 'codexHome'>,
  local: readonly DomainEvent[],
  isBusy = () => false,
  again = false,
) {
  const failures: string[] = []
  let free = false
  const source = createCodexHistorySource({ codexHome: home, ...options })
  const readOn = source.readOn!.bind(source)
  source.readOn = async (session, asked) => {
    const part = await readOn(session, asked)
    if (part.later) met.on += 1
    if (part.until !== undefined) met.more += 1
    if (part.known) met.late += 1
    if (part.gone) met.gone += 1
    if (part.goneItems) met.goneItems += 1
    if (asked?.since && !part.later && part.until !== undefined) met.again += 1
    if (part.later && asked?.localTurnIds?.size) met.own += 1
    return part
  }
  const history = new ProviderHistory(store, [{ provider: 'codex', history: source }], {
    isBusy: () => !free && isBusy(),
    changed: () => undefined,
    log: (message) => failures.push(message),
  })
  await history.refresh()
  for (const event of local) store.append(CHAT, event)
  if (store.thread(CHAT)) await history.load(CHAT)
  // Then the turn that began here is over, and the same app reads on.
  if (again) {
    free = true
    await history.load(CHAT)
  }
  await history.close()
  expect(failures).toEqual([])
}
/** What the chat shows, turn by turn. */
function shown(store: Store) {
  const turns = new Map<
    string,
    { start?: unknown; items: unknown[]; diff?: unknown; end?: unknown }
  >()
  for (const { event } of orderProviderHistory(store.history(CHAT))) {
    const id = orderedTurnId(event)
    if (id === undefined) continue
    const turn = turns.get(id) ?? { items: [] }
    turns.set(id, turn)
    if (event.type === 'turn.started') turn.start = event.turn.createdAt
    else if (event.type === 'item.completed') turn.items.push(event.item)
    else if (event.type === 'diff.updated') turn.diff = event.diff
    else if (event.type === 'turn.completed') turn.end = [event.status, event.completedAt]
  }
  return [...turns]
}

/**
 * Codex packs some of the files, in one frame or several, and keeps their times: which file a
 * fork goes on from depends on them. Resolves what puts the plain ones back.
 */
async function packSome(folder: string, random: () => number) {
  const plain = new Map<string, { bytes: Buffer; time: Date }>()
  for (const name of await readdir(folder)) {
    const file = path.join(folder, name)
    // As exact as it can be set again.
    const time = new Date(Math.floor((await stat(file)).mtimeMs))
    await utimes(file, time, time)
    if (random() < 0.5) continue
    const bytes = await readFile(file)
    plain.set(file, { bytes, time })
    const length = Math.max(1, Math.ceil(bytes.length / (1 + Math.floor(random() * 4))))
    const frames: Buffer[] = []
    for (let at = 0; at < bytes.length || frames.length === 0; at += length)
      frames.push(zstdCompressSync(bytes.subarray(at, at + length)))
    await writeFile(`${file}.zst`, Buffer.concat(frames))
    await utimes(`${file}.zst`, time, time)
    // Beside the plain one it counts for nothing.
    if (random() < 0.9) await rm(file)
  }
  return async () => {
    for (const [file, { bytes, time }] of plain) {
      await writeFile(file, bytes)
      await utimes(file, time, time)
      await rm(`${file}.zst`)
    }
  }
}

async function play(seed: number) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'history-parts-'))
  roots.push(home)
  const folder = path.join(home, 'sessions', '2026', '12', '01')
  await mkdir(folder, { recursive: true })
  const session = new Session(seed, folder)
  const { pick } = session
  // Drawn apart from the session's own, which stays what the seed makes it.
  const packing = mulberry32(seed + 7_000_000)
  const store = newChat()
  let known = 0
  for (let reads = 0; reads < 10; reads += 1) {
    for (let changes = 1 + pick(6); changes > 0; changes -= 1) session.change()
    const local = session.local.slice(known)
    known = session.local.length
    await session.flush(local.length > 0 || pick(2) === 0)
    // A turn alone may be four times as long as what one read holds.
    const heldCharacters = Math.max(
      Math.ceil(session.widest / 3),
      [400, 1_500, 6_000, 64_000_000][pick(4)]!,
    )
    const options = { heldCharacters, longSessionBytes: pick(6) === 0 ? 1e12 : 0 }
    const unpack = await packSome(folder, packing)
    if (pick(4) === 0) {
      // The app ends, or a turn begins here, while the session is read.
      let checks = 3 + pick(40)
      const again = pick(2) === 0
      await read(store, home, options, local, () => (checks -= 1) < 0, again)
      if (checks < 0) met.cutShort += 1
      if (!again) await read(store, home, options, [])
    } else await read(store, home, options, local)
    await unpack()

    const once = newChat()
    await read(once, home, { longSessionBytes: 1e12 }, session.local)
    expect(shown(store), `seed ${seed}, read ${reads}`).toEqual(shown(once))
    once.close()
  }
  store.close()
}

describe('a session read in parts', () => {
  it.each(Array.from({ length: last - first + 1 }, (_, at) => first + at))(
    'shows what a whole read shows (session %i)',
    play,
  )

  it('was read on, in parts and again in all these ways', () => {
    if (process.env.PARTS_SEEDS) return console.info(JSON.stringify(met))
    expect(Object.entries(met).filter(([, times]) => times === 0)).toEqual([])
  })
})
