// XRechnung band: one compact line above the prompt in Claude Code (terminal, Desktop's Code tab, Cowork where mods
// run), modelled on ponytail's band. It reads the overview the XRechnung Validator keeps (one Eintrag.json per invoice
// in its store folder) and shows how many invoices are valid and which fields the latest incomplete one is missing.
// "Ergänzen" asks for those fields in the chat; "Übersicht" opens the overview page (live, with inputs, while the
// MCP server runs). Details live in the overview, not here. It never writes to the store: the MCP server owns it.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'
import type { Band, Item } from './types'

const EMPTY: Band = { store: '', items: [] }
const band = atom({ plugin: 'xrechnung', key: 'band' } as const, EMPTY)
const load = async ($: EngineInterface): Promise<Band> => ({ ...EMPTY, ...(await read($, band)) })
const base = (p: string) => p.split(/[\\/]/).pop() ?? p
const short = (label: string) => label.replace(/ \(.*\)$/, '') // "Käufer: Elektronische Adresse (E-Mail)" -> "Käufer: Elektronische Adresse"

async function mac($: EngineInterface) {
  return (await $.process.run(['uname']).catch(() => undefined))?.stdout.trim() === 'Darwin'
}

// The same folder as extension/store.ts.
async function storeDir($: EngineInterface): Promise<string> {
  const custom = await $.env.get('XRECHNUNG_STORE')
  if (custom) return custom
  if ((await $.env.get('OS')) === 'Windows_NT') return `${(await $.env.get('APPDATA')) ?? (await $.env.get('USERPROFILE'))}\\xrechnung-validator`
  const home = (await $.env.get('HOME')) ?? ''
  if (await mac($)) return `${home}/Library/Application Support/xrechnung-validator`
  return `${(await $.env.get('XDG_DATA_HOME')) ?? `${home}/.local/share`}/xrechnung-validator`
}

// Reads every entry; called at session start and after each turn, not on every render.
async function refresh($: EngineInterface) {
  const store = await storeDir($)
  const root = `${store}/Rechnungen`
  const dirs = (await $.fs.list(root).catch(() => [])).filter((d) => d.kind === 'dir')
  const items: Item[] = []
  for (const d of dirs) {
    try {
      const e = JSON.parse(await $.fs.read(`${root}/${d.name}/Eintrag.json`))
      items.push({ file: base(e.source || e.xml || d.name), xml: e.xml || '', kosit: e.kosit || '', updated: e.updated || '',
        missing: Array.isArray(e.missing) ? e.missing.map((m: { label: string; bt: string }) => `${short(m.label)} (${m.bt})`) : [] })
    } catch { /* not an entry */ }
  }
  items.sort((a, b) => b.updated.localeCompare(a.updated))
  await update($, band, (b) => ({ ...EMPTY, ...b, store, items }))
}

// The live page (with inputs) while the MCP server runs, else the saved page.
async function openOverview($: EngineInterface) {
  const b = await load($)
  let target = `${b.store}/Uebersicht.html`
  try { target = JSON.parse(await $.fs.read(`${b.store}/live.json`)).url || target } catch { /* not running */ }
  if (!target.startsWith('http') && !(await $.fs.exists(target))) return $.ui.toast('XRechnung: noch keine Übersicht. Erst eine Rechnung umwandeln.')
  const windows = (await $.env.get('OS')) === 'Windows_NT'
  await $.process.run(windows ? ['cmd', '/c', 'start', '', target] : [(await mac($)) ? 'open' : 'xdg-open', target])
}

export const register: Register = (on) => {
  on('session.start', async ($, e, next) => {
    await refresh($).catch(() => undefined)
    return next(e)
  }).catch(($, e, next) => next(e))

  // A turn may have converted or fixed an invoice.
  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) await refresh($).catch(() => undefined)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const b = await load($)
    if (e.props.hasSurvey || b.items.length === 0) return next(e) // nothing to show before the first invoice
    // Other mods share this slot: draw theirs below ours.
    const below = await next(e).catch(() => undefined)

    const { Box, Text, Button } = $.ui.resolve(e)
    const width = e.surface === 'terminal' ? e.props.bodyColumns : undefined
    const valid = b.items.filter((i) => i.kosit === 'gültig').length
    const invalid = b.items.filter((i) => i.kosit === 'ungültig').length
    const todo = b.items.find((i) => i.kosit !== 'gültig' && i.missing.length > 0)

    const overview = () => openOverview($).catch(() => $.ui.toast('XRechnung: Übersicht ließ sich nicht öffnen'))
    const fill = () => todo && $.command.run({
      command: 'xrechnung:xrechnung',
      args: `Ergänze die fehlenden Angaben in ${todo.xml}: ${todo.missing.join(', ')}. Frag mich nach jedem Wert, dann build_xrechnung mit file ${todo.xml}.`,
    })

    const mine = (
      <Box flexDirection="row" alignItems="center" gap={2} width={width}>
        <Text bold>XRechnung</Text>
        <Text color="success">✓ {valid}</Text>
        {invalid > 0 && <Text color="error">✗ {invalid}</Text>}
        {todo && <Text wrap="truncate-end">{todo.file}: fehlt {todo.missing.join(', ')}</Text>}
        <Box flexGrow={1} />
        {todo && <Button key="fill" label="Ergänzen" onPress={fill} />}
        <Button key="overview" plain label="Übersicht" onPress={overview} />
      </Box>
    )
    return below ? <Box flexDirection="column">{mine}{below}</Box> : mine
  }).catch(($, e, next) => next(e))
}
