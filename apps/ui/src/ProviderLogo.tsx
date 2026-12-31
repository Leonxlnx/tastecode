import { logoLook } from './logo-tones'

export function ProviderLogo({ src }: { src: string }) {
  return <span className="yl-logo" {...logoLook(src)} />
}
