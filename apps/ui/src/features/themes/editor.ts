/**
 * The theme being edited: its file as a line of steps, each shown in the app at once (store.ts's
 * `previewTheme`) and kept nowhere until it is saved. Outside React; ThemeEditor.tsx is what the person
 * sees of it.
 */
import type { Theme, ThemePicture, ThemeSelection } from '@harness/contracts'
import { isBuiltInTheme, namedFiles, readTheme } from '@harness/themes'
import { useSyncExternalStore } from 'react'
import { holdLook, shownLook, type Look } from '../../theme'
import { LOOKS } from './choice'
import { fileOf, wallpaperIn, withBothLooks, withWallpaper, type ThemeFile } from './file'
import {
  chooseTheme,
  deleteTheme,
  duplicateTheme,
  forgetSliders,
  onThemes,
  previewTheme,
  restoreSelection,
  saveTheme,
  themeById,
  themesKnown,
  themesView,
} from './store'
import { forgetUnsaved, keepUnsaved, unsavedPictures, unsavedTheme, type Unsaved } from './unsaved'

/** What stands beside the editor: the New chat page, or a chat and code made up to look at. */
export type Scene = 'start' | 'chat' | 'code'

/** One state of the theme. A step is never changed, only followed by another. */
export type Step = {
  file: ThemeFile
  programs: Readonly<Record<string, string>>
  pictures: readonly ThemePicture[]
  /** Pictures no file holds yet, by name. */
  blobs: ReadonlyMap<string, Blob>
  /** The look on the page when it was made: Undo turns back to where it shows. */
  look: Look
}

export type EditorView = {
  id: string
  /** The theme as it stands, read as its file would be. */
  theme: Theme
  /** The same, changed only once a drag has come to rest: for what is slow to draw. */
  rested: Theme
  /** As it was when it was opened: its own wallpaper stays within reach. */
  first: Theme
  file: ThemeFile
  scene: Scene
  /** Made just now and not saved yet: closed without saving, nothing of it stays. */
  fresh: boolean
  /** Opened by itself, with changes the app quit with: the page stays the one it is. */
  resumed: boolean
  dirty: boolean
  canUndo: boolean
  canRedo: boolean
  busy: boolean
  /** The person turned to something else while changes wait: they are asked about first. */
  leaving: boolean
  /** Why it could not be saved. */
  failed: string | undefined
  /** Its file was changed elsewhere while changes made here wait. */
  outside: boolean
}

/** Changes of one kind this close together are one step to undo. */
const TOGETHER_MS = 900
/** A drag that holds still this long has come to rest. */
const REST_MS = 220

type Open = {
  id: string
  steps: Step[]
  at: number
  saved: Step
  /** The file as the server last told it, to know a change from elsewhere. */
  known: string
  group: string | undefined
  groupAt: number
  version: number
  rest: ReturnType<typeof setTimeout> | undefined
  rested: Theme
  first: Theme
  scene: Scene
  /** The person turned to a scene, so changes no longer do. */
  sceneChosen: boolean
  /** For a new theme, what was chosen before it was made. */
  fresh: ThemeSelection | undefined
  resumed: boolean
  busy: boolean
  /** What was asked for, done once it is said what becomes of the changes. */
  leaving: (() => void) | undefined
  failed: string | undefined
  outside: boolean
  off: () => void
}

let open: Open | undefined
let view: EditorView | undefined
const listeners = new Set<() => void>()

function read(at: Open, step = at.steps[at.at]!): Theme {
  return readTheme(
    {
      id: at.id,
      file: 'theme.json',
      source: JSON.stringify(step.file),
      programs: step.programs,
      pictures: step.pictures,
    },
    `edit-${at.version}`,
  )
}

/** Puts the step that is up on the page and tells the panel. */
function show(dragged = false) {
  if (!open) return
  const step = open.steps[open.at]!
  const theme = read(open, step)
  if (dragged) follow(theme, step.blobs)
  else preview(theme, step.blobs)
  clearTimeout(open.rest)
  open.rest = setTimeout(rest, REST_MS)
  tell(theme)
}
/** The drag is over: whatever is drawn once and kept is drawn again, under a new version. */
function rest() {
  if (!open) return
  open.version += 1
  open.rested = read(open)
  preview(open.rested, open.steps[open.at]!.blobs)
  tell(open.rested)
  remember()
}

/** Keeps what is not saved for the next start, in case the app quits now: nobody is asked then. */
function remember() {
  if (!open) return
  if (!changed(open)) return forgetUnsaved(open.id)
  const { id, known, fresh } = open
  const { blobs, ...step } = open.steps[open.at]!
  keepUnsaved({ ...step, id, known, fresh }, blobs)
}

/** The page is still being drawn after the last change of a drag, and what came meanwhile. */
let drawing = false
let waiting: Parameters<typeof previewTheme> | undefined

function preview(...what: Parameters<typeof previewTheme>) {
  waiting = undefined
  previewTheme(...what)
}
/**
 * A drag colours the whole window anew with every move, which takes a slow computer longer than the
 * pointer takes to move on. So the window follows with the latest change once it has drawn the one
 * before and has been free for as long again; the panel itself always keeps up with the pointer.
 */
function follow(...what: Parameters<typeof previewTheme>) {
  if (drawing) {
    waiting = what
    return
  }
  drawing = true
  const from = performance.now()
  preview(...what)
  // A frame and what is behind it: by then the change is on the screen.
  requestAnimationFrame(() =>
    setTimeout(() => {
      setTimeout(
        () => {
          drawing = false
          if (waiting && open) follow(...waiting)
        },
        Math.min(performance.now() - from, REST_MS),
      )
    }),
  )
}

const changed = (at: Open) => at.fresh !== undefined || at.steps[at.at] !== at.saved

function tell(theme = view?.theme) {
  // Saved or taken back meanwhile: there is nothing to ask about any more.
  if (open && !changed(open)) open.leaving = undefined
  view =
    open && theme
      ? {
          id: open.id,
          theme,
          rested: open.rested,
          first: open.first,
          file: open.steps[open.at]!.file,
          scene: open.scene,
          fresh: open.fresh !== undefined,
          resumed: open.resumed,
          dirty: changed(open),
          canUndo: open.at > 0,
          canRedo: open.at < open.steps.length - 1,
          busy: open.busy,
          leaving: open.leaving !== undefined,
          failed: open.failed,
          outside: open.outside,
        }
      : undefined
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
export const editorView = () => view
export const useEditor = (): EditorView | undefined => useSyncExternalStore(subscribe, editorView)
/** The theme that is being edited, for the shell: it makes room beside the page. */
export const useEditing = (): string | undefined => useSyncExternalStore(subscribe, () => view?.id)

/** An example stands over the New chat page: what is under it takes no key and no word. */
export const usePageCovered = (): boolean =>
  useSyncExternalStore(subscribe, () => view !== undefined && view.scene !== 'start')

const filesOf = (theme: Theme) => JSON.stringify([theme.source, theme.programs, theme.pictures])
const stepOf = (theme: Theme, file: ThemeFile, look: Look): Step => ({
  file,
  programs: theme.programs,
  pictures: theme.pictures,
  blobs: new Map(),
  look,
})

/** Its file, when a theme is one that can be edited here: the person's own, and readable. */
export const editable = (theme: Theme): ThemeFile | undefined =>
  isBuiltInTheme(theme.id) || Object.keys(theme.sides).length === 0
    ? undefined
    : fileOf(theme.source)

/** Puts a theme on and opens it beside the app, with the changes to it that are still kept. */
export async function editTheme(theme: Theme): Promise<void> {
  const file = editable(theme)
  if (!file) throw new Error('This theme’s file cannot be read.')
  const { selection } = themesView()
  await chooseTheme(theme.id, { show: true, smooth: true })
  const kept = open ? undefined : unsavedTheme()
  if (kept?.id === theme.id)
    return takeUp(theme, file, kept, await unsavedPictures(kept), selection)
  end()
  begin(theme, file)
  show()
}

/** Opens a theme as its file has it. */
function begin(theme: Theme, file: ThemeFile): Open {
  const saved = stepOf(theme, file, shownLook())
  open = {
    id: theme.id,
    steps: [saved],
    at: 0,
    saved,
    known: filesOf(theme),
    group: undefined,
    groupAt: 0,
    version: 0,
    rest: undefined,
    rested: theme,
    first: theme,
    scene: 'start',
    sceneChosen: false,
    fresh: undefined,
    resumed: false,
    busy: false,
    leaving: undefined,
    failed: undefined,
    outside: false,
    off: onThemes(heard),
  }
  addEventListener('pagehide', remember)
  return open
}

let resuming = Promise.resolve()
/** The name of the theme whose changes are on their way back, while the server still starts. */
let comingBack: string | undefined
export const useComingBack = (): string | undefined =>
  useSyncExternalStore(subscribe, () => comingBack)
function comes(name: string | undefined) {
  comingBack = name
  for (const listener of listeners) listener()
}

/** Opens the editor again with the changes the app quit with, if there are any. */
export function resumeEditor(): Promise<void> {
  const kept = unsavedTheme()
  if (kept) comes(String(kept.file['name'] ?? kept.id))
  resuming = resume().finally(() => comes(undefined))
  return resuming
}
/** Once they are back, or there are none: whoever opens another theme waits for that. */
export const editorResumed = (): Promise<void> => resuming.catch(() => undefined)

async function resume(): Promise<void> {
  if (!unsavedTheme()) return
  // Nobody tries again later, so it waits however slowly the app starts.
  await themesKnown()
  const kept = unsavedTheme()
  if (!kept || open) return
  const [theme, blobs] = await Promise.all([themeById(kept.id), unsavedPictures(kept)])
  if (!theme) {
    // Gone, and they with it. A server that keeps no themes at all says nothing of the kind.
    if (themesView().state.available) forgetUnsaved(kept.id)
    return
  }
  const file = editable(theme)
  if (file) takeUp(theme, file, kept, blobs, themesView().selection, true)
}

/**
 * What a new theme that is thrown away leaves behind: what was chosen before it was made. A look the
 * person has chosen another theme for since then, while the changes were on their way, keeps that one.
 */
function chosenBesides(theme: Theme, before: ThemeSelection, now: ThemeSelection): ThemeSelection {
  const since = LOOKS.some((look) => theme.sides[look] && now[look] !== theme.id)
  return {
    follow: since ? now.follow : before.follow,
    dark: now.dark === theme.id ? before.dark : now.dark,
    light: now.light === theme.id ? before.light : now.light,
  }
}

/** Opens a theme with the changes that were kept, unless something is open by now. `selection`:
    what the person had chosen when it was asked for. */
function takeUp(
  theme: Theme,
  file: ThemeFile,
  kept: Unsaved,
  blobs: ReadonlyMap<string, Blob>,
  selection: ThemeSelection,
  resumed = false,
) {
  if (open) return
  const { file: edited, programs, pictures, look } = kept
  const at = begin(theme, file)
  const step: Step = { file: edited, programs, pictures, blobs, look }
  // A new theme may have been left as it was made.
  if (JSON.stringify([edited, programs]) !== JSON.stringify([file, theme.programs]))
    at.steps = [at.saved, step]
  at.at = at.steps.length - 1
  at.fresh = kept.fresh && chosenBesides(theme, kept.fresh, selection)
  at.resumed = resumed
  at.outside = kept.known !== at.known
  at.rested = read(at)
  show()
}

/** A name nobody has yet: "My Pines", then "My Pines 2". */
export function freeName(from: string, names: readonly string[]): string {
  const bare = (from.startsWith('My ') ? from : `My ${from}`).slice(0, 56)
  const taken = new Set(names.map((name) => name.toLowerCase()))
  for (let count = 1; ; count += 1) {
    const name = count === 1 ? bare : `${bare} ${count}`
    if (!taken.has(name.toLowerCase())) return name
  }
}

/** A copy of a theme, put on and opened beside the app; it stays only once it is saved. */
export async function makeOwnTheme(from: Theme): Promise<void> {
  const { state, selection } = themesView()
  const names = state.list.map((theme) => theme.name)
  await editTheme(await duplicateTheme(from.id, freeName(from.name, names)))
  if (!open) return
  open.fresh = selection
  tell()
}

/** The wallpaper one of the app's themes has, under every look of another theme. */
function wallpaperOf(from: Theme, step: Step, theme: Theme): Partial<Step> {
  const source = fileOf(from.source)
  const program = Object.values(from.programs)[0]
  if (!source || program === undefined) return {}
  const name = `${from.id}.glsl`
  return {
    file: withWallpaper(
      step.file,
      (['dark', 'light'] as const).filter((look) => theme.sides[look]),
      (look) => {
        // Its still colour was made for its own page; without one it is this page's. Whoever takes a
        // wallpaper wants to see it: it leads on New chat, also where its own theme lets the bands.
        const { still: _still, leads: _leads, ...rest } = wallpaperIn(source, look) ?? {}
        return { ...rest, program: name }
      },
    ),
    programs: { ...step.programs, [name]: program },
  }
}
export const takeWallpaper = (from: Theme) =>
  change((step, theme) => wallpaperOf(from, step, theme))

/** Turns to a scene; `forChange`: because something was changed that shows there. */
export function turnToScene(scene: Scene, forChange = false) {
  if (!open || open.scene === scene || (forChange && open.sceneChosen)) return
  open.scene = scene
  open.sceneChosen ||= !forChange
  tell()
}

/** Shows a change that is only pointed at, or with nothing the theme as it stands. */
export function tryOn(make?: (step: Step) => Partial<Step>) {
  if (!open) return
  const step = { ...open.steps[open.at]!, ...make?.(open.steps[open.at]!) }
  preview(read(open, step), step.blobs)
}

/** The themes the server knows moved: the one that is open may have been edited elsewhere. */
function heard() {
  if (!open || open.busy) return
  const { state } = themesView()
  if (!state.known || !state.available) return
  const now = state.list.find((theme) => theme.id === open!.id)
  if (!now) return closeEditor()
  if (filesOf(now) === open.known) return
  const file = editable(now)
  // Caught in the middle of a line: the next save of that editor brings the whole of it.
  if (!file) return
  if (open.steps[open.at] !== open.saved) {
    if (!open.outside) {
      open.outside = true
      tell()
    }
    return
  }
  takeOver(now, file)
}

/** What the file holds now is the next step, and the one that is saved. */
function takeOver(theme: Theme, file: ThemeFile) {
  if (!open) return
  const step = stepOf(theme, file, shownLook())
  open.steps = [...open.steps.slice(0, open.at + 1), step]
  open.at += 1
  open.saved = step
  open.known = filesOf(theme)
  open.group = undefined
  open.outside = false
  open.failed = undefined
  show()
}
/** Takes the file as somebody else left it; what was made here is one Undo away. */
export function takeOutside() {
  const now = themesView().state.list.find((theme) => theme.id === open?.id)
  const file = now && editable(now)
  if (file) takeOver(now, file)
}

/**
 * Changes the theme. Changes of one `group` that follow each other closely are one step, so a drag
 * is undone whole; `endGroup` parts two drags of the same thing.
 */
export function change(make: (step: Step, theme: Theme) => Partial<Step>, group?: string): void {
  if (!open || !view) return
  const step = open.steps[open.at]!
  const next = { ...step, look: shownLook(), ...make(step, view.theme) }
  if (JSON.stringify(next.file) === JSON.stringify(step.file) && next.programs === step.programs)
    return
  const now = performance.now()
  const goesOn =
    group !== undefined &&
    group === open.group &&
    now - open.groupAt < TOGETHER_MS &&
    step !== open.saved
  open.steps = [...open.steps.slice(0, goesOn ? open.at : open.at + 1), next]
  open.at = open.steps.length - 1
  open.group = group
  open.groupAt = now
  open.failed = undefined
  show(group !== undefined)
}
export function endGroup() {
  if (open) open.group = undefined
}

function go(by: 1 | -1) {
  if (!open) return
  const to = open.at + by
  if (!open.steps[to]) return
  // Back is seen where the change was made that is taken back.
  const look = open.steps[by < 0 ? open.at : to]!.look
  open.at = to
  open.group = undefined
  open.failed = undefined
  if (look !== shownLook() && open.rested.sides[look]) holdLook(look)
  show()
}
export const undo = () => go(-1)
export const redo = () => go(1)

/** Turns to a look of the theme; one it does not have yet is made from the other. */
export function turnTo(look: Look) {
  if (!open || !view) return
  const { theme } = view
  if (!theme.sides[look]) {
    const have = look === 'dark' ? 'light' : 'dark'
    const side = theme.sides[have]
    if (!side) return
    change(({ file }) => ({ file: withBothLooks(file, have, side), look: have }))
  }
  holdLook(look)
}

const base64Of = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).replace(/^[^,]*,/, ''))
    reader.onerror = () => reject(new Error('The picture could not be read.'))
    reader.readAsDataURL(blob)
  })

export async function saveEditor(): Promise<boolean> {
  if (!open || open.busy) return false
  const at = open
  const step = at.steps[at.at]!
  at.busy = true
  at.failed = undefined
  tell()
  try {
    const named = namedFiles(JSON.stringify(step.file))
    const programs = named.programs.flatMap((name) => {
      const text = step.programs[name]
      return text === undefined || text === at.saved.programs[name] ? [] : [[name, text] as const]
    })
    const pictures = await Promise.all(
      named.pictures.flatMap((name) => {
        const blob = step.blobs.get(name)
        return blob ? [base64Of(blob).then((data) => ({ name, data }))] : []
      }),
    )
    const theme = await saveTheme({
      id: at.id,
      replace: true,
      theme: { ...step.file },
      ...(programs.length > 0 ? { programs: Object.fromEntries(programs) } : {}),
      ...(pictures.length > 0 ? { pictures } : {}),
    })
    forgetSliders(at.id)
    at.saved = step
    at.fresh = undefined
    at.known = filesOf(theme)
    at.outside = false
    return true
  } catch (error) {
    at.failed = error instanceof Error ? error.message : 'The theme could not be saved.'
    return false
  } finally {
    at.busy = false
    if (open === at) {
      tell()
      remember()
      heard()
    }
  }
}

function end() {
  if (!open) return
  clearTimeout(open.rest)
  removeEventListener('pagehide', remember)
  forgetUnsaved(open.id)
  open.off()
  open = undefined
}
/** Closes it and keeps nothing that was not saved, a new theme not at all. */
export async function discardEditor(): Promise<void> {
  const made = open?.fresh && { id: open.id, before: open.fresh }
  closeEditor()
  if (!made) return
  await restoreSelection(made.before)
  await deleteTheme(made.id)
}
/**
 * Closes it for something else, `then`: another theme that is chosen, say, which would stay out of
 * sight behind the one that is edited. With changes that are not saved the person is asked first
 * (ThemeEditor.tsx), and `then` waits for the answer.
 */
export function leaveEditor(then: () => void = () => undefined) {
  if (!open || !changed(open)) {
    closeEditor()
    return then()
  }
  open.leaving = then
  tell()
}
/** The person goes on editing: what was asked for is not done. */
export function stayInEditor() {
  if (!open) return
  open.leaving = undefined
  tell()
}
/** The answer: the changes are saved first, or thrown away. One that cannot be saved stays open. */
export async function finishLeaving(save: boolean): Promise<void> {
  const then = open?.leaving
  if (!then) return
  if (save) {
    if (!(await saveEditor())) return
    closeEditor()
  } else await discardEditor()
  then()
}
/** Closes it. What was not saved is gone: who may lose something uses `leaveEditor`. */
export function closeEditor() {
  if (!open) return
  end()
  preview(undefined)
  holdLook(undefined)
  tell()
}
