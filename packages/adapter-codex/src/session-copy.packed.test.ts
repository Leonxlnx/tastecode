import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { pack, type PackOptions } from './packed-rollout.test-support.js'
import { copyCodexThread } from './session-copy.js'

const PARENT = '01a15c10-7a11-7c22-9d33-4e55f6607182'
const CHILD = '01a16005-e294-7f41-8e12-6a923f1a6c1f'

const homes: string[] = []
const home = async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'codex-carry-packed-'))
  homes.push(root)
  return root
}
afterEach(async () => {
  await Promise.all(homes.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

const record = (type: string, payload: object) => `${JSON.stringify({ type, payload })}\n`
const turn = (id: string) =>
  record('event_msg', { type: 'task_started', turn_id: id }) +
  record('event_msg', { type: 'agent_message', message: `The answer of ${id}` }) +
  record('event_msg', { type: 'task_complete', turn_id: id })
const session = (id: string, turns: string[], more: object = {}) =>
  record('session_meta', { id, ...more }) + turns.map(turn).join('')

const place = (root: string, id: string) =>
  path.join(root, 'sessions', '2026', '12', '01', `rollout-2026-12-01T10-00-00-${id}.jsonl`)
/** Saves a rollout, packed unless `packed` is false. */
async function save(root: string, id: string, text: string, packed: PackOptions | false = {}) {
  const file = place(root, id)
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, text)
  return packed ? pack(file, packed) : file
}
const files = async (root: string) =>
  (await readdir(root, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort()
const name = (id: string) => path.basename(place('', id))

describe('carrying a thread Codex packed to another account', () => {
  it('copies the packed file as it is, once its last turn is in there', async () => {
    const [from, to] = [await home(), await home()]
    const packed = await save(from, CHILD, session(CHILD, ['one', 'two']), { frames: 2 })
    const copy = await copyCodexThread(CHILD, from, to, { through: 'two', waitMs: 0 })
    expect(copy?.lineage).toEqual([CHILD])
    expect(await files(to)).toEqual([`${name(CHILD)}.zst`])
    expect(await readFile(`${place(to, CHILD)}.zst`)).toEqual(await readFile(packed))
    await expect(copyCodexThread(CHILD, from, to, { through: 'three', waitMs: 0 })).rejects.toThrow(
      'Codex has not saved the end of the conversation.',
    )

    // Codex there unpacks it before it goes on; taken back, neither form stays.
    const plain = zstdDecompressSync(await readFile(`${place(to, CHILD)}.zst`))
    await writeFile(place(to, CHILD), plain)
    await copy!.remove()
    expect(await files(to)).toEqual([])
    expect(await files(from)).toEqual([`${name(CHILD)}.zst`])
  })

  it('brings the packed threads it was forked from', async () => {
    const [from, to] = [await home(), await home()]
    const parent = session(PARENT, ['one'])
    await save(from, PARENT, parent + turn('later'))
    const base = { thread_id: PARENT, end_byte_offset: Buffer.byteLength(parent) }
    const child = session(CHILD, ['two'], { forked_from_id: PARENT, history_base: base })
    await save(from, CHILD, child, false)
    expect((await copyCodexThread(CHILD, from, to))?.lineage).toEqual([CHILD, PARENT])
    expect(await files(to)).toEqual([`${name(PARENT)}.zst`, name(CHILD)])
  })

  const text = session(CHILD, ['one', 'two'])
  it.each<[string, PackOptions | false, PackOptions | false, string[]]>([
    ['plain where it is packed', {}, false, [name(CHILD)]],
    ['packed where it is plain', false, {}, [`${name(CHILD)}.zst`]],
    ['packed another way', { frames: 2 }, { checksum: true }, [`${name(CHILD)}.zst`]],
  ])('keeps the same thread that is there %s', async (_, here, there, kept) => {
    const [from, to] = [await home(), await home()]
    await save(from, CHILD, text, here)
    const before = await readFile(await save(to, CHILD, text, there))
    const copy = await copyCodexThread(CHILD, from, to)
    await copy!.remove()
    expect(await files(to)).toEqual(kept)
    expect(await readFile(path.join(path.dirname(place(to, CHILD)), kept[0]!))).toEqual(before)
  })

  it.each<[string, PackOptions | false, PackOptions | false, string[]]>([
    ['packed over a plain one', {}, false, [`${name(CHILD)}.zst`]],
    ['plain over a packed one', false, {}, [name(CHILD)]],
    ['packed over a packed one', {}, {}, [`${name(CHILD)}.zst`]],
  ])('replaces its beginning there, %s', async (_, here, there, left) => {
    const [from, to] = [await home(), await home()]
    const file = await save(from, CHILD, text, here)
    await save(to, CHILD, session(CHILD, ['one']), there)
    await copyCodexThread(CHILD, from, to)
    // Codex goes by the plain file where both are there, so only one is.
    expect(await files(to)).toEqual(left)
    expect(await readFile(path.join(path.dirname(place(to, CHILD)), left[0]!))).toEqual(
      await readFile(file),
    )
  })

  it('refuses when the other account went on differently', async () => {
    const [from, to] = [await home(), await home()]
    await save(from, CHILD, text)
    await save(to, CHILD, session(CHILD, ['one', 'other']))
    const before = await readFile(`${place(to, CHILD)}.zst`)
    await expect(copyCodexThread(CHILD, from, to)).rejects.toThrow(
      'This account already holds another version of the conversation.',
    )
    expect(await readFile(`${place(to, CHILD)}.zst`)).toEqual(before)
  })

  it.each([
    ['a record that was cut short', text + '{"type":"event_msg","payl', text],
    ['a last record without its line feed', text.slice(0, -1), text],
  ])('unpacks one that ends with %s', async (_, saved, copied) => {
    const [from, to] = [await home(), await home()]
    await save(from, CHILD, saved)
    await copyCodexThread(CHILD, from, to, { through: 'one', waitMs: 0 })
    expect(await files(to)).toEqual([name(CHILD)])
    expect(await readFile(place(to, CHILD), 'utf8')).toBe(copied)
  })

  it('writes nothing when the packed file is damaged', async () => {
    const [from, to] = [await home(), await home()]
    const file = await save(from, CHILD, text, { checksum: true })
    await writeFile(file, (await readFile(file)).subarray(0, -2))
    await expect(copyCodexThread(CHILD, from, to, { through: 'two' })).rejects.toThrow(/damaged/)
    await expect(copyCodexThread(CHILD, from, to)).rejects.toThrow(/damaged/)
    expect(await files(to)).toEqual([])
  })
})
