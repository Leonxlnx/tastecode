// The designer's inline start script (index.html in itsluneri/yolren 551b32f), as a file:
// the page's Content-Security-Policy allows no inline script. It puts the theme the user
// chose (`yolren.theme`, kept by src/theme.ts) on <html> before the first paint.
try {
  const saved = localStorage.getItem('yolren.theme')
  const dark =
    saved === 'dark' || (saved !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches)
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
} catch {}
