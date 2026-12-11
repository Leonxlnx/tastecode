/**
 * Creatify's switch in the chat box, after the permissions, as the classic client had it
 * beside its own (apps/web `Composer.tsx`): its palette and its name, quiet like the row's
 * other buttons while off; on, in ink with its hover card left showing (as a button whose
 * menu is open keeps its card). Pressing it flips it for this chat (New chat: for the chat
 * it starts). A message sent with it on carries the marker (creatify.ts).
 */
import { Tip } from '../../Tip'
import { setCreatify, useCreatify } from './creatify'
import { PaletteIcon } from './icons'

export function CreatifyButton({ chat }: { chat: string | null }) {
  const on = useCreatify(chat)
  return (
    <button
      type="button"
      className="yl-chat__btn yl-tipped f-composer-creatify"
      aria-pressed={on}
      onClick={() => setCreatify(chat, !on)}
    >
      <PaletteIcon />
      Creatify
      <Tip
        label={
          on
            ? 'Turn off Creatify'
            : 'The agent uses the creative skill that fits: websites, motion, sound, demos'
        }
        wide={!on}
        above
      />
    </button>
  )
}
