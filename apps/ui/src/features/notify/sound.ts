/**
 * The sound of a notification (Settings › General › Play a sound), kept on this computer and on
 * unless switched off. Windows, macOS and browsers play their own with a notification that isn't
 * silent, so they are only told when it is to be silent. No Linux desktop plays one for the app
 * itself: there the shell says when a notification stands on the screen (`onNotificationSound`),
 * and the window plays two soft notes made here. Never both.
 */
import { useSyncExternalStore } from 'react'

const KEY = 'yolren.notify.sound'

export function notifySound(): boolean {
  try {
    return localStorage.getItem(KEY) !== 'off'
  } catch {
    return true
  }
}

const listeners = new Set<() => void>()
const tell = () => {
  for (const listener of listeners) listener()
}
addEventListener('storage', (e) => {
  if (e.key === KEY) tell()
})

export const useNotifySound = () =>
  useSyncExternalStore((listener) => {
    listeners.add(listener)
    return () => void listeners.delete(listener)
  }, notifySound)

export function setNotifySound(on: boolean) {
  try {
    localStorage.setItem(KEY, on ? 'on' : 'off')
  } catch {}
  tell()
}

/** The two notes: when each begins (s), how high it is (Hz), how loud at most (1 is full). */
const NOTES = [
  { at: 0, hz: 659.25, peak: 0.07 },
  { at: 0.12, hz: 987.77, peak: 0.055 },
] as const
const RISE = 0.012
const FALL = 0.55

/** Puts the notes into a sound context and says when the last one has faded (s). */
export function drawSound(context: BaseAudioContext, from = context.currentTime): number {
  let end = from
  for (const { at, hz, peak } of NOTES) {
    const start = from + at
    const tone = context.createOscillator()
    const loud = context.createGain()
    tone.type = 'sine'
    tone.frequency.value = hz
    loud.gain.setValueAtTime(0, start)
    loud.gain.linearRampToValueAtTime(peak, start + RISE)
    loud.gain.exponentialRampToValueAtTime(0.0001, start + RISE + FALL)
    tone.connect(loud).connect(context.destination)
    tone.start(start)
    end = start + RISE + FALL
    tone.stop(end)
  }
  return end
}

let playing: AudioContext | null = null

/** Plays it once; one that still sounds is not played over. */
export function playSound(): void {
  if (playing || typeof AudioContext === 'undefined') return
  const context = new AudioContext()
  playing = context
  const done = () => {
    if (playing === context) playing = null
    void context.close().catch(() => {})
  }
  setTimeout(done, (drawSound(context) - context.currentTime) * 1000 + 200)
}
