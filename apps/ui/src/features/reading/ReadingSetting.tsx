/** Settings › Appearance: how large a chat is read, and the font of its code. */
import { useState } from 'react'
import { Pick, SettingRow } from '../../settings/parts'
import { CodeIcon, LettersIcon } from '../../settings/RowIcons'
import { fontsHere } from '../themes/fonts'
import { setCodeFont, useCodeFont } from './codeFont'
import { READ_SIZES, setReadSize, useReadSize, type ReadSize } from './size'
import '../../styles/features/reading.css'

export function ReadingSetting() {
  return (
    <SettingRow icon={<LettersIcon />} label="Text size in chats" info="Messages and code">
      <Pick<ReadSize>
        label="Text size in chats"
        value={useReadSize()}
        width={180}
        onChange={setReadSize}
        options={READ_SIZES}
      />
    </SettingRow>
  )
}

/** Only fonts this computer has: another one would leave everything as it was. */
export function CodeFontSetting() {
  const font = useCodeFont()
  const [here] = useState(() => fontsHere('code'))
  const known = font === '' || here.some((one) => one.name === font)
  return (
    <SettingRow icon={<CodeIcon />} label="Code font" info="In chats, files and changes">
      <Pick
        label="Code font"
        value={font}
        width={220}
        onChange={setCodeFont}
        options={[
          { id: '', label: 'Automatic' },
          ...here.map(({ name, label }) => ({ id: name, label, font: name })),
          ...(known ? [] : [{ id: font, label: font }]),
        ]}
      />
    </SettingRow>
  )
}
