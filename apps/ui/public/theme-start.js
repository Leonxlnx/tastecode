// The designer's inline start script (index.html in itsluneri/yolren 551b32f), as a file:
// the page's Content-Security-Policy allows no inline script. It puts the theme the user
// chose (`yolren.theme`, kept by src/theme.ts) on <html> before the first paint, and the sheet of
// the person's own theme (`yolren.theme.sheet`, kept by src/features/themes) if they use one.
// A window of glass (src/features/glass) is seen through from the first paint, if it was the last time.
// With the clouds or a picture of their own behind the app (src/features/backdrop) its sheet goes on as
// well, and the picture is asked for: it is there by the time the page is.
try {
  const saved = localStorage.getItem('yolren.theme')
  const dark =
    saved === 'dark' || (saved !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches)
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  const css = localStorage.getItem('yolren.theme.sheet')
  if (css) {
    const sheet = document.createElement('style')
    sheet.id = 'yl-theme'
    sheet.textContent = css
    document.head.append(sheet)
  }
  const main = !/^#(side-chat|setup$)/.test(location.hash)
  const glass = localStorage.getItem('yolren.glass.sheet')
  if (glass && main && window.yolren?.glass) {
    const sheet = document.createElement('style')
    sheet.id = 'yl-glass'
    sheet.textContent = glass
    document.head.append(sheet)
    document.documentElement.dataset.glass = ''
  }
  const picture = localStorage.getItem('yolren.picture.sheet')
  const { id, blur, where } = JSON.parse(localStorage.getItem('yolren.picture')) ?? {}
  if (picture && id && main) {
    const sheet = document.createElement('style')
    sheet.id = 'yl-picture'
    sheet.textContent = picture
    document.head.append(sheet)
    document.documentElement.dataset.backdrop = where === 'app' ? 'app' : 'start'
    if (id === 'clouds') {
      if (!blur) new Image().src = `./backdrop/clouds-${dark ? 'dark' : 'light'}.webp`
    } else if (window.yolren) new Image().src = `tastecode-attachment://background/${id}-${blur}`
  }
} catch {}
// The first start's own window stands on Apple's glass (src/features/onboard/SetupWindow.tsx): its page
// is see-through from the first paint.
if (location.hash === '#setup') document.documentElement.dataset.setup = ''
