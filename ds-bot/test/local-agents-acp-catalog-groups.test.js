// A model select can answer as groups of leaves (#3597): the host used to read only
// the top level, so a grouped catalog became group headings with no thinking levels
// and no leaf models. modelsFromProbe now reads the leaves at any depth.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { modelsFromProbe } from '../src/host/local-agents/acp.js'

const groupedModelOption = (currentValue = 'leaf-b') => ({
  configOptions: [{
    id: 'model',
    category: 'model',
    currentValue,
    options: [
      {
        id: 'anthropic',
        name: 'Anthropic',
        options: [
          { value: 'leaf-a', name: 'Claude A' },
          { value: 'leaf-b', name: 'Claude B' },
        ],
      },
      {
        id: 'openai',
        name: 'OpenAI',
        options: [
          { value: 'leaf-c', name: 'GPT C' },
          { id: 'leaf-d', name: 'GPT D' },
        ],
      },
      { value: 'leaf-e', name: 'Standalone E' },
    ],
  }],
})

test('a grouped model select yields its leaves instead of the group headings', () => {
  const models = modelsFromProbe(groupedModelOption())
  assert.deepEqual(models.map(model => model.id), ['leaf-a', 'leaf-b', 'leaf-c', 'leaf-d', 'leaf-e'])
  assert.deepEqual(models.map(model => model.name), ['Claude A', 'Claude B', 'GPT C', 'GPT D', 'Standalone E'])
  assert.equal(models.some(model => model.id === 'anthropic' || model.id === 'openai'), false, 'a group heading is not a model')
})

test('a grouped model select still carries the per-model thinking levels', () => {
  const probe = groupedModelOption('leaf-b')
  probe.configOptions.push({
    id: 'thought_level',
    category: 'thought_level',
    currentValue: 'medium',
    options: [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }],
  })
  const models = modelsFromProbe(probe, {
    modelScopedThoughtLevels: true,
    modelThoughtOptions: new Map([
      ['leaf-a', [{ value: 'low', name: 'Low' }]],
      ['leaf-b', [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }]],
    ]),
  })
  assert.deepEqual(models.map(model => model.id), ['leaf-a', 'leaf-b', 'leaf-c', 'leaf-d', 'leaf-e'])
  assert.deepEqual(models.find(model => model.id === 'leaf-a').reasoning.efforts.map(effort => effort.id), ['low'])
  assert.deepEqual(models.find(model => model.id === 'leaf-b').reasoning.efforts.map(effort => effort.id), ['low', 'medium'])
})

test('a flat model select keeps working exactly as before', () => {
  const models = modelsFromProbe({
    configOptions: [{
      id: 'model',
      category: 'model',
      currentValue: 'flat-a',
      options: [{ value: 'flat-a', name: 'Flat A' }, { value: 'flat-b', name: 'Flat B' }],
    }],
  })
  assert.deepEqual(models.map(model => model.id), ['flat-a', 'flat-b'])
})
