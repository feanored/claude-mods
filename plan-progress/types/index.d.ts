export type Phase = 'researching' | 'planning' | 'building' | 'testing' | 'auditing'

export type TaskStatus = 'pending' | 'in_progress' | 'completed'

export type PlanTask = {
  id: string
  subject: string
  activeForm?: string
  status: TaskStatus
}

export type Plan = {
  /** The /goal condition, or the prompt that started the plan. */
  goal: string | null
  /** True when `goal` came from /goal or SetGoal. */
  isGoal: boolean
  /** The phase the latest tool call pointed at; cleared when a task starts. */
  toolPhase: Phase | null
  tasks: PlanTask[]
  startedAt: number | null
  finishedAt: number | null
}

export type PeerSession = {
  sessionId: string
  project: string
  goal: string | null
  phase: Phase | 'done' | null
  done: number
  total: number
  startedAt: number | null
  finishedAt: number | null
  updatedAt: number
  isEnded?: boolean
}

export type View = 'plan' | 'all'

/** Work Claude left running in the background: a shell command, an MCP call, a subagent. */
export type BgTask = {
  id: string
  label: string
  kind: string
  status: 'running' | 'completed' | 'failed' | 'killed'
  startedAt: number
  endedAt: number | null
}

declare module 'claude-code' {
  interface PluginState {
    'plan-progress': {
      plan: Shaped<Plan>
      view: View
      peers: Shaped<PeerSession[]>
      now: number
      lastPrompt: string
      isMuted: boolean
      closedFor: number
      bg: Shaped<BgTask[]>
    }
  }
}
