// Runs before the page's first paint (a blocking script in index.html's head): puts a kept
// dark theme on <html>, so a dark window never shows a light frame first. Light, the default,
// is already in index.html and needs nothing. src/features/theme/theme.ts owns the theme from
// then on; keep the key and the values in step with it.
;(function () {
  try {
    var kept = localStorage.getItem('yolren.theme')
    var dark =
      kept === 'dark' ||
      (kept === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
    if (dark) {
      document.documentElement.dataset.theme = 'dark'
      document.documentElement.style.colorScheme = 'dark'
    }
  } catch {
    // Storage blocked: light.
  }
})()
