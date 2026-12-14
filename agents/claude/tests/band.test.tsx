import { expect, mock, test } from 'claude-code/testing'

const BAND = {
  component: 'AbovePrompt',
  props: { hasSurvey: false, isWorking: false, maxRows: 12, bodyColumns: 100, scroll: { offset: 0, bodyRows: 12 }, view: {} },
} as const
const STORE = '/home/u/.local/share/xrechnung-validator'
const entry = (source: string, kosit: string, errors: number, updated: string) => JSON.stringify({
  source, xml: source.replace(/\.\w+$/, '.xml'), number: 'RE-1', seller: 'Holzbau GmbH', kosit, errors, payable: '1297.10', currency: 'EUR', updated,
})

function files(on: Parameters<Parameters<typeof test>[1]>[1], entries: Record<string, string>) {
  on('env.get', ($, e) => ({ value: e.name === 'HOME' ? '/home/u' : undefined }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: 'Linux\n', stderr: '' } }) as never)
  on('fs.list', ($, e) => ({ value: e.path === `${STORE}/Rechnungen` ? Object.keys(entries).map((name) => ({ name, kind: 'dir' })) : [] }) as never)
  on('fs.read', ($, e) => {
    const m = e.path.match(/Rechnungen\/([^/]+)\/Eintrag\.json$/)
    return (m && entries[m[1]] ? { value: entries[m[1]] } : { deny: 'missing' }) as never
  })
  on('fs.exists', () => ({ value: true }))
  on('session.start', ($, e) => ({ cwd: e.cwd }))
}

test('the band stays empty before the first invoice', async ($, on) => {
  mock.clock(on)
  mock.store(on)
  files(on, {})
  await $.session.start({ cwd: '/w', surface: null } as never)
  const ui = await $.ui.mount({ plugin: 'xrechnung', surface: 'terminal', ...BAND })
  expect(await ui.find({ key: 'overview' })).toBeUndefined()
  await ui.unmount()
})

test('the band counts valid and invalid invoices and switches to details', async ($, on) => {
  mock.clock(on)
  mock.store(on)
  files(on, {
    'a-1': entry('/w/a.pdf', 'gültig', 0, '2026-12-14T10:00:00Z'),
    'b-2': entry('/w/b.pdf', 'ungültig', 3, '2026-12-14T11:00:00Z'),
  })
  await $.session.start({ cwd: '/w', surface: null } as never)
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'xrechnung', surface, ...BAND })
    expect(await ui.find({ type: 'Text', text: /1 gültig/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /1 ungültig/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /zuletzt b\.pdf/ })).toBeDefined()
    expect(await ui.find({ key: 'overview' })).toBeDefined()
    await ui.press({ key: 'details' })
    expect(await ui.find({ type: 'Text', text: /3 Fehler/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /a\.pdf/ })).toBeDefined()
    await ui.press({ key: 'details' })
    await ui.unmount()
  }
})

test('Übersicht opens the overview page', async ($, on) => {
  mock.clock(on)
  mock.store(on)
  files(on, { 'a-1': entry('/w/a.pdf', 'gültig', 0, '2026-12-14T10:00:00Z') })
  const runs: string[][] = []
  on('process.run', ($, e) => { runs.push(e.argv); return { value: { exitCode: 0, stdout: 'Linux\n', stderr: '' } } as never })
  await $.session.start({ cwd: '/w', surface: null } as never)
  const ui = await $.ui.mount({ plugin: 'xrechnung', surface: 'terminal', ...BAND })
  await ui.press({ key: 'overview' })
  expect(runs.some((a) => a[0] === 'xdg-open' && a[1] === `${STORE}/Uebersicht.html`)).toBe(true)
  await ui.unmount()
})
