import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'

const PLUGIN = dirname(dirname(fileURLToPath(import.meta.url)))

const { outputFiles } = await build({
  stdin: {
    contents: [
      "export { BotConnectors, ConnectorsDialog } from './src/client/connectors.js'",
      "export { BotCapabilitiesCard, BotCapabilitySwitches, CapabilitiesDialog } from './src/client/capability-settings.js'",
    ].join('\n'),
    resolveDir: PLUGIN,
  },
  bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'silent',
  external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
})

const makeReact = () => {
  class FakeComponent { constructor(p) { this.props = p } }
  return {
    Component: FakeComponent,
    createContext: (initial) => { const ctx = { value: initial }; ctx.Provider = ({ value, children }) => { ctx.value = value; return children }; return ctx },
    useContext: ctx => ctx.value,
    useCallback: fn => fn,
    useEffect() {},
    useLayoutEffect() {},
    useMemo: make => make(),
    useRef: current => ({ current }),
    useState: init => [typeof init === 'function' ? init() : init, () => {}],
    useSyncExternalStore: (sub, get) => get(),
    startTransition: fn => fn(),
    createElement: (type, p, ...children) => ({ type, props: p ? { ...p, children } : { children } }),
    Fragment: 'fragment',
  }
}

const loadClient = () => {
  const icons = new Proxy({}, { get: () => () => ({ type: 'svg', props: { children: [] } }) })
  const module = { exports: {} }
  runInNewContext(outputFiles[0].text, {
    module, exports: module.exports,
    require: (name) => {
      if (name === 'react') return makeReact()
      if (name === 'react-dom') return { createPortal: node => node }
      return icons
    },
  })
  return module.exports
}

const expand = (node) => {
  if (node === null || node === undefined || typeof node === 'boolean') return node
  if (Array.isArray(node)) return node.map(expand)
  if (typeof node !== 'object') return node
  if (typeof node.type === 'function') {
    if (node.type.prototype?.render) {
      const instance = new node.type(node.props)
      return expand(instance.render())
    }
    return expand(node.type(node.props))
  }
  return { ...node, props: node.props ? { ...node.props, children: expand(node.props.children) } : { children: expand(node.props?.children) } }
}

const walk = (node, visit) => {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) { for (const child of node) walk(child, visit); return }
  visit(node)
  walk(node.props?.children, visit)
}

const textOf = (node) => {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (!node || typeof node !== 'object') return ''
  if (Array.isArray(node)) return node.map(textOf).join('')
  return textOf(node.props?.children)
}

const findAll = (node, match) => {
  const out = []
  walk(node, item => { if (match(item)) out.push(item) })
  return out
}

const buttonByText = (node, text) => findAll(node, item => item.type === 'button' && textOf(item).includes(text))[0]

const click = node => node.props.onClick()

test('the connectors summary opens the dialog and the dialog keeps every switch', () => {
  const client = loadClient()
  const calls = []
  const actions = {
    openBotConnectors: id => calls.push(['open', id]),
    closeBotConnectors: () => calls.push(['close']),
    connectorSet: (id, patch) => calls.push(['set', id, patch]),
  }
  const bot = { id: 'b1', name: 'Ada' }
  const roster = {
    connectors: {
      connectors: [{ id: 'github', name: 'GitHub', state: 'ready', offFor: ['b1'] }],
      mail: { accounts: [{ id: 'a1', address: 'ada@example.com' }], offFor: [] },
    },
  }
  const card = expand(client.BotConnectors({ bot, roster, actions }))
  assert.match(textOf(card), /1 of 2 on/)
  assert.equal(findAll(card, item => item.props?.role === 'switch').length, 0, 'the details row is a summary only')
  click(buttonByText(card, 'Configure connectors'))
  assert.deepEqual(calls, [['open', 'b1']])

  const dialog = expand(client.ConnectorsDialog({ bot, roster, actions }))
  assert.equal(findAll(dialog, item => item.props?.role === 'dialog').length, 1)
  assert.equal(findAll(dialog, item => item.props?.role === 'switch').length, 2, 'GitHub and Mailbox both stay in the dialog')
  assert.match(textOf(dialog), /ada@example\.com/)
  dialog.props.children[0].props.onMouseDown()
  assert.deepEqual(calls.at(-1), ['close'])
})

test('the connectors dialog keeps other Bots off when toggling Mailbox', () => {
  const client = loadClient()
  const calls = []
  const actions = {
    connectorSet: (id, patch) => { calls.push({ id, patch }); return Promise.resolve() },
    closeBotConnectors: () => {},
  }
  const bot = { id: 'b2', name: 'Ada' }
  const roster = offFor => ({ connectors: { connectors: [], mail: { accounts: [{ id: 'a1', address: 'me@example.com' }], offFor } } })
  const mailboxSwitch = node => findAll(node, item => item.props?.role === 'switch')[0]

  // b1 already has Mailbox off; b2 sees it on, and turning b2 off keeps b1 in offFor.
  let dialog = expand(client.ConnectorsDialog({ bot, roster: roster(['b1']), actions }))
  assert.equal(mailboxSwitch(dialog).props['aria-checked'], true)
  click(mailboxSwitch(dialog))
  assert.deepEqual(structuredClone(calls), [{ id: 'mail', patch: { offFor: ['b1', 'b2'] } }])

  // Once the host returns offFor including b2, the switch renders off and turning it back on keeps b1 off.
  calls.length = 0
  dialog = expand(client.ConnectorsDialog({ bot, roster: roster(['b1', 'b2']), actions }))
  assert.equal(mailboxSwitch(dialog).props['aria-checked'], false)
  click(mailboxSwitch(dialog))
  assert.deepEqual(structuredClone(calls), [{ id: 'mail', patch: { offFor: ['b1'] } }])
})

test('the capabilities summary opens a dialog with only the per-capability switches', () => {
  const client = loadClient()
  const calls = []
  const actions = {
    openBotCapabilities: id => calls.push(['open', id]),
    closeBotCapabilities: () => calls.push(['close']),
    setBotCapability: () => Promise.resolve(),
  }
  const bot = { id: 'b2', name: 'Grace', capabilities: ['search'], packs: [] }
  const roster = {
    capabilities: [
      { name: 'search', kind: 'mcp', transport: 'stdio', approved: true },
      { name: 'notes', kind: 'skill' },
    ],
    capabilityStatuses: {},
  }
  const Card = ({ title, children }) => ({ type: 'section', props: { title, children } })
  const card = expand(client.BotCapabilitiesCard({ bot, roster, actions, Card }))
  assert.match(textOf(card), /1 of 2 on/)
  assert.equal(findAll(card, item => item.type === 'button' && item.props?.['aria-pressed'] !== undefined).length, 0, 'the settings card is a summary only')
  click(buttonByText(card, 'Configure capabilities'))
  assert.deepEqual(calls, [['open', 'b2']])

  const dialog = expand(client.CapabilitiesDialog({ bot, roster, actions }))
  assert.equal(findAll(dialog, item => item.props?.role === 'dialog').length, 1)
  assert.match(textOf(dialog), /For Grace/)
  assert.ok(!textOf(dialog).includes('Shared capabilities'), 'shared capability management stays in the Settings page')
  assert.equal(buttonByText(dialog, 'Add capability'), undefined, 'the dialog has no shared management entry')
  const modes = findAll(dialog, item => item.type === 'button' && item.props?.['aria-pressed'] !== undefined)
  assert.equal(modes.length, 6, 'both capabilities keep always on, in catalog and off')
  dialog.props.children[0].props.onMouseDown()
  assert.deepEqual(calls.at(-1), ['close'])
})
