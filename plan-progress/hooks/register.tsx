import { atom, read, update } from 'claude-code'
import type { CoreEngineInterface, Register } from 'claude-code'

import type { BgTask, PeerSession, Phase, Plan, PlanTask, TaskStatus, View } from '../types'

type Dollar = CoreEngineInterface

const PANE = 'plan-progress'
const TITLE = 'Plan Progress'
const SOUND = 'sounds/done.wav'
/** A peer whose file was not refreshed for this long is treated as gone. */
const PEER_STALE_MS = 90_000

const EMPTY: Plan = {
  goal: null,
  isGoal: false,
  toolPhase: null,
  tasks: [],
  startedAt: null,
  finishedAt: null,
}

// Change a shape tag when that value's fields change: it declines what an
// earlier version stored, which outlives a reload.
const plan = atom({ plugin: 'plan-progress', key: 'plan' } as const, EMPTY, { shape: 'plan-1' })
const view = atom({ plugin: 'plan-progress', key: 'view' } as const, 'plan' as View)
const peers = atom({ plugin: 'plan-progress', key: 'peers' } as const, [] as PeerSession[], {
  shape: 'peers-1',
})
const now = atom({ plugin: 'plan-progress', key: 'now' } as const, 0)
const lastPrompt = atom({ plugin: 'plan-progress', key: 'lastPrompt' } as const, '')
const isMuted = atom({ plugin: 'plan-progress', key: 'isMuted' } as const, false)
const closedFor = atom({ plugin: 'plan-progress', key: 'closedFor' } as const, 0)
const bg = atom({ plugin: 'plan-progress', key: 'bg' } as const, [] as BgTask[], { shape: 'bg-1' })
/** Finished background tasks stay listed this long, then drop off. */
const BG_KEEP_MS = 10 * 60_000

// ---------------------------------------------------------------------------
// Pure helpers

const PHASE_LABEL: Record<Phase | 'done', string> = {
  researching: 'Researching',
  planning: 'Planning',
  building: 'Building',
  testing: 'Testing',
  auditing: 'Auditing',
  done: 'Done',
}

const PHASE_COLOR: Record<Phase | 'done', string> = {
  researching: 'suggestion',
  planning: 'planMode',
  building: 'warning',
  testing: 'autoAccept',
  auditing: 'merged',
  done: 'success',
}

const TEXT_PHASES: readonly (readonly [RegExp, Phase])[] = [
  [/\b(audit|review|inspect|double-check|security)/i, 'auditing'],
  [/\b(test|verif|validat|type-?check|lint|run )/i, 'testing'],
  [/\b(research|investigat|explor|read|understand|look into|find|search|analy|survey|map )/i, 'researching'],
  [/\b(plan|design|outline|spec|decide|architect)/i, 'planning'],
  [/\b(build|implement|writ|add|creat|fix|refactor|updat|edit|wire|integrat|make|generat|port|migrat)/i, 'building'],
]

const TEST_COMMAND =
  /\b(test|tests|jest|vitest|pytest|mocha|cargo (test|check)|go (test|vet)|tsc|typecheck|plugin (test|validate)|ctest|phpunit|rspec|npm run (build|check))\b/i
const AUDIT_COMMAND = /\b(audit|eslint|lint|clippy|ruff|semgrep|bandit|git diff|git status)\b/i

function phaseOfText(text: string): Phase | null {
  for (const [re, phase] of TEXT_PHASES) if (re.test(text)) return phase
  return null
}

function phaseOfTool(tool: string, input: Record<string, unknown>, p: Plan): Phase | null {
  const str = (k: string) => (typeof input[k] === 'string' ? (input[k] as string) : '')
  switch (tool) {
    case 'Read':
    case 'Grep':
    case 'Glob':
    case 'WebFetch':
    case 'WebSearch':
    case 'LSP':
      return 'researching'
    case 'EnterPlanMode':
    case 'ExitPlanMode':
      return 'planning'
    case 'TaskCreate':
    case 'TodoWrite':
      // Making the list is planning; adding a step mid-way is not a phase change.
      return p.tasks.some(t => t.status !== 'pending') ? null : 'planning'
    case 'Edit':
    case 'Write':
    case 'MultiEdit':
    case 'NotebookEdit':
      return 'building'
    case 'Bash':
    case 'PowerShell': {
      const cmd = str('command')
      if (TEST_COMMAND.test(cmd)) return 'testing'
      if (AUDIT_COMMAND.test(cmd)) return 'auditing'
      return null
    }
    case 'Skill':
      return /review|audit|security|simplify/i.test(str('skill')) ? 'auditing' : null
    case 'Agent': {
      const kind = str('subagent_type')
      if (kind === 'Explore') return 'researching'
      if (kind === 'Plan') return 'planning'
      return phaseOfText(str('description'))
    }
    default:
      return null
  }
}

function counts(p: Plan) {
  const total = p.tasks.length
  const done = p.tasks.filter(t => t.status === 'completed').length
  return { total, done, pct: total === 0 ? 0 : Math.round((done / total) * 100) }
}

function isFinished(p: Plan) {
  const { total, done } = counts(p)
  return total > 0 && done === total
}

function currentPhase(p: Plan): Phase | 'done' | null {
  if (isFinished(p)) return 'done'
  const active = p.tasks.find(t => t.status === 'in_progress')
  const fromTask = active ? phaseOfText(`${active.activeForm ?? ''} ${active.subject}`) : null
  // A test run or an audit is a strong signal; otherwise the step's own words win.
  if (p.toolPhase === 'testing' || p.toolPhase === 'auditing') return p.toolPhase
  return fromTask ?? p.toolPhase ?? (p.tasks.length > 0 ? 'planning' : null)
}

function elapsed(p: Plan, at: number) {
  if (p.startedAt === null) return '0:00'
  const ms = Math.max(0, (p.finishedAt ?? at) - p.startedAt)
  const s = Math.floor(ms / 1000)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = String(s % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}

function oneLine(text: string, max = 240) {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

function baseName(path: string) {
  const parts = path.split(/[\\/]+/).filter(Boolean)
  return parts[parts.length - 1] ?? path
}

/** A fresh plan when there is none or the last one is finished. */
function fresh(p: Plan, at: number, prompt: string): Plan {
  const isStale = p.tasks.length === 0 || isFinished(p)
  if (!isStale) return p
  return {
    ...EMPTY,
    goal: p.isGoal ? p.goal : prompt ? oneLine(prompt) : p.goal,
    isGoal: p.isGoal,
    startedAt: at,
  }
}

function settle(p: Plan, at: number): Plan {
  const finished = isFinished(p)
  if (finished && p.finishedAt === null) return { ...p, finishedAt: at }
  if (!finished && p.finishedAt !== null) return { ...p, finishedAt: null }
  return p
}

function asStatus(s: unknown): TaskStatus | null {
  return s === 'pending' || s === 'in_progress' || s === 'completed' ? s : null
}

// ---------------------------------------------------------------------------
// Background tasks

function bgEnded(s: string): BgTask['status'] {
  if (/fail|error/i.test(s)) return 'failed'
  if (/kill|stop|cancel/i.test(s)) return 'killed'
  return 'completed'
}

function prettyTool(tool: string) {
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool)
  const [, server = '', name = ''] = mcp ?? []
  return mcp ? `${server}: ${name.replace(/_/g, ' ')}` : tool
}

/** The background task a finished tool call started, if it started one. */
function bgFromCall(tool: string, input: Record<string, unknown>, result: Record<string, unknown>, text: string, at: number): BgTask | null {
  const str = (k: string) => (typeof input[k] === 'string' ? (input[k] as string) : '')
  const shellId = typeof result.backgroundTaskId === 'string' ? result.backgroundTaskId : null
  const moved = /background as (?:task )?([A-Za-z0-9_-]{4,})/i.exec(text)
  const id = shellId ?? moved?.[1] ?? null
  if (id === null) return null
  const label =
    str('description') ||
    (str('command') ? oneLine(str('command'), 80) : '') ||
    prettyTool(tool)
  const kind = tool === 'Bash' || tool === 'PowerShell' ? 'shell' : tool === 'Agent' ? 'agent' : 'tool'
  return { id, label: oneLine(label, 90), kind, status: 'running', startedAt: at, endedAt: null }
}

function pruneBg(list: BgTask[], at: number): BgTask[] {
  return list.filter(t => t.endedAt === null || at - t.endedAt < BG_KEEP_MS).slice(-20)
}

async function changeBg($: Dollar, fn: (list: BgTask[], at: number) => BgTask[]) {
  const at = await $.clock.now()
  const next = await update($, bg, list => pruneBg(fn(list, at), at))
  await update($, now, () => at)
  showStatus($, await read($, plan), at, next)
}

// ---------------------------------------------------------------------------
// Per-load module values (recomputed by session.start after a reload)

let sessionId = ''
let peerDir = ''
let project = ''
let system = ''
let ticks = 0

async function publish($: Dollar, isEnded = false) {
  if (!peerDir || !sessionId) return
  const p = await read($, plan)
  if (p.tasks.length === 0 && p.goal === null && !isEnded) return
  const { total, done } = counts(p)
  const doc: PeerSession = {
    sessionId,
    project,
    goal: p.goal,
    phase: currentPhase(p),
    done,
    total,
    startedAt: p.startedAt,
    finishedAt: p.finishedAt,
    updatedAt: await $.clock.now(),
    ...(isEnded ? { isEnded: true } : {}),
  }
  await $.fs.write(`${peerDir}/${sessionId}.json`, JSON.stringify(doc))
}

async function refreshPeers($: Dollar) {
  if (!peerDir) return
  if (!(await $.fs.exists(peerDir))) {
    await update($, peers, () => [])
    return
  }
  const at = await $.clock.now()
  const found: PeerSession[] = []
  for (const entry of await $.fs.list(peerDir)) {
    if (entry.kind !== 'file' || !entry.name.endsWith('.json')) continue
    if (entry.name === `${sessionId}.json`) continue
    if (at - entry.mtimeMs > PEER_STALE_MS) continue
    try {
      const doc = JSON.parse(String(await $.fs.read(`${peerDir}/${entry.name}`))) as PeerSession
      if (doc.isEnded || at - doc.updatedAt > PEER_STALE_MS) continue
      if (doc.total === 0 && doc.goal === null) continue
      found.push(doc)
    } catch {
      // A file mid-write or from another version: skip it this round.
    }
  }
  found.sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))
  await update($, peers, () => found)
}

async function changePlan($: Dollar, fn: (p: Plan, at: number) => Plan) {
  const at = await $.clock.now()
  const next = await update($, plan, p => settle(fn(p, at), at))
  await update($, now, () => at)
  showStatus($, next, at, await read($, bg))
  await maybeOpen($, next)
  await publish($)
  return next
}

function showStatus($: Dollar, p: Plan, at: number, tasks: BgTask[]) {
  const { total, done, pct } = counts(p)
  const running = tasks.filter(t => t.status === 'running').length
  const bgPart = running > 0 ? `${running} in background` : ''
  if (total === 0) {
    $.ui.status(bgPart ? `Plan Progress · ${bgPart}` : undefined)
    return
  }
  const phase = currentPhase(p)
  $.ui.status(
    `Plan ${done}/${total} · ${pct}%${phase ? ` · ${PHASE_LABEL[phase]}` : ''} · ${elapsed(p, at)}` +
      (bgPart ? ` · ${bgPart}` : ''),
  )
}

/** Opens the pane once per plan when it is a multi-step task or a goal. */
async function maybeOpen($: Dollar, p: Plan) {
  const isWorthIt = p.tasks.length >= 2 || p.isGoal
  if (!isWorthIt || p.startedAt === null) return
  if ((await read($, closedFor)) === p.startedAt) return
  const open = (await $.ui.panes()).some(pane => pane.id === PANE)
  if (!open) await $.ui.open({ id: PANE, title: TITLE })
}

async function chime($: Dollar) {
  if (await read($, isMuted)) return
  const file = `${$.plugin.root}/${SOUND}`
  if (system === 'Windows_NT') {
    const path = file.replace(/\//g, '\\').replace(/'/g, "''")
    await $.process.run([
      'powershell.exe',
      '-NoProfile',
      '-NonInteractive',
      '-WindowStyle',
      'Hidden',
      '-Command',
      `(New-Object System.Media.SoundPlayer '${path}').PlaySync()`,
    ])
    return
  }
  if (system === 'Linux') {
    for (const player of ['paplay', 'aplay', 'pw-play']) {
      try {
        const { exitCode } = await $.process.run([player, file])
        if (exitCode === 0) return
      } catch {
        // Not installed: try the next player.
      }
    }
    return
  }
  await $.audio.play({ asset: SOUND })
}

// ---------------------------------------------------------------------------

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    sessionId = await $.session.id()
    project = baseName(await $.session.root())
    system = (await $.session.machine()).sysname
    const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME')) ?? ''
    peerDir = home ? `${home.replace(/\\/g, '/')}/.claude/plan-progress/sessions` : ''

    await $.command.register({
      name: 'plan-progress',
      description: 'Show the Plan Progress pane (args: all, plan, close, mute, unmute, reset)',
      argumentHint: '[all|plan|close|mute|unmute|reset]',
    })

    $.clock.every(1000, () => {
      void (async () => {
        ticks += 1
        const p = await read($, plan)
        const at = await $.clock.now()
        const isRunning = p.startedAt !== null && p.finishedAt === null && p.tasks.length > 0
        const tasks = await read($, bg)
        const hasBg = tasks.some(t => t.status === 'running')
        if (isRunning || hasBg) {
          await update($, now, () => at)
          showStatus($, p, at, tasks)
        }
        if (ticks % 30 === 0 && tasks.length > pruneBg(tasks, at).length) {
          await update($, bg, list => pruneBg(list, at))
        }
        if (ticks % 15 === 0 && (isRunning || p.isGoal)) await publish($)
        if (ticks % 5 === 0 && (await read($, view)) === 'all') await refreshPeers($)
      })().catch(() => undefined)
    })

    const p = await read($, plan)
    showStatus($, p, await $.clock.now(), await read($, bg))

    return started
  })

  on('session.end', async ($, e, next) => {
    await publish($, true).catch(() => undefined)
    return next(e)
  })

  // The prompt a plan starts from stands in for its goal when no /goal is set.
  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined && e.text.trim() !== '' && !e.text.startsWith('/')) {
      await update($, lastPrompt, () => e.text)
    }
    return next(e)
  })

  // A short chime whenever the main loop finishes a turn.
  on('turn.complete', async ($, e, next) => {
    const answered = await next(e)
    if (e.agentId === undefined && e.reason !== 'aborted') {
      $.clock.after(1, () => {
        void chime($).catch(() => undefined)
      })
    }
    return answered
  })

  // /goal <condition>, /goal clear
  on('command.run', { command: 'goal' }, async ($, e, next) => {
    const ran = await next(e)
    const args = e.args.trim()
    if (args === '') return ran
    if (/^(clear|off|stop|reset)$/i.test(args)) {
      await changePlan($, p => ({ ...p, isGoal: false }))
    } else {
      await changePlan($, (p, at) => ({
        ...(p.tasks.length === 0 || isFinished(p) ? { ...EMPTY, startedAt: at } : p),
        goal: oneLine(args, 500),
        isGoal: true,
      }))
    }
    return ran
  }).catch(($, e, next) => next(e))

  on('tool.call', async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny !== undefined || ran.isError === true) return ran

    const tool = String(e.tool)
    const input = e as unknown as Record<string, unknown>
    const result = (ran.result ?? {}) as Record<string, unknown>
    const prompt = await read($, lastPrompt)

    const started = bgFromCall(tool, input, result, ran.text ?? '', await $.clock.now())
    if (started !== null) {
      await changeBg($, list => [...list.filter(t => t.id !== started.id), started])
    }

    switch (tool) {
      case 'TaskCreate': {
        const task = result.task as { id?: string; subject?: string } | undefined
        const id = String(task?.id ?? `t${Date.now()}`)
        const subject = String(task?.subject ?? input.subject ?? 'Step')
        const activeForm = typeof input.activeForm === 'string' ? input.activeForm : undefined
        await changePlan($, (p, at) => {
          const base = fresh(p, at, prompt)
          const tasks = base.tasks.filter(t => t.id !== id)
          const added: PlanTask = { id, subject, status: 'pending', ...(activeForm ? { activeForm } : {}) }
          return {
            ...base,
            tasks: [...tasks, added],
            toolPhase: phaseOfTool(tool, input, base) ?? base.toolPhase,
          }
        })
        return ran
      }

      case 'TaskUpdate': {
        const id = String(input.taskId ?? '')
        const raw = input.status
        await changePlan($, p => {
          if (raw === 'deleted') return { ...p, tasks: p.tasks.filter(t => t.id !== id) }
          const status = asStatus(raw)
          const startsNow = status === 'in_progress'
          return {
            ...p,
            toolPhase: startsNow ? null : p.toolPhase,
            tasks: p.tasks.map(t =>
              t.id !== id
                ? t
                : {
                    ...t,
                    ...(status ? { status } : {}),
                    ...(typeof input.subject === 'string' ? { subject: input.subject } : {}),
                    ...(typeof input.activeForm === 'string' ? { activeForm: input.activeForm } : {}),
                  },
            ),
          }
        })
        return ran
      }

      case 'TaskList': {
        const listed = Array.isArray(result.tasks) ? (result.tasks as Record<string, unknown>[]) : []
        if (listed.length === 0) return ran
        await changePlan($, (p, at) => {
          const base = p.startedAt === null ? fresh(p, at, prompt) : p
          const old = new Map(base.tasks.map(t => [t.id, t]))
          const tasks: PlanTask[] = listed.map(t => {
            const id = String(t.id)
            const known = old.get(id)
            return {
              ...(known ?? {}),
              id,
              subject: String(t.subject ?? known?.subject ?? 'Step'),
              status: asStatus(t.status) ?? known?.status ?? 'pending',
            }
          })
          return { ...base, tasks }
        })
        return ran
      }

      case 'TodoWrite': {
        const todos = Array.isArray(input.todos)
          ? (input.todos as { content?: string; status?: string; activeForm?: string }[])
          : []
        await changePlan($, (p, at) => {
          const wasDone = p.tasks.length > 0 && isFinished(p)
          const isNew = todos.length > 0 && todos.every(t => t.status === 'pending')
          const base = p.tasks.length === 0 || (wasDone && isNew) ? fresh(p, at, prompt) : p
          const prevActive = base.tasks.find(t => t.status === 'in_progress')?.id
          const tasks: PlanTask[] = todos.map((t, i) => ({
            id: `todo-${i}`,
            subject: String(t.content ?? 'Step'),
            status: asStatus(t.status) ?? 'pending',
            ...(t.activeForm ? { activeForm: t.activeForm } : {}),
          }))
          const nowActive = tasks.find(t => t.status === 'in_progress')?.id
          const planning = phaseOfTool(tool, input, base)
          return {
            ...base,
            tasks,
            toolPhase: nowActive !== prevActive ? planning : (planning ?? base.toolPhase),
          }
        })
        return ran
      }

      case 'SetGoal': {
        const condition = String(result.condition ?? input.condition ?? '')
        if (condition) {
          await changePlan($, (p, at) => ({
            ...(p.tasks.length === 0 || isFinished(p) ? { ...EMPTY, startedAt: at } : p),
            goal: oneLine(condition, 500),
            isGoal: true,
          }))
        }
        return ran
      }

      case 'GetGoal': {
        const condition = result.condition
        if (condition === null) {
          const p = await read($, plan)
          if (p.isGoal) await changePlan($, q => ({ ...q, isGoal: false }))
        } else if (typeof condition === 'string' && condition) {
          await changePlan($, q => ({ ...q, goal: oneLine(condition, 500), isGoal: true }))
        }
        return ran
      }

      default: {
        const p = await read($, plan)
        if (p.tasks.length === 0 || p.finishedAt !== null) return ran
        const phase = phaseOfTool(tool, input, p)
        if (phase !== null && phase !== p.toolPhase) {
          await changePlan($, q => ({ ...q, toolPhase: phase }))
        }
        return ran
      }
    }
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'plan-progress' }, async ($, e) => {
    const arg = e.args.trim().toLowerCase()
    if (arg === 'mute' || arg === 'unmute') {
      await update($, isMuted, () => arg === 'mute')
      return { text: arg === 'mute' ? 'Plan Progress: turn chime muted.' : 'Plan Progress: turn chime on.' }
    }
    if (arg === 'close' || arg === 'hide') {
      const p = await read($, plan)
      // Stays closed for this plan; a new plan, or /plan-progress, opens it again.
      await update($, closedFor, () => p.startedAt ?? -1)
      await $.ui.close({ id: PANE })
      return { text: 'Plan Progress closed. /plan-progress opens it again.' }
    }
    if (arg === 'reset') {
      await update($, plan, () => EMPTY)
      $.ui.status(undefined)
      await publish($, true)
      return { text: 'Plan Progress: plan cleared.' }
    }
    const v: View = arg === 'all' ? 'all' : 'plan'
    await update($, view, () => v)
    if (v === 'all') await refreshPeers($)
    await update($, closedFor, () => 0)
    await $.ui.open({ id: PANE, title: TITLE })
    return { text: `Plan Progress opened${v === 'all' ? ' (All tasks)' : ''}.` }
  })

  // A background task's notification arrives as a row: mark that task finished.
  on('session.append', async ($, e, next) => {
    const stored = await next(e)
    if (e.message.role !== 'user' && e.message.type !== 'user') return stored
    const text = JSON.stringify(e.message.content ?? '')
    const id = /<task-id>\s*([A-Za-z0-9_-]+)\s*<\/task-id>/.exec(text)?.[1]
    if (id === undefined) return stored
    const status = /<status>\s*([a-z_]+)\s*<\/status>/i.exec(text)?.[1] ?? 'completed'
    const summary = /<summary>([\s\S]*?)<\/summary>/.exec(text)?.[1]
    await changeBg($, (list, at) => {
      const known = list.find(t => t.id === id)
      if (known === undefined) {
        // Started before this mod loaded: list it as already finished.
        const label = oneLine((summary ?? id).replace(/\\n|\\"/g, ' ').replace(/^Background command "|" completed.*$/g, ''), 90)
        return [...list, { id, label, kind: 'task', status: bgEnded(status), startedAt: at, endedAt: at }]
      }
      return list.map(t => (t.id === id ? { ...t, status: bgEnded(status), endedAt: at } : t))
    })
    return stored
  }).catch(($, e, next) => next(e))

  // At each turn's end the engine lists what is still running: the source of truth.
  on('classic.Stop', async ($, e, next) => {
    const ran = await next(e)
    const live = (e as { background_tasks?: { id: string; type: string; status: string; description: string; command?: string }[] }).background_tasks
    if (!Array.isArray(live)) return ran
    await changeBg($, (list, at) => {
      const liveIds = new Set(live.map(t => t.id))
      const kept = list.map(t =>
        t.status === 'running' && !liveIds.has(t.id) ? { ...t, status: 'completed' as const, endedAt: at } : t,
      )
      for (const t of live) {
        if (kept.some(k => k.id === t.id)) continue
        const label = oneLine(t.description || t.command || t.type, 90)
        kept.push({ id: t.id, label, kind: t.type, status: 'running', startedAt: at, endedAt: null })
      }
      return kept
    })
    return ran
  }).catch(($, e, next) => next(e))

  // Remember a close by the person, so the pane doesn't pop back for this plan.
  on('ui.close', async ($, e, next) => {
    if (e.id === PANE && e.origin.kind === 'person') {
      const p = await read($, plan)
      if (p.startedAt !== null) await update($, closedFor, () => p.startedAt ?? 0)
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Progress } = $.ui.resolve(e)
    const p = await read($, plan)
    const v = await read($, view)
    const at = Math.max(await read($, now), p.startedAt ?? 0)
    const others = await read($, peers)
    const tasks = await read($, bg)
    const width = Math.max(20, e.props.bodyColumns)

    const runningBg = tasks.filter(t => t.status === 'running')
    const bgSection =
      tasks.length === 0 ? null : (
        <Box flexDirection="column">
          <Text dimColor>
            Background · {runningBg.length} running
            {tasks.length > runningBg.length ? ` · ${tasks.length - runningBg.length} finished` : ''}
          </Text>
          {[...runningBg, ...tasks.filter(t => t.status !== 'running').reverse()].map(t => {
            const took = elapsed({ ...EMPTY, startedAt: t.startedAt, finishedAt: t.endedAt }, at)
            return t.status === 'running' ? (
              <Text wrap="truncate-end">
                <Text color="warning">⟳ </Text>
                <Text bold>{t.label}</Text>
                <Text dimColor> · {took}</Text>
              </Text>
            ) : (
              <Text wrap="truncate-end">
                <Text color={t.status === 'completed' ? 'success' : 'error'}>
                  {t.status === 'completed' ? '✔ ' : '✖ '}
                </Text>
                <Text dimColor>
                  {t.label} · {t.status === 'completed' ? took : t.status}
                </Text>
              </Text>
            )
          })}
        </Box>
      )

    const tabs = (
      <Box flexDirection="row" gap={1}>
        <Button
          key="tab-plan"
          label="Plan"
          variant={v === 'plan' ? 'primary' : 'secondary'}
          onPress={() => update($, view, () => 'plan' as View)}
        />
        <Button
          key="tab-all"
          label={`All tasks${others.length > 0 ? ` (${others.length})` : ''}`}
          variant={v === 'all' ? 'primary' : 'secondary'}
          onPress={async () => {
            await update($, view, () => 'all' as View)
            await refreshPeers($)
          }}
        />
      </Box>
    )

    if (v === 'all') {
      const mine = counts(p)
      const minePhase = currentPhase(p)
      return (
        <Box flexDirection="column" gap={1}>
          {tabs}
          <Box flexDirection="column">
            <Text bold>This session · {project}</Text>
            {mine.total === 0 && p.goal === null ? (
              <Text dimColor>No plan running here.</Text>
            ) : (
              <Box flexDirection="column">
                <Text wrap="truncate-end">{p.goal ?? 'Multi-step task'}</Text>
                <Progress
                  label={p.goal ?? 'This session'}
                  value={mine.done}
                  max={Math.max(1, mine.total)}
                  valueText={`${mine.done}/${mine.total} · ${mine.pct}%`}
                  color={minePhase ? PHASE_COLOR[minePhase] : undefined}
                />
                <Text dimColor>
                  {minePhase ? PHASE_LABEL[minePhase] : '—'} · {elapsed(p, at)}
                </Text>
              </Box>
            )}
          </Box>
          <Box flexDirection="column" gap={1}>
            <Text bold>Other sessions</Text>
            {others.length === 0 && (
              <Text dimColor>No other sessions are running a plan or goal right now.</Text>
            )}
            {others.map(o => {
              const pct = o.total === 0 ? 0 : Math.round((o.done / o.total) * 100)
              const phase = o.phase
              const ago = elapsed(
                { ...EMPTY, startedAt: o.startedAt, finishedAt: o.finishedAt },
                Math.max(at, o.updatedAt),
              )
              return (
                <Box flexDirection="column">
                  <Text wrap="truncate-end">
                    <Text bold>{o.project}</Text>
                    <Text dimColor> · {o.goal ?? 'Multi-step task'}</Text>
                  </Text>
                  <Progress
                    label={`${o.project}: ${o.goal ?? 'plan'}`}
                    value={o.done}
                    max={Math.max(1, o.total)}
                    valueText={`${o.done}/${o.total} · ${pct}%`}
                    color={phase ? PHASE_COLOR[phase] : undefined}
                  />
                  <Text dimColor>
                    {phase ? PHASE_LABEL[phase] : '—'} · {ago}
                  </Text>
                </Box>
              )
            })}
          </Box>
        </Box>
      )
    }

    const { total, done, pct } = counts(p)
    const phase = currentPhase(p)
    const room = Math.max(3, (e.viewport?.rows ?? 30) - 12)
    const activeIdx = p.tasks.findIndex(t => t.status === 'in_progress')
    // Keep the step in progress in view when the list is longer than the pane.
    const from = Math.max(0, Math.min(p.tasks.length - room, (activeIdx < 0 ? 0 : activeIdx) - 2))
    const shown = p.tasks.slice(from, from + room)

    if (total === 0 && p.goal === null) {
      return (
        <Box flexDirection="column" gap={1}>
          {tabs}
          {bgSection ?? (
            <Text dimColor>
              No multi-step task yet. This pane fills in when Claude builds a task list, sets a
              /goal or leaves work running in the background.
            </Text>
          )}
        </Box>
      )
    }

    return (
      <Box flexDirection="column" gap={1}>
        {tabs}
        <Box flexDirection="column">
          <Text dimColor>{p.isGoal ? 'Goal' : 'Task'}</Text>
          <Text bold maxLines={4}>
            {p.goal ?? 'Multi-step task'}
          </Text>
        </Box>
        <Box flexDirection="row" justifyContent="space-between" width={width}>
          <Text>
            <Text dimColor>Phase </Text>
            <Text bold color={phase ? PHASE_COLOR[phase] : undefined}>
              {phase ? PHASE_LABEL[phase] : '—'}
            </Text>
          </Text>
          <Text tabular>
            <Text dimColor>Elapsed </Text>
            {elapsed(p, at)}
          </Text>
        </Box>
        <Progress
          label={total === 0 ? 'Waiting for steps' : `${done} of ${total} steps`}
          value={total === 0 ? undefined : done}
          max={Math.max(1, total)}
          valueText={total === 0 ? 'no steps yet' : `${done}/${total} · ${pct}%`}
          color={phase ? PHASE_COLOR[phase] : undefined}
        />
        <Box flexDirection="column">
          {from > 0 && <Text dimColor>… {from} earlier</Text>}
          {shown.map(t =>
            t.status === 'completed' ? (
              <Text wrap="truncate-end">
                <Text color="success">✔ </Text>
                <Text dimColor strikethrough>
                  {t.subject}
                </Text>
              </Text>
            ) : t.status === 'in_progress' ? (
              <Text wrap="truncate-end">
                <Text color="warning">▶ </Text>
                <Text bold>{t.activeForm ?? t.subject}</Text>
              </Text>
            ) : (
              <Text wrap="truncate-end">
                <Text dimColor>○ </Text>
                {t.subject}
              </Text>
            ),
          )}
          {from + room < p.tasks.length && (
            <Text dimColor>… {p.tasks.length - from - room} more</Text>
          )}
        </Box>
        {bgSection}
      </Box>
    )
  })
}
