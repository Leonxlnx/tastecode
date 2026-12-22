import { useEffect } from 'react'
import { Alert, Linking } from 'react-native'
import { TasteApp } from '../../modules/tastecode-ui'
import { startBridge } from '../bridge'
import { pairingProblem, pairWith, replacedBy, startLink } from '../state/app'
import { message } from '../state/thread-session'

function pair(link: string): void {
  try {
    pairWith(link)
  } catch (error) {
    Alert.alert('Could not pair', message(error))
  }
}

/** Any page or message can hold a pairing link, so leaving a computer for another is asked first. */
function openPairingLink(link: string): void {
  try {
    const change = replacedBy(link)
    if (!change) return pair(link)
    Alert.alert(
      `Pair with ${change.to}?`,
      `This phone will no longer be connected to ${change.from}.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Pair', onPress: () => pair(link) },
      ],
    )
  } catch (error) {
    Alert.alert('Could not pair', message(error))
  }
}

export function App() {
  useEffect(() => {
    startBridge()
    startLink()
    // The system camera opens tastecode://pair links straight into the app.
    const open = (url: string | null | undefined) => {
      if (url?.startsWith('tastecode://pair')) openPairingLink(url)
    }
    void Linking.getInitialURL().then(open)
    const subscription = Linking.addEventListener('url', ({ url }) => open(url))
    const stopWatching = pairingProblem.subscribe(() => {
      const problem = pairingProblem.get()
      if (problem) Alert.alert('Could not pair', problem)
    })
    return () => {
      subscription.remove()
      stopWatching()
    }
  }, [])

  return <TasteApp style={{ flex: 1 }} />
}
