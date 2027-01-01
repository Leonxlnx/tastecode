/**
 * Settings › Appearance › Background: what lies behind the app, and how. Switched on it is the clouds at
 * once; a picture of the person's own is one press away, and back.
 */
import { useEffect, useRef, useState } from 'react'
import { Toggle } from '../../Settings'
import { Choose, Heading, SettingRow, Sign } from '../../settings/parts'
import { BlurIcon, DimIcon, FrameIcon, PictureRowIcon, WhereIcon } from '../../settings/RowIcons'
import { GlassSetting } from '../glass/GlassSetting'
import { Range } from '../home/Range'
import { FocusPick, FocusSaid } from './FocusPick'
import { PictureError } from './picture'
import {
  backdropView,
  editBackdrop,
  kindOf,
  removeOwn,
  setBackdrop,
  showKind,
  switchBackdrop,
  takePicture,
  useBackdrop,
  type Kind,
  type Where,
} from './store'

const WHERE: { id: Where; label: string }[] = [
  { id: 'start', label: 'New chat' },
  { id: 'app', label: 'Everywhere' },
]

const KINDS: { id: Kind; label: string }[] = [
  { id: 'clouds', label: 'Clouds' },
  { id: 'own', label: 'Your own' },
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
  const { backdrop, preview, url, lost, hasOwn } = useBackdrop()
  const [error, setError] = useState('')
  const [opening, setOpening] = useState(false)
  const file = useRef<HTMLInputElement>(null)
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
      if (mine === run.current) onChange(backdropView().backdrop!.where)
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

  /** Something else is wanted now: a picture that is still being opened comes too late. */
  const instead = (change: () => void) => {
    run.current++
    setOpening(false)
    setError('')
    change()
    onChange((backdropView().backdrop ?? backdrop)?.where ?? 'start')
  }
  const choose = () => file.current?.click()
  const kind = backdrop && kindOf(backdrop)
  const src = preview ?? url
  const said = over
    ? 'Let go to use this picture'
    : opening
      ? 'Opening it…'
      : error || (lost ? 'The picture is gone. Choose it again.' : undefined)
  const button = (label: string, press: () => void) => (
    <button type="button" className="yl-set__btn" disabled={opening} onClick={press}>
      {label}
    </button>
  )
  const say = (value: number) => (value === 0 ? 'None' : `${value} %`)

  return (
    <>
      <Heading title="Background" />
      <div ref={sheet} className="yl-set__sheet f-ground" data-over={over || undefined}>
        <Toggle
          icon={<PictureRowIcon />}
          label="Picture behind the app"
          info="Clouds, or a picture of your own"
          {...(said && !backdrop ? { detail: said } : {})}
          on={!!backdrop}
          onChange={(on) => instead(() => switchBackdrop(on))}
        />
        {backdrop && (
          <>
            <div className="yl-set__option f-ground__picture" data-big="">
              <Sign>
                <FrameIcon />
              </Sign>
              <span className="yl-set__words">
                <span className="yl-set__label">
                  {kind === 'clouds' ? 'Clouds' : 'Your own picture'}
                </span>
                <span className="yl-set__about">
                  {said ??
                    (backdrop.soft ? (
                      'It is small, so it looks soft'
                    ) : (
                      <FocusSaid backdrop={backdrop} />
                    ))}
                </span>
                <span className="f-ground__acts">
                  <Choose<Kind>
                    label="Which picture"
                    value={kind!}
                    options={KINDS}
                    // There is none of their own yet: choosing it is choosing the file.
                    onChange={(next) =>
                      next === 'own' && !hasOwn ? choose() : instead(() => showKind(next))
                    }
                  />
                  {kind === 'own' && (
                    <span>
                      {button('Change', choose)}
                      {button('Remove', () => instead(removeOwn))}
                    </span>
                  )}
                </span>
              </span>
              {src && !lost && <FocusPick backdrop={backdrop} src={src} />}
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
        )}
        {error && (
          <span className="yl-sr" role="alert">
            {error}
          </span>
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
      <GlassSetting covered={backdrop?.where === 'app' && !lost} onChange={() => onChange('app')} />
    </>
  )
}
