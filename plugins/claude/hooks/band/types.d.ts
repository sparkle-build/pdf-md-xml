// The band's state, shared between its handlers (plugin.json "types" names this file).
export type Item = { file: string; number: string; seller: string; kosit: string; errors: number; payable: string; currency: string; updated: string }
export type Band = { store: string; items: Item[]; details: boolean }

declare module 'claude-code' {
  interface PluginState {
    xrechnung: { band: Band }
  }
}
