/** Settings › Appearance › Background: a picture of the person's own, and how it lies behind the app. */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Choose, Heading, SettingRow, Sign } from '../../settings/parts'
import { BlurIcon, DimIcon, PictureRowIcon, WhereIcon } from '../../settings/RowIcons'
import { Range } from '../home/Range'
import { FocusPick, FocusSaid } from './FocusPick'
import { PictureError } from './picture'
import {
  editBackdrop,
  removeBackdrop,
  setBackdrop,
  takePicture,
  useBackdrop,
  type Where,
} from './store'

const WHERE: { id: Where; label: string }[] = [
  { id: 'start', label: 'New chat' },
  { id: 'app', label: 'Everywhere' },
]

const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files')

/**
 * Takes a picture that is dropped anywhere while the page is open, or pasted. The window has one
 * place for it here, so nobody has to aim. Answers whether one is being held over it.
 */
function useHandedOver(take: (files: FileList) => void): boolean {
  const [over, setOver] = useState(false)
  const taken = useRef(take)
  useEffect(() => {
    taken.current = take
  })
  useEffect(() => {
    let leaving = 0
    const onOver = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      e.stopPropagation()
      e.dataTransfer!.dropEffect = 'copy'
      setOver(true)
      // A file taken out of the window again says nothing: no more of these is how it is known.
      clearTimeout(leaving)
      leaving = window.setTimeout(() => setOver(false), 220)
    }
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      e.stopPropagation()
      clearTimeout(leaving)
      setOver(false)
      if (e.dataTransfer!.files.length) taken.current(e.dataTransfer!.files)
    }
    const onPaste = (e: ClipboardEvent) => {
      if (!e.clipboardData?.files.length) return
      if (e.target instanceof Element && e.target.closest('input:not([type=range]), textarea'))
        return
      e.preventDefault()
      taken.current(e.clipboardData.files)
    }
    addEventListener('dragover', onOver, true)
    addEventListener('drop', onDrop, true)
    addEventListener('paste', onPaste)
    return () => {
      clearTimeout(leaving)
      removeEventListener('dragover', onOver, true)
      removeEventListener('drop', onDrop, true)
      removeEventListener('paste', onPaste)
    }
  }, [])
  return over
}

export function BackgroundSetting({ onChange }: { onChange: (where: Where) => void }) {
  const { backdrop, preview, url, lost } = useBackdrop()
  const [error, setError] = useState('')
  const [opening, setOpening] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const choose = useRef<HTMLButtonElement>(null)
  const sheet = useRef<HTMLDivElement>(null)
  const run = useRef(0)

  const take = async (files: FileList | null) => {
    const picked = files?.[0]
    if (!picked) return
    const mine = ++run.current
    setError('')
    setOpening(true)
    try {
      await takePicture(picked, () => mine === run.current)
      if (mine === run.current) onChange(backdrop?.where ?? 'start')
    } catch (failed) {
      if (mine === run.current) {
        setError(
          failed instanceof PictureError ? failed.message : 'That picture could not be opened.',
        )
        // It may have been dropped while the page was somewhere else.
        sheet.current?.scrollIntoView({ block: 'nearest' })
      }
    } finally {
      if (mine === run.current) setOpening(false)
    }
  }
  const over = useHandedOver((files) => void take(files))
  useEffect(editBackdrop, [])

  const src = preview ?? url
  const there = backdrop && src && !lost
  const said: ReactNode = over ? (
    'Let go to use this picture'
  ) : opening ? (
    'Opening it…'
  ) : error ? (
    <span role="alert">{error}</span>
  ) : undefined
  const button = (label: string) => (
    <button
      ref={choose}
      type="button"
      className="yl-set__btn"
      disabled={opening}
      onClick={() => file.current?.click()}
    >
      {label}
    </button>
  )
  const say = (value: number) => (value === 0 ? 'None' : `${value} %`)

  return (
    <>
      <Heading title="Background" />
      <div ref={sheet} className="yl-set__sheet f-ground" data-over={over || undefined}>
        {there ? (
          <>
            <div className="yl-set__option f-ground__picture" data-big="">
              <Sign>
                <PictureRowIcon />
              </Sign>
              <span className="yl-set__words">
                <span className="yl-set__label">Your own picture</span>
                <span className="yl-set__about">
                  {said ??
                    (backdrop.soft ? (
                      'It is small, so it looks soft'
                    ) : (
                      <FocusSaid backdrop={backdrop} />
                    ))}
                </span>
                <span className="f-ground__acts">
                  {button('Change')}
                  <button
                    type="button"
                    className="yl-set__btn"
                    onClick={() => {
                      run.current++
                      setError('')
                      removeBackdrop()
                      requestAnimationFrame(() => choose.current?.focus())
                    }}
                  >
                    Remove
                  </button>
                </span>
              </span>
              <FocusPick backdrop={backdrop} src={src} />
            </div>
            <SettingRow
              icon={<WhereIcon />}
              label="Where it shows"
              info={
                backdrop.where === 'start'
                  ? 'Chats keep their plain page'
                  : 'Behind chats and the sidebar too'
              }
            >
              <Choose<Where>
                label="Where it shows"
                value={backdrop.where}
                options={WHERE}
                onChange={(where) => {
                  setBackdrop({ where })
                  onChange(where)
                }}
              />
            </SettingRow>
            <SettingRow
              icon={<DimIcon />}
              label="Dim"
              info="Always enough for your words to be read"
            >
              <Range
                label="Dim"
                value={backdrop.dim}
                min={0}
                max={100}
                step={1}
                first={0}
                said={say(backdrop.dim)}
                onChange={(dim) => setBackdrop({ dim })}
              />
            </SettingRow>
            <SettingRow icon={<BlurIcon />} label="Blur" info="Softer, so words stand out">
              <Range
                label="Blur"
                value={backdrop.blur}
                min={0}
                max={100}
                step={1}
                first={0}
                said={say(backdrop.blur)}
                onChange={(blur) => setBackdrop({ blur })}
              />
            </SettingRow>
          </>
        ) : (
          <SettingRow
            icon={<PictureRowIcon />}
            label="Your own picture"
            detail={said ?? (lost ? 'The picture is gone. Choose it again.' : undefined)}
            info="Drop one here, paste it or choose a file"
          >
            {button('Choose')}
          </SettingRow>
        )}
        <input
          ref={file}
          type="file"
          accept="image/*,.heic,.heif"
          hidden
          onChange={(e) => {
            void take(e.currentTarget.files)
            // The same file again is a choice too.
            e.currentTarget.value = ''
          }}
        />
      </div>
    </>
  )
}
