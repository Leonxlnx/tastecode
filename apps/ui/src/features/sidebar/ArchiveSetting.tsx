/**
 * Settings, General, under Chats: when chats go to Archived by themselves. Only the ones you
 * archive (the server's classic sidebar), or every chat with nothing new in it for some days (its
 * Inbox mode, which settles them; `sidebar.settings`). Hidden where there's no server to keep it.
 */
import { Fold } from '../../Fold'
import { Pick, SettingRow } from '../../settings/parts'
import { ArchiveBoxIcon } from '../../settings/RowIcons'
import { setArchiveAfter, useArchiveAfter } from './store'

const CHOICES: { days: number | null; label: string }[] = [
  { days: null, label: 'Never' },
  { days: 3, label: 'After 3 days' },
  { days: 7, label: 'After a week' },
  { days: 30, label: 'After a month' },
]

export function ArchiveSetting() {
  const days = useArchiveAfter()
  // Known a moment after the page is up: what stands under it makes room.
  return <Fold>{days !== undefined && <Archive days={days} />}</Fold>
}

function Archive({ days }: { days: number | null }) {
  // A number of days set elsewhere (the classic client's scale) is shown as it is.
  const choices = CHOICES.some((one) => one.days === days)
    ? CHOICES
    : [...CHOICES, { days, label: days === 1 ? 'After a day' : `After ${days} days` }]
  return (
    <SettingRow
      icon={<ArchiveBoxIcon />}
      label="Archive quiet chats"
      info={days === null ? 'Old chats stay in the list' : 'Old chats leave the list by themselves'}
    >
      <Pick
        label="Archive quiet chats"
        value={String(days)}
        width={200}
        options={choices.map((one) => ({ id: String(one.days), label: one.label }))}
        onChange={(id) => setArchiveAfter(choices.find((one) => String(one.days) === id)!.days)}
      />
    </SettingRow>
  )
}
