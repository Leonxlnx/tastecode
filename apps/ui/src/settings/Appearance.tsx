/**
 * Settings › Appearance: the app in small on top, with everything chosen under it, and light and dark
 * beside it as pictures to press. Then the colours, a picture of one's own behind the app, what is
 * read and what stands on New chat. Each row changes the app at once.
 */
import { useState } from 'react'
import { useSyncExternalStore } from 'react'
import { BackgroundSetting } from '../features/backdrop/BackgroundSetting'
import { backdropView, onBackdrop } from '../features/backdrop/store'
import { askHomeEdit } from '../features/home/askEdit'
import { FACES, setFace, useFace, type FaceId } from '../features/home/face'
import type { MiniPage } from '../features/looks/Mini'
import { Preview } from '../features/looks/Preview'
import { isFirst, resetAppearance } from '../features/looks/reset'
import { CodeFontSetting, ReadingSetting } from '../features/reading/ReadingSetting'
import { useCodeFont } from '../features/reading/codeFont'
import { useReadSize } from '../features/reading/size'
import { ThemePicker } from '../features/themes/ThemePicker'
import { useThemesView } from '../features/themes'
import { TintChoice } from '../features/agentset/TintChoice'
import { useTint } from '../features/agentset/tint'
import { PencilIcon } from '../icons'
import { useThemeChoice } from '../theme'
import { GoRow, Heading, PageTop, Pick, SettingRow } from './parts'
import { HeadlineIcon } from './RowIcons'

/** What a headline can be changed in, by its kind. */
const EDITS: Partial<Record<FaceId, string>> = {
  clock: 'Size, color and what the clock shows',
  dots: 'Size, color and words',
  braces: 'Size, color and words',
  drawn: 'Another drawing, its size and color',
}

/** Everything back to how the app came, and back again; not there while nothing is changed. */
function Reset() {
  const [undo, setUndo] = useState<(() => void) | null>(null)
  const [busy, setBusy] = useState(false)
  // Drawn again with any of them.
  useThemeChoice()
  useThemesView()
  useTint()
  useReadSize()
  useCodeFont()
  useFace()
  useSyncExternalStore(onBackdrop, backdropView)
  const first = isFirst()
  // Something was chosen since: that is what stands now, and Undo would take it away again.
  if (undo && !first && !busy) setUndo(null)
  if (first && !undo) return null
  return (
    <button
      type="button"
      className="yl-set__btn"
      disabled={busy}
      onClick={() => {
        if (undo) {
          setUndo(null)
          undo()
          return
        }
        setBusy(true)
        void resetAppearance()
          .then((back) => setUndo(() => back))
          .finally(() => setBusy(false))
      }}
    >
      {undo ? 'Undo' : 'Reset'}
    </button>
  )
}

export function Appearance() {
  const { face } = useFace()
  const edits = EDITS[face]
  // The small app shows the page that was changed last (Preview.tsx).
  const [page, setPage] = useState<MiniPage>('chat')
  const read = useReadSize()
  const font = useCodeFont()
  const [seen, setSeen] = useState({ face, read, font })
  if (seen.face !== face || seen.read !== read || seen.font !== font) {
    setPage(seen.face === face ? 'chat' : 'home')
    setSeen({ face, read, font })
  }
  return (
    <>
      <PageTop title="Appearance">
        <Reset />
      </PageTop>
      <Preview page={page} onPage={setPage} />
      <Heading title="Colors" />
      <div className="yl-set__sheet">
        <ThemePicker />
        <TintChoice />
      </div>
      <BackgroundSetting onChange={(where) => setPage(where === 'start' ? 'home' : 'chat')} />
      <Heading title="Text" />
      <div className="yl-set__sheet">
        <ReadingSetting />
        <CodeFontSetting />
      </div>
      <Heading title="New chat" />
      <div className="yl-set__sheet">
        <SettingRow
          icon={<HeadlineIcon />}
          label="Headline"
          info={face === 'none' ? 'Just the chat box' : 'Stands over the chat box'}
        >
          <Pick<FaceId>
            label="Headline"
            value={face}
            width={180}
            options={[
              ...FACES,
              ...(face === 'drawn' ? [{ id: 'drawn' as const, label: 'Your drawing' }] : []),
            ]}
            onChange={(next) => setFace({ face: next })}
          />
        </SettingRow>
        {edits && (
          <GoRow
            icon={<PencilIcon />}
            label="Edit the headline"
            about={edits}
            onClick={askHomeEdit}
          />
        )}
      </div>
    </>
  )
}
