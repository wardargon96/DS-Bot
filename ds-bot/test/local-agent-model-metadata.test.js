// DSH rejects a whole model catalog when one entry breaks its metadata contract:
// empty id, empty name, a repeated id, or a provider that is not the requested route
// (`session/model-unavailable: adapter returned invalid or duplicate model metadata`).
// The route then serves no model at all, and every fresh part of a Bot that runs on it
// fails to apply its model. listModels is the last gate before DSH, so it normalizes.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { LocalAgentAdapter } from '../src/host/local-agents/adapter.js'

const makeAdapter = ({ usedModels = () => [] } = {}) => new LocalAgentAdapter({
  rt: { warn: () => {} },
  customAgents: () => [{ id: 'fake', name: 'Fake ACP', command: 'x', args: [] }],
  findExecutable: path => path,
  spawnEngine: () => { throw new Error('listModels must not spawn a CLI') },
  usedModels,
})

const contract = (models, route) => {
  const ids = new Set()
  for (const model of models) {
    assert.equal(model.provider, route, 'provider is the route it was asked for')
    assert.equal(typeof model.id, 'string')
    assert.notEqual(model.id, '', 'an id is never empty')
    assert.equal(typeof model.name, 'string')
    assert.notEqual(model.name.trim(), '', 'a name is never empty')
    assert.equal(ids.has(model.id), false, `id ${model.id} appears once`)
    ids.add(model.id)
  }
}

test('listModels drops entries DSH would reject: empty id, empty name, repeated id', async () => {
  const route = 'local-acp-fake'
  const adapter = makeAdapter()
  adapter.modelCache.set(route, [
    { provider: route, id: 'good', name: 'Good' },
    { provider: route, id: 'no-name', name: '' },
    { provider: route, id: '', name: 'No id' },
    { provider: route, id: 'twice', name: 'First' },
    { provider: route, id: 'twice', name: 'Second' },
    { provider: 'somewhere-else', id: 42, name: '   ' },
  ])

  const models = await adapter.listModels(route)
  contract(models, route)
  assert.deepEqual(models.map(model => model.id), ['default', 'good', 'no-name', 'twice', '42'])
  assert.equal(models.find(model => model.id === 'no-name').name, 'no-name', 'an empty name falls back to the id')
  assert.equal(models.find(model => model.id === 'twice').name, 'First', 'the first entry of a repeated id wins')
  assert.equal(models.find(model => model.id === '42').name, '42', 'a numeric id becomes a string, and names it')
})

test('used-but-unlisted models come back legal too', async () => {
  const route = 'local-acp-fake'
  const adapter = makeAdapter({ usedModels: () => ['saved', 7] })
  const models = await adapter.listModels(route)
  contract(models, route)
  assert.deepEqual(models.map(model => model.id), ['default', 'saved', '7'])
})

test('a route with no cache still answers the CLI default only', async () => {
  const route = 'local-acp-fake'
  const models = await makeAdapter().listModels(route)
  contract(models, route)
  assert.deepEqual(models, [{ provider: route, id: 'default', name: 'CLI default', inputModalities: ['text', 'image'] }])
})

test('an unknown route lists nothing instead of throwing', async () => {
  assert.deepEqual(await makeAdapter().listModels('local-acp-missing'), [])
})
