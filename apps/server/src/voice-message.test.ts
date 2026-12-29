import { isVoiceMessage, voiceMessageMs, voiceMessageName } from '@harness/contracts'
import { describe, expect, it } from 'vitest'
import { voiceMessageFile } from './voice-message.js'

/** `ms` of silence as the chat box's recorder writes it. */
function recording(ms: number, change: (wav: Buffer) => void = () => {}): string {
  const sound = Math.round((ms / 1_000) * 24_000) * 2
  const wav = Buffer.alloc(44 + sound)
  wav.write('RIFF', 0, 'latin1')
  wav.writeUInt32LE(36 + sound, 4)
  wav.write('WAVEfmt ', 8, 'latin1')
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(24_000, 24)
  wav.writeUInt32LE(48_000, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36, 'latin1')
  wav.writeUInt32LE(sound, 40)
  change(wav)
  return wav.toString('base64')
}

describe('keeping a voice message', () => {
  it('names it after the length of its sound', () => {
    const data = recording(3_200)
    expect(voiceMessageFile(data)).toEqual({ name: 'voice-message-3200ms.wav', data })
  })

  it('refuses anything that is not such a recording, and one over two minutes', () => {
    expect(() => voiceMessageFile('')).toThrow('must be a mono')
    expect(() =>
      voiceMessageFile(Buffer.from('not a recording'.repeat(9)).toString('base64')),
    ).toThrow('must be a mono')
    expect(() => voiceMessageFile(recording(100, (wav) => wav.writeUInt16LE(2, 22)))).toThrow(
      'must be a mono',
    )
    expect(() => voiceMessageFile(recording(100, (wav) => wav.writeUInt32LE(8, 40)))).toThrow(
      'must be a mono',
    )
    expect(() => voiceMessageFile(recording(121_000))).toThrow('two minutes')
    expect(voiceMessageFile(recording(120_000)).name).toBe('voice-message-120000ms.wav')
  })

  it('is told from any other file by its name, on either system', () => {
    const name = voiceMessageName(3_200.4)
    expect(voiceMessageMs(`/data/attachments/1b2c-${name}`)).toBe(3_200)
    expect(voiceMessageMs(`C:\\data\\attachments\\1b2c-${name}`)).toBe(3_200)
    expect(isVoiceMessage('/music/voice-message.wav')).toBe(false)
    expect(isVoiceMessage(`/data/my${name}`)).toBe(false)
    expect(isVoiceMessage(`/data/${name}.txt`)).toBe(false)
  })
})
