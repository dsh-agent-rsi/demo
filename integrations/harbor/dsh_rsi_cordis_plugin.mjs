import { existsSync, readFileSync, writeFileSync } from 'node:fs'

export const name = 'dsh-rsi-harness-injector'

function tryRootId(subagentsSvc, stepAgent) {
  try {
    return subagentsSvc?.rootOf?.(stepAgent)?.id ?? null
  } catch {
    return null
  }
}

function writeSummary(summaryPath, state) {
  if (!summaryPath) return
  try {
    writeFileSync(summaryPath, JSON.stringify(state, null, 2) + '\n', 'utf8')
  } catch {
    // Best-effort diagnostics write; never fail agent teardown on summary IO.
  }
}

export function apply(ctx, config = {}) {
  let systemText = ''
  if (typeof config.systemPromptFile === 'string' && config.systemPromptFile.trim()) {
    if (!existsSync(config.systemPromptFile)) {
      throw new Error(`dsh-rsi-harness-injector: systemPromptFile not found: ${config.systemPromptFile}`)
    }
    systemText = readFileSync(config.systemPromptFile, 'utf8')
  } else if (typeof config.systemText === 'string') {
    systemText = config.systemText
  }

  const maxSteps = Number.isSafeInteger(config.maxSteps) && config.maxSteps > 0 ? config.maxSteps : null
  const maxTreeSteps = Number.isSafeInteger(config.maxTreeSteps) && config.maxTreeSteps > 0 ? config.maxTreeSteps : null
  const summaryPath = typeof config.runtimeSummaryPath === 'string' && config.runtimeSummaryPath.trim()
    ? config.runtimeSummaryPath.trim()
    : null

  const state = {
    systemInjected: false,
    maxSteps,
    maxTreeSteps,
    rootSteps: 0,
    treeSteps: 0,
    rootLimited: false,
    treeLimited: false,
    limitScope: null
  }
  writeSummary(summaryPath, state)

  if (systemText.trim()) {
    ctx.inject(['systemPrompt'], inner => {
      const sp = inner.systemPrompt
      if (sp && typeof sp.section === 'function') {
        sp.section({
          name: 'replay:variant-system',
          order: 10300,
          text: systemText,
          interpolate: false
        })
        state.systemInjected = true
        writeSummary(summaryPath, state)
      }
    })
  }

  if (maxSteps === null && maxTreeSteps === null) return

  let rootAgentId = null
  ctx.on('agent/pre-step', async ({ agent: stepAgent }, next) => {
    const subagentsSvc = ctx.get?.('subagents')
    if (rootAgentId === null && stepAgent?.id) {
      rootAgentId = tryRootId(subagentsSvc, stepAgent) ?? stepAgent.id
    }
    const isRoot = !rootAgentId || !stepAgent?.id || stepAgent.id === rootAgentId
    if (isRoot && maxSteps !== null && state.rootSteps >= maxSteps) {
      state.rootLimited = true
      state.limitScope = state.limitScope ?? 'root'
      writeSummary(summaryPath, state)
      return { kind: 'reject' }
    }
    if (maxTreeSteps !== null && state.treeSteps >= maxTreeSteps) {
      state.treeLimited = true
      state.limitScope = state.limitScope ?? 'tree'
      writeSummary(summaryPath, state)
      return { kind: 'reject' }
    }

    state.treeSteps += 1
    if (isRoot) state.rootSteps += 1
    let decision
    try {
      decision = await next()
    } catch (err) {
      state.treeSteps -= 1
      if (isRoot) state.rootSteps -= 1
      writeSummary(summaryPath, state)
      throw err
    }
    if (decision?.kind !== 'enter') {
      state.treeSteps -= 1
      if (isRoot) state.rootSteps -= 1
    }
    writeSummary(summaryPath, state)
    return decision
  }, { prepend: true })
}
