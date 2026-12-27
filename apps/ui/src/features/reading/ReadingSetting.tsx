/** Settings › Appearance: how large a chat is read. */
import { Pick, SettingRow } from '../../settings/parts'
import { LettersIcon } from '../../settings/RowIcons'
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
