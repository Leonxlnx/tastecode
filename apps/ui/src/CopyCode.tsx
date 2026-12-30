import { useEffect, useState } from 'react'
import { copyText } from './clipboard'

/** The code a sign-in's page asks for. A press copies it and says so in its place, no wider. */
export function CopyCode({ code, className }: { code: string; className: string }) {
  const [said, setSaid] = useState('')
  useEffect(() => {
    if (!said) return
    const timer = setTimeout(() => setSaid(''), 1600)
    return () => clearTimeout(timer)
  }, [said])
  return (
    <button
      type="button"
      className={`yl-copycode ${className}`}
      title="Copy the code"
      aria-label={said || `Copy the code ${code}`}
      data-said={said ? '' : undefined}
      onClick={() =>
        void copyText(code).then(
          () => setSaid('Copied'),
          () => setSaid('Not copied'),
        )
      }
    >
      <span>{code}</span>
      {said && <span>{said}</span>}
    </button>
  )
}
