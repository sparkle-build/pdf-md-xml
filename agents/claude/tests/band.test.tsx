import { expect, mock, test } from 'claude-code/testing'

const BAND = {
  component: 'AbovePrompt',
  props: { hasSurvey: false, isWorking: false, maxRows: 12, bodyColumns: 100, scroll: { offset: 0, bodyRows: 12 }, view: {} },
} as const
const STORE = '/home/u/.local/share/xrechnung-validator'
const entry = (source: string, kosit: string, missing: { label: string; bt: string }[], updated: string) =>
  JSON.stringify({ source, xml: source.replace(/\.\w+$/, '.xml'), kosit, missing, updated })

// One fake per engine call (the harness refuses a second registration); runs collects the commands started.
function files(on: Parameters<Parameters<typeof test>[1]>[1], entries: Record<string, string>, extra: Record<string, string> = {}, runs: string[][] = []) {
  on('env.get', ($, e) => ({ value: e.name === 'HOME' ? '/home/u' : undefined }))
  on('process.run', ($, e) => { runs.push(e.argv); return { value: { exitCode: 0, stdout: 'Linux\n', stderr: '' } } as never })
  on('fs.list', ($, e) => ({ value: e.path === `${STORE}/Rechnungen` ? Object.keys(entries).map((name) => ({ name, kind: 'dir' })) : [] }) as never)
  on('fs.read', ($, e) => {
    const m = e.path.match(/Rechnungen\/([^/]+)\/Eintrag\.json$/)
    const v = m ? entries[m[1]] : extra[e.path]
    return (v ? { value: v } : { deny: 'missing' }) as never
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

test('the band shows the counts and the missing fields of the latest incomplete invoice', async ($, on) => {
  mock.clock(on)
  mock.store(on)
  files(on, {
    'a-1': entry('/w/a.pdf', 'gültig', [], '2026-12-14T10:00:00Z'),
    'b-2': entry('/w/b.pdf', 'ungültig', [{ label: 'Käufer: Elektronische Adresse (E-Mail)', bt: 'BT-49' }], '2026-12-14T11:00:00Z'),
  })
  const runs: { command: string; args: string }[] = []
  on('command.run', ($, e) => { runs.push(e as never); return { text: '' } as never })
  await $.session.start({ cwd: '/w', surface: null } as never)
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'xrechnung', surface, ...BAND })
    expect(await ui.find({ type: 'Text', text: /✓ 1/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /✗ 1/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /b\.pdf: fehlt Käufer: Elektronische Adresse \(BT-49\)/ })).toBeDefined()
    await ui.press({ key: 'fill' })
    await ui.unmount()
  }
  expect(runs[0]?.command).toBe('xrechnung:xrechnung')
  expect(runs[0]?.args).toContain('/w/b.xml')
})

test('without missing fields there is no Ergänzen button', async ($, on) => {
  mock.clock(on)
  mock.store(on)
  files(on, { 'a-1': entry('/w/a.pdf', 'gültig', [], '2026-12-14T10:00:00Z') })
  await $.session.start({ cwd: '/w', surface: null } as never)
  const ui = await $.ui.mount({ plugin: 'xrechnung', surface: 'terminal', ...BAND })
  expect(await ui.find({ key: 'fill' })).toBeUndefined()
  expect(await ui.find({ key: 'overview' })).toBeDefined()
  await ui.unmount()
})

test('Übersicht opens the live page when the server runs, else the saved page', async ($, on) => {
  mock.clock(on)
  mock.store(on)
  const runs: string[][] = []
  files(on, { 'a-1': entry('/w/a.pdf', 'gültig', [], '2026-12-14T10:00:00Z') }, { [`${STORE}/live.json`]: '{"url":"http://127.0.0.1:5000/?t=x"}' }, runs)
  await $.session.start({ cwd: '/w', surface: null } as never)
  const ui = await $.ui.mount({ plugin: 'xrechnung', surface: 'terminal', ...BAND })
  await ui.press({ key: 'overview' })
  expect(runs.some((a) => a[0] === 'xdg-open' && a[1] === 'http://127.0.0.1:5000/?t=x')).toBe(true)
  await ui.unmount()
})
