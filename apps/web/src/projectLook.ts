/**
 * The colours a project's icon can wear (the user's ask: "make it possible to assign a
 * color to a project"). Ten, so they sit as one row over the icons' ten columns in
 * `IconMenu`; the first is none, the icon in the text's own colour. Saturated enough to
 * read as a 16px solid glyph on white, none of them the app's own accent (Yolren has none:
 * its accent is ink).
 */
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

/** A colour's value, or nothing for none (and for an id this build doesn't know). */
export const colorValue = (id?: string) =>
  (id && PROJECT_COLORS.find((one) => one.id === id)?.value) || ''

/** The class that paints a project's icon in its colour (`ProjectIcon`'s `className`), or
    nothing: the icon keeps the colour of where it's drawn. desktop.css: `.yl-pc--*`. */
export const colorClass = (id?: string) => (colorValue(id) ? `yl-pc yl-pc--${id}` : '')
