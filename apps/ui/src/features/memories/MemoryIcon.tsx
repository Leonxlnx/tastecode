/** Memory's sign wherever it stands: a ribbon that marks what is kept. Drawn on the 24 of Settings' pages
    (settings/PageIcons.tsx), which show it as well. */
export const MemoryShape = () => (
  <path d="M9 4.4h6a2.3 2.3 0 0 1 2.3 2.3v11.6c0 1-1.1 1.6-1.95 1L12 16.9l-3.35 2.4c-.85.6-1.95 0-1.95-1V6.7A2.3 2.3 0 0 1 9 4.4Z" />
)

export const MemoryIcon = ({ size = 16 }: { size?: number }) => (
  <svg className="nd-icon" width={size} height={size} viewBox="3 3 18 18" aria-hidden>
    <MemoryShape />
  </svg>
)
