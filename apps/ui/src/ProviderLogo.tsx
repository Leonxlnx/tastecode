/**
 * A provider's logo: only its shape, painted in the text's colour (a mask), so every
 * provider sits in the same quiet tone. Styles: desktop.css (.yl-logo).
 */
export function ProviderLogo({ src }: { src: string }) {
  const image = `url("${src}")`
  return <span className="yl-logo" style={{ maskImage: image, WebkitMaskImage: image }} />
}
