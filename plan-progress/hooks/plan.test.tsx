import { expect, mock, test } from 'claude-code/testing'

const PANE = {
  plugin: 'plan-progress',
  component: 'Pane',
  requestId: 'plan-progress',
  props: {
    title: 'Plan Progress',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

test('the checklist ticks off and the bar counts, on every surface', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  let opened = 0
  on('ui.panes', () => ({ value: [] }))
  on('ui.open', () => ((opened += 1), { value: { isPlaced: true } }))
  on('ui.status', () => ({ value: undefined }))
  let n = 0
  on('tool.call', (_, e) => {
    if (e.tool === 'TaskCreate') {
      n += 1
      return { result: { task: { id: String(n), subject: e.subject } } }
    }
    return { result: { success: true } }
  })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))

  await $.turn.start({ text: 'Build the Plan Progress mod', turnId: 't1' })
  await $.tool.call({ tool: 'TaskCreate', subject: 'Research the API', description: 'x' })
  await $.tool.call({ tool: 'TaskCreate', subject: 'Build the pane', description: 'x' })
  await $.tool.call({ tool: 'TaskCreate', subject: 'Write tests', description: 'x' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: '1', status: 'completed' })
  await $.tool.call({
    tool: 'TaskUpdate',
    taskId: '2',
    status: 'in_progress',
    activeForm: 'Building the pane',
  })
  await clock.advance(65_000)
  // Any change to the plan stamps the time the pane draws from.
  await $.tool.call({ tool: 'TaskUpdate', taskId: '3', subject: 'Write tests' })

  expect(opened).toBeGreaterThan(0)

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: /Build the Plan Progress mod/ }))?.text).toBeDefined()
    expect((await ui.find({ type: 'Text', text: /^Phase/ }))?.text).toBe('Phase Building')
    expect((await ui.find({ type: 'Text', text: /^Elapsed/ }))?.text).toBe('Elapsed 1:05')
    expect((await ui.find({ type: 'Text', text: /Research the API/ }))?.text).toBe('✔ Research the API')
    expect((await ui.find({ type: 'Text', text: /Building the pane/ }))?.text).toBeDefined()
    expect((await ui.find({ type: 'Text', text: /Write tests/ }))?.text).toBeDefined()
    // The kit draws a Progress as Box and Text: its label and figure are text.
    expect((await ui.find({ type: 'Text', text: /1 of 3 steps/ }))?.text).toBeDefined()
    expect((await ui.find({ type: 'Text', text: /33%/ }))?.text).toContain('1/3')
    await ui.unmount()
  }
})

test('the All tasks view opens from its tab', async ($, on) => {
  mock.clock(on, { now: 5_000 })
  on('ui.panes', () => ({ value: [] }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.status', () => ({ value: undefined }))

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'tab-all' })
  expect((await ui.find({ type: 'Text', text: /Other sessions/ }))?.text).toBe('Other sessions')
  await ui.unmount()
})
