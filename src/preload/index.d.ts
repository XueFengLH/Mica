import type { MicaApi } from './index'

declare global {
  interface Window {
    mica: MicaApi
  }
}

export {}
