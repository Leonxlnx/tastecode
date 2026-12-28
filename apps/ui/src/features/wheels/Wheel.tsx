/**
 * One digit as a counter's wheel: it rolls up as what it counts grows and down as it shrinks, on
 * from wherever it is when the next digit comes. Its size is the text's around it
 * (styles/features/wheels.css).
 */
import { useState, type CSSProperties } from 'react'
import '../../styles/features/wheels.css'

const DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]
const mod = (value: number) => ((value % 10) + 10) % 10

export function Wheel({
  digit,
  up = true,
  gone = false,
  noNought = false,
  fresh = false,
}: {
  digit: number
  up?: boolean
  /** Folded away. */
  gone?: boolean
  /** A first digit: blank where its nought would be. */
  noNought?: boolean
  /** Just typed. */
  fresh?: boolean
}) {
  // How far it has turned in all: from 9 on to 10, not back through 0.
  const [turned, setTurned] = useState({ digit, at: digit })
  if (turned.digit !== digit)
    setTurned({
      digit,
      at: turned.at + (up ? mod(digit - turned.digit) : -mod(turned.digit - digit)),
    })
  return (
    <span
      className="f-wheel"
      data-gone={gone || undefined}
      data-fresh={fresh || undefined}
      style={{ '--f-wheel-at': turned.at } as CSSProperties}
    >
      {DIGITS.map((one) => (
        <span key={one} style={{ '--f-wheel-digit': one } as CSSProperties}>
          {noNought && one === 0 ? null : one}
        </span>
      ))}
    </span>
  )
}
