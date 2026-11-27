import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../index.js'
import { fakeContext } from './fake-ctx.js'

const waitFor = async (check, timeoutMs = 2000) => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (check()) return
    await new Promise(r => setTimeout(r, 10))
  }
}

async function startEnv({ roomWorkDir, roomPermission, botPermission } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-gtask-'))
  const workDir = join(home, 'team')
  const groupDir = roomWorkDir ? mkdtempSync(join(tmpdir(), 'ds-bot-grpdir-')) : undefined
  mkdirSync(workDir, { recursive: true })

  const team = {
    version: 1,
    mainBotIds: ['a'],
    workspaceId: 'w1',
    bots: {
      a: { id: 'a', name: 'Chief', role: 'Lead', sessionId: 'dm-a', createdAt: 1, ...(botPermission ? { permission: botPermission } : {}) },
      b: { id: 'b', name: 'Helper', role: 'Dev', sessionId: 'dm-b', createdAt: 2 },
      c: { id: 'c', name: 'Reviewer', role: 'QA', sessionId: 'dm-c', createdAt: 3 },
    },
    rooms: {
      r1: {
        id: 'r1',
        name: 'BuildGroup',
        sessionId: 'room-r1',
        members: ['a', 'b', 'c'],
        admin: 'a',
        mode: 'admin',
        sessions: { a: 'grp-r1-a', b: 'grp-r1-b', c: 'grp-r1-c' },
        log: [],
        seen: {},
        seq: 0,
        ...(groupDir ? { workDir: groupDir } : {}),
        ...(roomPermission ? { permission: roomPermission } : {}),
      },
    },
    agents: {},
    exchanges: [],
    exchangeTurns: {},
    works: {},
    questions: {},
    views: {},
    prefs: {},
    revision: 0,
  }
  writeFileSync(join(home, 'state.json'), JSON.stringify(team))

  const presetApplies = []
  const ctx = fakeContext({
    services: {
      approval: { request: async () => 'allowed-once' },
      permissionPresets: {
        catalog: () => ({ defaultPreset: 'workspace-write', options: [{ value: 'read-only' }, { value: 'workspace-write' }, { value: 'full-access' }] }),
        resolve: name => ({ value: name }),
        set: (session, preset) => { presetApplies.push({ sessionId: session.id, preset }) },
      },
    },
  })
  const agentMap = new Map()
  const deliveries = []
  const createdSessions = []
  const prompts = []
  let seqId = 0

  const makeAgent = (id, cwd = workDir) => {
    const events = []
    const followups = []
    const cancelled = []
    const session = {
      id,
      header: { cwd },
      events,
      _appending: false,
      get seq() { return events.length },
      requestHeader: () => undefined,
      deriveMessages: () => [],
      snapshotEvents: () => [...events],
    }
    const inbox = {
      nextStep: [],
      nextTurn: [],
      locate(msgId) {
        for (const [target, list] of [['next-turn', this.nextTurn], ['next-step', this.nextStep]]) {
          const index = list.findIndex(item => item?.id === msgId)
          if (index !== -1) return { target, index }
        }
        return undefined
      },
      prepend(queue, msg) { (queue === 'next-step' ? this.nextStep : this.nextTurn).unshift(msg) },
      append(queue, msg) { (queue === 'next-step' ? this.nextStep : this.nextTurn).push(msg) },
      remove(msgId) {
        if (session._appending) throw new Error('session append cannot reenter while another append is being published')
        for (const list of [this.nextStep, this.nextTurn]) {
          const at = list.findIndex(item => item?.id === msgId)
          if (at !== -1) { list.splice(at, 1); return true }
        }
        return false
      },
    }
    const agent = {
      id,
      session,
      status: 'idle',
      ctx: {
        tools: { register: () => () => {}, restrict: () => () => {} },
        on: () => () => {},
        effect: fn => fn?.(),
      },
      inbox,
      followup: (msg) => {
        followups.push(msg)
        events.push({ type: 'user/message', seq: events.length + 1, data: { source: msg.source, message: msg, content: msg.content } })
      },
      steer: (msg) => {
        followups.push(msg)
        events.push({ type: 'user/message', seq: events.length + 1, data: { source: msg.source, message: msg, content: msg.content } })
      },
      inject: (msg) => { followups.push(msg) },
      cancel: (cause) => cancelled.push(cause),
      whenIdle: () => Promise.resolve(),
      runMaintenance: fn => fn(AbortSignal.timeout(60_000)),
      followups,
      cancelled,
    }
    agentMap.set(id, agent)
    return agent
  }

  for (const id of ['dm-a', 'dm-b', 'dm-c', 'room-r1']) makeAgent(id, workDir)
  for (const id of ['grp-r1-a', 'grp-r1-b', 'grp-r1-c']) makeAgent(id, groupDir ?? workDir)

  Object.assign(ctx, {
    llm: { listProviders: () => [], listModels: async () => [], resolveModelInfo: async () => ({}) },
    workspaceRegistry: {
      get: () => ({ id: 'w1', path: workDir }),
      list: () => [{ id: 'w1', path: workDir }],
      resolveByPath: async () => undefined,
      create: async p => ({ id: 'w1', path: p }),
      archiveSession: async () => {},
    },
    sessionController: {
      create: async ({ title, cwd, workspaceId }) => {
        const sessionId = `ses-${++seqId}`
        createdSessions.push({ sessionId, title, cwd, workspaceId })
        makeAgent(sessionId, cwd ?? workDir)
        return { sessionId }
      },
      fork: async ({ sessionId: fromSid }) => {
        const sessionId = `fork-${++seqId}`
        const cwd = agentMap.get(fromSid)?.session.header.cwd ?? workDir
        makeAgent(sessionId, cwd)
        return { sessionId }
      },
      resolveAgent: async sessionId => ({ agent: agentMap.get(sessionId) ?? makeAgent(sessionId) }),
      page: async ({ address }) => {
        const events = agentMap.get(address.sessionId)?.session.events ?? []
        return { records: events.map(event => ({ event })), hasMore: false }
      },
      selectModel: async () => {},
      prompt: async req => { prompts.push(req) },
    },
    sessionTitle: { rename: async () => {} },
    sessions: { flush: async () => {} },
  })
  const origGet = ctx.get
  ctx.connection.fetch.register = () => () => {}
  Object.assign(ctx, { get: name => (name === 'agents' ? agentMap : origGet(name)) })

  const rt = createRuntime(ctx, { home })
  await rt.load()
  const origDeliver = rt.deliver
  rt.deliver = async (opts) => {
    deliveries.push(opts)
    return origDeliver(opts)
  }
  const tool = name => rt.teamTools.find(item => item.name === name)
  const emit = async (sessionId, type, data = {}) => {
    const agent = agentMap.get(sessionId) ?? makeAgent(sessionId)
    const event = { type, seq: agent.session.events.length + 1, data }
    agent.session.events.push(event)
    agent.session._appending = true
    try {
      for (const listener of ctx.listeners.get('session/event') ?? []) {
        if (listener.length >= 2) await listener(agent.session, event)
      }
    } finally {
      agent.session._appending = false
    }
    if (type === 'agent/inbox/spliced') {
      for (const message of data.inserted ?? []) {
        for (const listener of ctx.listeners.get('agent/inbox/inserted') ?? []) {
          listener({ agent, message })
        }
      }
    }
    await new Promise(r => setTimeout(r, 0))
  }
  const runHook = async (name, payload, leaf = async () => undefined) => {
    const chain = ctx.listeners.get(name) ?? []
    const step = (index) => {
      if (index >= chain.length) return leaf()
      const fn = chain[index]
      return fn.length >= 2 ? fn(payload, () => step(index + 1)) : Promise.resolve(fn(payload)).then(() => step(index + 1))
    }
    return step(0)
  }
  const stop = async () => {
    await ctx.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
    if (groupDir) rmSync(groupDir, { recursive: true, force: true, maxRetries: 5 })
  }
  return { home, workDir, groupDir, ctx, rt, agentMap, deliveries, createdSessions, presetApplies, prompts, tool, emit, runHook, stop }
}

test('a manual part switch opens a clean part for an idle own chat and leaves a busy one alone', async (t) => {
  const env = await startEnv()
  t.after(env.stop)

  const before = env.createdSessions.length
  const idle = await env.rt.switchPartNow('a')
  assert.deepEqual(idle.started, ['dm-a'])
  assert.deepEqual(idle.skipped, [])
  assert.equal(env.createdSessions.length, before + 1, 'the idle own chat moves to a fresh Session')
  const fresh = env.createdSessions.at(-1)
  assert.notEqual(fresh.sessionId, 'dm-a')
  // A manual switch is a clean part: the fresh Session opens with no handoff package.
  const followups = env.agentMap.get(fresh.sessionId)?.followups ?? []
  assert.equal(followups.some(message => message?.source?.handoff === true), false, 'a manual switch carries no handoff')
  assert.equal(env.rt.isSwitchingPart('dm-a'), false)

  const busy = env.agentMap.get('dm-b')
  busy.status = 'running'
  const created = env.createdSessions.length
  const result = await env.rt.switchPartNow('b')
  assert.deepEqual(result.started, [])
  assert.deepEqual(result.skipped, [{ sessionId: 'dm-b', reason: 'busy' }])
  assert.equal(env.rt.isSwitchingPart('dm-b'), false)
  assert.equal(env.createdSessions.length, created, 'a busy part must not be switched')
})
