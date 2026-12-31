/**
 * What a small window has room for beside the page it shows. The page comes first, then the right
 * panel the person opened, then the sidebar: it folds away while there is no room for it, and its
 * button brings it over the page. With no room for a chat beside the panel either, the panel lies
 * over the chat. All of it comes back as the window grows, as the person had it. Widths in px of
 * the page, so a zoomed window counts as the smaller one it is.
 */
export type Room = {
  /** The window's width. */
  room: number
  /** The sidebar's. */
  rail: number
}

/** The least a page is used at beside the sidebar; with the panel open too, what is left of it. */
const PAGE_BESIDE_RAIL = 480
// The 288 px sidebar and 320 px panel can both stay open in a 1024 px window.
const PAGE_BETWEEN = 416
/** The least a chat is used at beside the right panel at its narrowest. */
const CHAT_BESIDE_PANEL = 380

/** The sidebar has its place; `panel`: the least an open right panel takes beside the page, or 0. */
export const railFits = ({ room, rail }: Room, panel: number) =>
  room - rail - panel >= (panel ? PAGE_BETWEEN : PAGE_BESIDE_RAIL)

/** The panel, once open, has a place beside the chat; `kept`: the person has the sidebar open. */
export const panelFits = ({ room, rail }: Room, panel: number, kept: boolean) =>
  room - (kept && railFits({ room, rail }, panel) ? rail : 0) - panel >= CHAT_BESIDE_PANEL

/** All of it at once: `panel`, `rail`, and `between`, the sidebar with the panel open as well. */
export const roomIn = (has: Room, panel: number, kept: boolean) => ({
  panel: panelFits(has, panel, kept),
  rail: railFits(has, 0),
  between: railFits(has, panel),
})
