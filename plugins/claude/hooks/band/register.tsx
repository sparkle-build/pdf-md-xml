// XRechnung band: a strip above the prompt in Claude Code (terminal, Desktop's Code tab, Cowork where mods run),
// modelled on ponytail's band. It reads the overview the XRechnung Validator keeps (one Eintrag.json per invoice in
// its store folder) and shows how many invoices are valid, the latest ones, and buttons for the overview page and
// for /xrechnung:xrechnung. It never writes to the store: the MCP server owns it.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Band, Item } from './types'

const EMPTY: Band = { store: '', items: [], details: false }
const band = atom({ plugin: 'xrechnung', key: 'band' } as const, EMPTY)
const load = async ($: EngineInterface): Promise<Band> => ({ ...EMPTY, ...(await read($, band)) })
const base = (p: string) => p.split(/[\\/]/).pop() ?? p

// The same folder as extension/store.ts.
async function storeDir($: EngineInterface): Promise<string> {
  const custom = await $.env.get('XRECHNUNG_STORE')
  if (custom) return custom
  if ((await $.env.get('OS')) === 'Windows_NT') return `${(await $.env.get('APPDATA')) ?? (await $.env.get('USERPROFILE'))}\\xrechnung-validator`
  const home = (await $.env.get('HOME')) ?? ''
  const mac = (await $.process.run(['uname']).catch(() => undefined))?.stdout.trim() === 'Darwin'
  if (mac) return `${home}/Library/Application Support/xrechnung-validator`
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
      items.push({ file: base(e.source || e.xml || d.name), number: e.number || '', seller: e.seller || '', kosit: e.kosit || '',
        errors: Number(e.errors) || 0, payable: e.payable || '', currency: e.currency || '', updated: e.updated || '' })
    } catch { /* not an entry */ }
  }
  items.sort((a, b) => b.updated.localeCompare(a.updated))
  await update($, band, (b) => ({ ...EMPTY, ...b, store, items }))
}

async function openOverview($: EngineInterface) {
  const b = await load($)
  const file = `${b.store}/Uebersicht.html`
  if (!(await $.fs.exists(file))) return $.ui.toast('XRechnung: no overview yet. Convert an invoice first.')
  const windows = (await $.env.get('OS')) === 'Windows_NT'
  const mac = !windows && (await $.process.run(['uname'])).stdout.trim() === 'Darwin'
  await $.process.run(windows ? ['cmd', '/c', 'start', '', file] : [mac ? 'open' : 'xdg-open', file])
}

const money = (x: string, cur: string) => (x ? `${Number(x).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${cur}` : '')
const tone = (k: string) => (k === 'gültig' ? 'success' : k === 'ungültig' ? 'error' : 'inactive')

export const register: Register = (on) => {
  on('session.start', async ($, e, next) => {
    const details = (await $.store.get('details')) === true
    await update($, band, (b) => ({ ...EMPTY, ...b, details }))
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
    const stack = (mine: NonNullable<typeof below>) => (below ? <Box flexDirection="column">{mine}{below}</Box> : mine)
    const valid = b.items.filter((i) => i.kosit === 'gültig').length
    const invalid = b.items.filter((i) => i.kosit === 'ungültig').length
    const latest = b.items[0]

    const overview = () => openOverview($).catch(() => $.ui.toast('XRechnung: could not open the overview'))
    const convert = () => $.command.run({ command: 'xrechnung:xrechnung', args: '' })
    const toggle = async () => {
      await update($, band, (x) => ({ ...x, details: !x.details }))
      await $.store.set('details', !b.details)
    }

    const header = (
      <Box flexDirection="row" alignItems="center" gap={2} width={width}>
        <Text bold>XRechnung</Text>
        <Text>{b.items.length} {b.items.length === 1 ? 'Rechnung' : 'Rechnungen'}</Text>
        <Text color="success">✓ {valid} gültig</Text>
        {invalid > 0 && <Text color="error">✗ {invalid} ungültig</Text>}
        {!b.details && latest && (
          <Text dimColor wrap="truncate-end">zuletzt {latest.file}: {latest.kosit}{latest.errors ? ` (${latest.errors} Fehler)` : ''}</Text>
        )}
        <Box flexGrow={1} />
        <Button key="convert" plain label="Umwandeln" onPress={convert} />
        <Button key="overview" plain label="Übersicht" onPress={overview} />
        <Button key="details" plain label={b.details ? 'Kompakt' : 'Details'} onPress={toggle} />
      </Box>
    )
    if (!b.details) return stack(header)

    return stack(
      <Box flexDirection="column" width={width}>
        {header}
        {b.items.slice(0, 5).map((i) => (
          <Box key={i.file + i.updated} flexDirection="row" gap={2}>
            <Text color={tone(i.kosit)}>●</Text>
            <Text wrap="truncate-end">{i.file}</Text>
            <Text dimColor>{i.number}</Text>
            <Text dimColor wrap="truncate-end">{i.seller}</Text>
            <Box flexGrow={1} />
            {i.errors > 0 && <Text color="error">{i.errors} Fehler</Text>}
            <Text>{money(i.payable, i.currency)}</Text>
          </Box>
        ))}
        {b.items.length > 5 && <Text dimColor>… und {b.items.length - 5} weitere in der Übersicht</Text>}
      </Box>
    )
  }).catch(($, e, next) => next(e))
}
