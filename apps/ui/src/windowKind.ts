/** Which of the app's windows this page is: the main one, the side chat popped out, or the setup. */
export const isSetupWindow = (): boolean =>
  typeof location !== 'undefined' && location.hash === '#setup'

/** What must happen once however many windows are open (a notification, a resume) is the main
    window's. */
export const isMainWindow = (): boolean =>
  typeof location === 'undefined' ||
  (!location.hash.startsWith('#side-chat') && location.hash !== '#setup')
