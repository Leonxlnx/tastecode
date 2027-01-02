/** A folder that holds projects: a stack, so that it is not taken for a project's own folder. */
export function FoldersIcon({ size = 16, className = '' }: { size?: number; className?: string }) {
  return (
    <svg
      className={`nd-icon ${className}`}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      aria-hidden
    >
      <rect x="3.9" y="1.5" width="8.2" height="1.5" rx="0.75" opacity="0.5" />
      <rect x="2.6" y="4" width="10.8" height="1.5" rx="0.75" opacity="0.75" />
      <rect x="1.25" y="6.5" width="13.5" height="8" rx="2.25" />
    </svg>
  )
}
