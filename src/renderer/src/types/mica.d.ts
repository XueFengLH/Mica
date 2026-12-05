import type { MicaApi } from '../api/micaApi'

declare global {
  interface Window {
    mica: MicaApi
  }
}

export {}
