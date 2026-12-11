export function ProviderLogo({ src }: { src: string }) {
  const image = `url("${src}")`
  return <span className="yl-logo" style={{ maskImage: image, WebkitMaskImage: image }} />
}
