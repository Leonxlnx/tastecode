import { toneOf } from './logo-tones'

export function ProviderLogo({ src }: { src: string }) {
  const image = `url("${src}")`
  return (
    <span
      className="yl-logo"
      data-tone={toneOf(src)}
      style={{ maskImage: image, WebkitMaskImage: image }}
    />
  )
}
