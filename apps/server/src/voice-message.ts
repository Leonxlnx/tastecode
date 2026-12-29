import { VOICE_MESSAGE_MAX_MS, voiceMessageName } from '@harness/contracts'

const RATE = 24_000
const HEADER = 44

/**
 * A recording from the chat box as the file it is kept as: mono 16-bit PCM WAV at 24 kHz with
 * a plain 44-byte header, as the recorder writes it (`apps/ui/src/voice-recorder.ts`). Its
 * length is read from the sound itself and goes into the name, which is all a chat read back
 * later has to show the message with. Anything else is refused, so nothing but a recording can
 * be kept under a voice message's name.
 */
export function voiceMessageFile(data: string) {
  const wav = Buffer.from(data, 'base64')
  const sound = wav.length - HEADER
  if (
    sound <= 0 ||
    sound % 2 !== 0 ||
    wav.toString('latin1', 0, 4) !== 'RIFF' ||
    wav.toString('latin1', 8, 16) !== 'WAVEfmt ' ||
    wav.readUInt16LE(20) !== 1 ||
    wav.readUInt16LE(22) !== 1 ||
    wav.readUInt32LE(24) !== RATE ||
    wav.readUInt16LE(34) !== 16 ||
    wav.toString('latin1', 36, 40) !== 'data' ||
    wav.readUInt32LE(40) !== sound
  )
    throw new Error('A voice message must be a mono 16-bit WAV recording at 24 kHz.')
  const ms = (sound / 2 / RATE) * 1_000
  if (ms > VOICE_MESSAGE_MAX_MS + 50) throw new Error('A voice message can be two minutes long.')
  return { name: voiceMessageName(ms), data }
}
