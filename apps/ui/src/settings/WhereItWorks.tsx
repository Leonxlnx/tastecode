/**
 * Where another device reaches this computer: on the same network, and anywhere else. Shared by
 * Settings › Phone and › Devices. Each row says that it works, or the one thing to do where it
 * doesn't; an address that comes or goes shows here by itself. The addresses are in the code the
 * other device gets, so none is written out.
 *
 * It says what this computer has. Whether the other device gets through can't be checked from
 * here, so nothing claims it.
 */
import { openLink } from '../chat/store'
import { Gliding } from '../Gliding'
import { GlobeIcon } from '../icons'
import { PRODUCT_NAME } from '../product'
import { MAC, WINDOWS } from '../system'
import { Heading, SettingRow, GoRow } from './parts'
import { HouseIcon } from './RowIcons'
import '../styles/features/where-it-works.css'

/** Where Tailscale is got, for a computer and for a phone. */
const TAILSCALE = 'https://tailscale.com/download'

/** The system asks this once, the moment others may reach this computer; refused, none can. */
export const ALLOW_IT =
  WINDOWS || MAC
    ? `If ${WINDOWS ? 'Windows' : 'your Mac'} asks whether ${PRODUCT_NAME} may use the network, choose Allow.`
    : ''

export function WhereItWorks({
  near,
  away,
  other,
  asks,
}: {
  /** This computer has an address on a local network. */
  near: boolean
  /** It has one of Tailscale's. */
  away: boolean
  /** What comes to this computer, in the middle of a sentence: "your iPhone". */
  other: string
  /** Says here what to answer the system, where no code panel does. */
  asks?: boolean
}) {
  return (
    <>
      <Heading title="Where it works" />
      <Gliding className="yl-set__sheet" of={away ? 'away' : ''}>
        <div className="yl-set__card">
          <SettingRow
            icon={<HouseIcon />}
            label="On the same Wi-Fi"
            info={near ? 'Nothing to set up' : 'Connect this computer to your Wi-Fi'}
          >
            <State ready={near} />
          </SettingRow>
          {away ? (
            <SettingRow
              icon={<GlobeIcon />}
              label="Anywhere else"
              info={`Through Tailscale. It has to be on ${other} too, with the same account`}
            >
              <State ready />
            </SettingRow>
          ) : (
            <GoRow
              icon={<GlobeIcon />}
              label="Anywhere else"
              about={`Get Tailscale here and on ${other}, and sign in to the same account on both`}
              name="Get Tailscale, to use it anywhere else"
              out
              onClick={() => openLink(TAILSCALE)}
            />
          )}
        </div>
      </Gliding>
      <p className="yl-set__hint yl-set__hint--after">
        Leave {PRODUCT_NAME} open and this computer awake. {asks && ALLOW_IT}
      </p>
    </>
  )
}

const State = ({ ready }: { ready: boolean }) => (
  <span className="f-where-state" role="status">
    {ready ? 'Ready' : 'No network'}
  </span>
)
