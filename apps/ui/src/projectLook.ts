export const PROJECT_COLORS: { id: string; label: string; value: string }[] = [
  { id: '', label: 'No colour', value: '' },
  { id: 'red', label: 'Red', value: '#e5484d' },
  { id: 'orange', label: 'Orange', value: '#f76b15' },
  { id: 'amber', label: 'Amber', value: '#e8a317' },
  { id: 'green', label: 'Green', value: '#30a46c' },
  { id: 'teal', label: 'Teal', value: '#12a594' },
  { id: 'blue', label: 'Blue', value: '#0090ff' },
  { id: 'indigo', label: 'Indigo', value: '#3e63dd' },
  { id: 'purple', label: 'Purple', value: '#8e4ec6' },
  { id: 'pink', label: 'Pink', value: '#d6409f' },
]

export const colorValue = (id?: string) =>
  (id && PROJECT_COLORS.find((one) => one.id === id)?.value) || ''

export const colorClass = (id?: string) => (colorValue(id) ? `yl-pc yl-pc--${id}` : '')
