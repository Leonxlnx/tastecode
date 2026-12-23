/**
 * The sidebar's row of the chat whose band (or row, in Quiet) is pointed at: the same chat stands in
 * both, so the row says which of its own it is. It is told on the row itself: no part of the window
 * draws again for a pointer that moves (styles/desktop.css, `data-pointed`).
 */
export function pointAt(chat: string | undefined) {
  for (const row of document.querySelectorAll<HTMLElement>('.yl-crow')) {
    if (chat && row.dataset['flip'] === `chat:${chat}`) row.dataset['pointed'] = ''
    else delete row.dataset['pointed']
  }
}
