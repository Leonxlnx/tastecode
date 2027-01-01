/**
 * The app in small, as it is with everything chosen on this page: the sidebar, a chat or New chat,
 * the look and its theme, the colour, the size of the text, the font of code, the headline, the glass
 * and the picture behind it, which lies in it exactly as in the window. Only a picture: nothing in it can
 * be pressed or read out, whoever shows it says what it is.
 */
import { useSyncExternalStore, type CSSProperties } from 'react'
import { behind } from '../backdrop/clouds'
import { paperOf, screenSize, useBackdrop, veilTokens } from '../backdrop/store'
import type { Paper } from '../backdrop/veil'
import { drawnOn, placed, stageOf, type Size } from '../backdrop/place'
import { glassOf, useGlass } from '../glass/store'
import { useTint, wornBy } from '../agentset/tint'
import { HOURS_24, timeOf } from '../home/ClockFace'
import { inksFor } from '../home/colours'
import { phrasesOf, useFace } from '../home/face'
import { useReadSize } from '../reading/size'
import { useThemesView } from '../themes'
import type { Look } from '../../theme'
import { coloursOf } from './colours'
import '../../styles/features/looks.css'

/** The window in small is drawn this wide and then scaled as a whole. */
const WIDE = 720

export type MiniPage = 'home' | 'chat'

const onResize = (listener: () => void) => {
  addEventListener('resize', listener)
  return () => removeEventListener('resize', listener)
}
/** The window's own shape, as far as a small picture of it can have it. */
export function useWindowShape(): Size {
  const shape = useSyncExternalStore(onResize, () => `${innerWidth} ${innerHeight}`)
  const [width = 1440, height = 900] = shape.split(' ').map(Number)
  return { width: Math.max(1, width), height: Math.max(1, height) }
}
export const ratioOf = ({ width, height }: Size) => Math.min(0.72, Math.max(0.54, height / width))

function Picture({ look }: { look: Look }) {
  const { backdrop, preview, url } = useBackdrop(look)
  const window = useWindowShape()
  const src = preview ?? url
  if (!backdrop || !src) return null
  // The part of the window the small one has the room for, at its scale.
  const seen = { width: window.width, height: window.width * ratioOf(window) }
  const scale = WIDE / window.width
  const drawn = drawnOn(stageOf(window, screenSize()), backdrop.size)
  const at = placed(drawn, seen, backdrop.focus)
  return (
    <span className="f-mini__ground">
      <img
        src={src}
        alt=""
        draggable={false}
        style={{
          width: drawn.width * scale,
          height: drawn.height * scale,
          translate: `${-at.x * scale}px ${-at.y * scale}px`,
        }}
      />
    </span>
  )
}

/** What is behind the window is anything; here the clouds from far away stand for it. */
const Behind = ({ look }: { look: Look }) => (
  <span className="f-mini__ground" data-behind="">
    <img src={behind[look]} alt="" draggable={false} />
  </span>
)

/** The small window of glass is drawn as one with a picture, whose page has all of its ground. */
function glassTokens(look: Look, paper: Paper): Record<string, string> {
  const { ground, page, soft, faint } = glassOf(look, paper)
  return {
    '--bd-ground': ground,
    '--bd-rail': 'transparent',
    '--bd-home': page,
    '--bd-chat': page,
    '--bd-soft': soft,
    '--bd-faint': faint,
  }
}

function Headline() {
  const face = useFace()
  if (face.face === 'none') return null
  const { hours, minutes } = timeOf(new Date(), face.hours24 ?? HOURS_24)
  const first = phrasesOf(face.words)[0]!
  return (
    <span
      className="f-mini__headline"
      data-face={face.face}
      style={
        {
          '--f-face-width': `${face.width}%`,
          '--f-face-weight': face.weight,
          '--f-mini-letters': `${54 + face.size * 0.5}px`,
          ...inksFor(face.colour, face.hues),
        } as CSSProperties
      }
    >
      {face.face === 'clock' ? `${hours}:${String(minutes).padStart(2, '0')}` : first}
    </span>
  )
}

function Box({ says }: { says: string }) {
  return (
    <span className="f-mini__box">
      <span>{says}</span>
      <i className="f-mini__send" data-tint={wornBy(undefined, useTint()) ?? undefined}>
        <svg viewBox="0 0 12 12" aria-hidden>
          <path d="M6 10.2V2M2.6 5.2 6 1.8l3.4 3.4" />
        </svg>
      </i>
    </span>
  )
}

const CHATS = ['Calmer header', 'Search page', 'Fix the login', 'Smaller images']

export function Mini({ look, page, width }: { look: Look; page: MiniPage; width: number }) {
  const { backdrop } = useBackdrop(look)
  const read = useReadSize()
  const shape = useWindowShape()
  // Handed on to what draws with it: a function that looked it up itself would be kept by the React
  // compiler as it was the first time, and the window with it.
  const theme = useThemesView().colours[look]
  const pictured = backdrop && (page === 'home' || backdrop.where === 'app') ? backdrop : undefined
  const { on, can } = useGlass()
  const glassy = !pictured && on && can === 'yes'
  const paper = paperOf(look, theme)
  const height = WIDE * ratioOf(shape)
  return (
    <span
      className="f-mini"
      data-theme-of={look}
      data-page={page}
      data-pictured={pictured || glassy ? '' : undefined}
      style={{ width, height: (width / WIDE) * height }}
      aria-hidden
    >
      <span
        className="f-mini__window"
        data-read-of={read}
        style={
          {
            ...coloursOf(look, theme),
            ...(pictured ? veilTokens(look, pictured, paper) : {}),
            ...(glassy ? glassTokens(look, paper) : {}),
            colorScheme: look,
            width: WIDE,
            height,
            scale: width / WIDE,
          } as CSSProperties
        }
      >
        {pictured && <Picture look={look} />}
        {glassy && <Behind look={look} />}
        <span className="f-mini__side">
          <b className="f-mini__name">Syntax</b>
          <span className="f-mini__row" data-on={page === 'home' || undefined}>
            New chat
          </span>
          <span className="f-mini__row">Pull requests</span>
          <small>Projects</small>
          {CHATS.map((chat, i) => (
            <span
              key={chat}
              className="f-mini__row"
              data-on={(page === 'chat' && i === 0) || undefined}
            >
              {chat}
            </span>
          ))}
        </span>
        <span className="f-mini__page">
          {page === 'home' ? (
            <>
              <Headline />
              <Box says="What’s next?" />
            </>
          ) : (
            <>
              <b className="f-mini__title">Calmer header</b>
              <span className="f-mini__asked">Make the header calmer.</span>
              <span className="f-mini__answer">
                <small>Worked for 2m</small>
                <span>
                  Done. The header has one line now, and the search takes the room that was left.
                </span>
                <code>
                  {'<Header compact>'}
                  <br />
                  {'  <Search wide />'}
                </code>
              </span>
              <Box says="What’s next?" />
            </>
          )}
        </span>
      </span>
    </span>
  )
}
