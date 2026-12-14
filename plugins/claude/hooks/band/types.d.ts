// The band's state, shared between its handlers (plugin.json "types" names this file).
export type Item = { file: string; xml: string; kosit: string; missing: string[]; updated: string }
export type Band = { store: string; items: Item[] }

declare module 'claude-code' {
  interface PluginState {
    xrechnung: { band: Band }
  }
}
