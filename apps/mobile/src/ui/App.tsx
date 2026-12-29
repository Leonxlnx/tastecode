import { useEffect } from 'react'
import { Alert, Linking } from 'react-native'
import { TasteApp, TasteUI } from '../../modules/tastecode-ui'
import { startBridge } from '../bridge'
import { knownEntry, parseEntry, type Entry } from '../link/deep-links'
import { parsePairingLink } from '../link/pairing'
import { pairing, pairWith, projects, startLink } from '../state/app'

export function App() {
  useEffect(() => {
    startBridge()
    startLink()
    let pending: Entry | undefined
    const deliver = () => {
      if (!pending) return
      const state = projects.state.get()
      if (state.status !== 'ready') return
      if (knownEntry(pending, state.projects)) TasteUI.update('entry', JSON.stringify(pending))
      pending = undefined
    }
    const unsubscribe = projects.state.subscribe(deliver)
    const reset = pairing.subscribe(() => {
      if (!pairing.get() || pairing.get()?.secret) pending = undefined
    })
    const open = (url: string | null | undefined) => {
      if (!url) return
      if (!url.startsWith('tastecode://pair')) {
        if (!pairing.get() || pairing.get()?.secret) return
        pending = parseEntry(url)
        deliver()
        return
      }
      // Any page or app can open this link. Pairing decides which computer reads what is typed
      // here, so it is asked for; the scanner and Paste in the app are the person's own act.
      const pair = () => {
        try {
          pairWith(url)
        } catch (error) {
          Alert.alert('Could not pair', error instanceof Error ? error.message : String(error))
        }
      }
      let name: string
      try {
        name = parsePairingLink(url).name
      } catch {
        pair()
        return
      }
      Alert.alert(
        `Pair with ${name.slice(0, 60)}?`,
        'Continue only if you just asked for this code in Syntax on your own computer.',
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Pair', onPress: pair },
        ],
      )
    }
    let initial = true
    void Linking.getInitialURL().then((url) => {
      if (initial) open(url)
    })
    const subscription = Linking.addEventListener('url', ({ url }) => {
      initial = false
      open(url)
    })
    return () => {
      initial = false
      subscription.remove()
      unsubscribe()
      reset()
    }
  }, [])

  return <TasteApp style={{ flex: 1 }} />
}
