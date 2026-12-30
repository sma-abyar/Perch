import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const html = readFileSync(
  new URL('../desktop/ui/index.html', import.meta.url),
  'utf8',
)
const source = readFileSync(
  new URL('../desktop/ui/perch.js', import.meta.url),
  'utf8',
)
class Element {
  get lastChild() { return this.children.at(-1) }
  children = []
  dataset = {}
  style = { setProperty(key, value) { this[key] = value } }
  classList = {
    toggle: (name, on) => {
      this[name] = on
    },
  }
  setAttribute(name, value) {
    this[name] = value
  }
  append(...nodes) {
    this.children.push(...nodes)
  }
  replaceChildren(...nodes) {
    this.children = nodes
  }
  insertBefore(node, before) {
    node.remove()
    this.children.splice(
      before ? this.children.indexOf(before) : this.children.length,
      0,
      node,
    )
    node.parent = this
  }
  remove() {
    if (this.parent)
      this.parent.children = this.parent.children.filter((n) => n !== this)
  }
  matches() { return false }
  getBoundingClientRect() { return { left: 0 } }
  animate() {
    return { finished: Promise.resolve(), cancel() {} }
  }
}
async function boot(rows, reduce = false, edges = [false, true, false, false], go = []) {
  const ids = {}
  for (const [, id, hidden] of html.matchAll(/id="([^"]+)"( hidden)?/g)) {
    ids[id] = new Element()
    ids[id].hidden = !!hidden
  }
  const layouts = []
  const context = {
    clearTimeout,
    setTimeout,
    document: {
      documentElement: new Element(),
      querySelectorAll(selector) {
        assert.equal(selector, '.row time')
        return ids.rows.children.flatMap((row) => row.children.filter((el) => el.tag === 'time'))
      },
      getElementById: (id) => ids[id],
      createElement: (tag) => Object.assign(new Element(), { tag }),
      createElementNS: () => new Element(),
    },
    localStorage: { getItem() {}, setItem() {} },
    matchMedia: () => ({ matches: reduce }),
    getComputedStyle: () => ({ borderRadius: '18px' }),
    setInterval(fn) {
      context.tick = fn
    },
    window: {
      __TAURI__: {
        core: {
          invoke: async (name, size) => {
            if (name === 'snapshot') return context.snapshot ? context.snapshot() : structuredClone({ rows, go })
            if (name === 'reply_choice' || name === 'show_opencode' || name === 'show_codex' || name === 'show_claude') return context.action(name, size)
            layouts.push(size)
            context.innerWidth = size.width
            context.innerHeight = size.height
            return edges
          },
        },
      },
    },
  }
  vm.runInNewContext(source, context)
  await new Promise((resolve) => setImmediate(resolve))
  return { ids, layouts, context }
}
const run = (id, state = 'running') => ({
  id,
  agent: 'Codex Desktop',
  state,
  title: 'Thread ' + id,
  start: Date.now() - 2000,
  activities: [],
})
test('compact shows one row per active chat, including two in the same agent', async () => {
  const rows = [run('a', 'review'), run('b'), run('c'), run('d', 'done')]
  const { ids, layouts, context } = await boot(rows)
  assert.equal(layouts.at(-1).height, 94)
  assert.equal(ids.stack.children.length, 3)
  assert.equal(ids.stack.children[0].children[2].textContent, 'Review')
  assert.equal(ids.stack.children[2].children[1].textContent, 'Thread c')
  const ring = ids.stack.children[2].children[0]
  rows.splice(0, 1)
  await context.tick()
  assert.equal(ids.stack.children[1].children[0], ring)
  await ids.stack.children[0].onclick()
  assert.equal(ids.full.hidden, false)
  assert.equal(ids.panel.hidden, false)
  assert.equal(ids.rows.children.length, 3)
  ids.back.onclick()
  assert.equal(ids.rows.children.length, 2)
})
test('icon mode has a small native footprint and keeps overflow scrollable', async () => {
  for (const reduce of [false, true]) {
    const { ids, layouts } = await boot(
      Array.from({ length: 40 }, (_, i) => run(String(i))),
      reduce,
    )
    await ids.stack.children[0].onclick()
    assert.equal(ids.rows.children.length, 40)
    await ids.mini.onclick()
    assert.equal(ids.stack.icons, true)
    assert.equal(ids.stack.children.length, 40)
    assert.equal(layouts.at(-1).width, 36)
    assert.equal(layouts.at(-1).height, 244)
    await ids.stack.children[0].onclick()
    await ids.collapse.onclick()
    assert.equal(layouts.at(-1).width, 156)
    assert.equal(
      layouts
        .slice(-4)
        .map((l) => l.width)
        .join(','),
      '348,36,348,156',
    )
  }
})

test('steps belong to the selected session and never appear in overview', async () => {
  const planned = {
    ...run('plan'),
    steps: ['completed', 'in_progress', 'pending'],
  }
  const { ids, context } = await boot([planned, run('other')])
  await ids.stack.children[0].onclick()
  assert.equal(ids.track.hidden, true)
  await ids.rows.children[0].onclick()
  assert.equal(ids.track.hidden, false)
  assert.equal(ids.track.children.length, 3)
  assert.equal(ids.track.children[0].className, 'completed')
  assert.equal(ids.track.children[1].className, 'in_progress')
  assert.equal(ids.track.title, '1 of 3 steps completed')
  await context.refresh('')
  assert.equal(ids.track.hidden, true)
  await ids.rows.children[1].onclick()
  assert.equal(ids.track.hidden, true)
  assert.equal(ids.track.children.length, 0)
})

test('pending questions open directly from a compact logo, clear after reply and stay plain text', async () => {
  const q = run('asking', 'review')
  q.questions = [{ text: 'کدام پروژه؟', options: ['<b>A</b>', 'B'] }]
  const { ids, context } = await boot([q])
  assert.match(ids.stack.children[0].className, /asking/)
  assert.equal(ids.stack.children[0].children[1].textContent, q.title)
  assert.ok(ids.stack.children[0].title.includes(q.questions[0].text))
  await ids.stack.children[0].onclick()
  assert.equal(ids.rows.children[0].textContent, 'کدام پروژه؟')
  assert.equal(ids.rows.children[0].dir, 'auto')
  assert.equal(ids.rows.children[1].textContent, '<b>A</b>')
  assert.match(ids.reply.children[0].textContent, /پاسخ در Codex/)
  q.questions = []
  q.state = 'running'
  await context.tick()
  assert.ok(!ids.rows.children.some((el) => el.className === 'prompt'))
})

test('top and bottom dock horizontally, hover peeks then restores icons', async () => {
  for (const top of [true, false]) {
    const { ids, layouts, context } = await boot([run('one'), run('two')], true, [
      top,
      false,
      !top,
      false,
    ])
    await ids.stack.children[0].onclick()
    await ids.mini.onclick()
    assert.equal(layouts.at(-1).width, 66)
    assert.equal(layouts.at(-1).height, 34)
    context.document.documentElement.onpointerenter()
    await new Promise((r) => setTimeout(r, 180))
    assert.equal(layouts.at(-1).width, 312)
    context.document.documentElement.onpointerleave()
    await new Promise((r) => setTimeout(r, 230))
    assert.equal(layouts.at(-1).width, 66)
  }
})
test('only unexpired quota readings are shown', async () => {
  const row = run('one')
  row.quotas = [
    {
      minutes: 300,
      left: 71,
      reset: Date.now() / 1000 + 600,
      observed: Date.now(),
    },
    { minutes: 10080, left: 30, reset: 1, observed: 0 },
  ]
  const { ids } = await boot([row])
  await ids.stack.children[0].onclick()
  assert.equal(ids.usage.children.length, 1)
  assert.match(ids.usage.children[0].title, /5h · 71%/)
  assert.doesNotMatch(ids.usage.children[0].title, /7d/)
})

test('stopping one agent removes only its live icon and freezes its label', async () => {
  const rows = [run('one'), run('two')]
  const { ids, context } = await boot(rows, true)
  rows[0].state = 'stopped'
  rows[0].at = Date.now()
  await context.tick()
  assert.equal(ids.stack.children.length, 1)
  assert.equal(ids.stack.children[0].children[1].textContent, 'Thread two')
  await ids.stack.children[0].onclick()
  await context.tick()
  assert.equal(ids.rows.children[0].children[4].textContent, 'Stopped')
  ids.back.onclick()
  assert.equal(ids.rows.children.length, 1)
})

test('each provider resumes in the same compact slot with one fresh landing', async () => {
  for (const agent of ['Codex Desktop', 'Codex', 'OpenCode', 'Claude Code', 'ChatGPT Desktop', 'ChatGPT Web']) {
    const row = { ...run('same'), agent }
    const { ids, context } = await boot([row])
    await ids.stack.children[0].onclick()
    await ids.mini.onclick()
    const initial = ids.stack.children[0]
    row.state = agent.startsWith('ChatGPT') ? 'ready' : 'stopped'
    await context.tick()
    assert.equal(ids.stack.children[0].dataset.session, 'idle')
    row.state = 'running'
    await context.tick()
    const tile = ids.stack.children[0]
    assert.equal(tile.dataset.session, 'same')
    assert.notEqual(tile, initial)
    const ring = tile.children[0]
    assert.match(ring.className, /arriving/)
    ring.onanimationend({ target: ring })
    row.at = Date.now()
    await context.tick()
    assert.equal(ids.stack.children[0], tile)
    assert.equal(ring.className, 'ring')
    row.start += 1000
    await context.tick()
    assert.notEqual(ids.stack.children[0], tile)
    assert.match(ids.stack.children[0].children[0].className, /arriving/)
  }
})
test('a restart while expanded lands once on collapse and respects reduced motion', async () => {
  for (const reduce of [true, false]) {
    const row = run('a')
    const { ids, context } = await boot([row], reduce)
    await ids.stack.children[0].onclick()
    row.state = 'stopped'
    await context.tick()
    row.state = 'running'
    await context.tick()
    await ids.mini.onclick()
    assert.equal(ids.stack.children[0].children[0].className.includes('arriving'), !reduce)
  }
})
test('one split ring per service, weekly alone gets the whole circle', async () => {
  const quota = (minutes, left) => ({ minutes, left, observed: Date.now(), reset: Date.now()/1000 + 3600 })
  const go = [quota(300, 50), quota(10080, 68)]
  const row = { ...run('codex'), quotas: [quota(10080, 86)] }
  const open = { ...run('open'), agent: 'OpenCode' }
  const { ids, context } = await boot([row, open], true, undefined, go)
  await ids.stack.children[0].onclick()
  assert.equal(ids.usage.children.length, 2)
  const [codex, opencode] = ids.usage.children
  assert.match(codex.title, /Codex.*\n7d · 86%/)
  assert.equal(codex.children[0].children[1].children[1].style.strokeDashoffset, '14')
  const [, top, bottom] = opencode.children[0].children
  assert.equal(top.children[1].style.strokeDashoffset, '50')
  assert.equal(bottom.children[1].style.strokeDashoffset, '32')
  assert.notEqual(top.children[1].d, bottom.children[1].d)
  for (const arc of [top, bottom]) {
    assert.equal(arc.children[1]['stroke-linecap'], 'round')
  }
  await ids.rows.children[1].onclick()
  assert.equal(ids.usage.children.length, 1)
  assert.match(ids.usage.children[0].title, /OpenCode Go/)
  go.shift()
  await context.tick()
  const weekly = ids.usage.children[0].children[0].children[1]
  assert.match(weekly.children[1].d, /Z$/)
  assert.equal(weekly.children[1].style.strokeDashoffset, '32')
})

test('a delayed snapshot cannot bring a stopped session back', async () => {
  const row = run('slow')
  const { ids, context } = await boot([row], true)
  const pending = []
  context.snapshot = () => new Promise(resolve => pending.push(resolve))
  const first = context.tick()
  const second = context.tick()
  pending[1]({ rows: [{...row, state:'stopped'}], go:[] })
  await second
  pending[0]({ rows: [row], go:[] })
  await first
  assert.equal(ids.stack.children[0].dataset.session, 'idle')
})
test('failed activity does not retain the running glyph', async () => {
  const row = {...run('failed', 'failed'), at: Date.now(), activities:[{start: Date.now()-900, end:0, title:'Run command'}]}
  const { ids } = await boot([row], true)
  await ids.stack.children[0].onclick()
  await ids.rows.children[0].onclick()
  assert.equal(ids.rows.children[0].children[0].children[0].d, 'M5 5l10 10M5 15 15 5')
})

test('repeated stops, restarts and mode changes keep the live strip in sync on all edges', async () => {
  for (let edge = 0; edge < 4; edge++) {
    const rows = Array.from({length: 12}, (_, i) => run(String(i)))
    const { ids, context, layouts } = await boot(rows, false, [0,1,2,3].map(i => i === edge))
    for (let i = 0; i < 60; i++) {
      const row = rows.shift()
      row.state = ['review', 'running', 'stopped', 'failed', 'quiet'][(i + edge) % 5]
      rows.push(row)
      await context.tick()
      if (i % 6 === 0) {
        await ids.stack.children[0].onclick()
        await (i % 12 ? ids.collapse : ids.mini).onclick()
      }
      const live = rows.filter(r => ['running','review'].includes(r.state))
      assert.deepEqual(ids.stack.children.map(el => el.dataset.session), live.map(r => r.id))
      const { width, height } = layouts.at(-1)
      assert.ok(width <= 348 && height <= 244)
      if (edge % 2 === 0) assert.equal(height, 34)
    }
  }
})

test('quota refresh without a session change restores the count when the last window expires', async () => {
  const go = []
  const { ids, context } = await boot([run('q')], true, undefined, go)
  await ids.stack.children[0].onclick()
  go.push({minutes:10080, observed:Date.now(), reset:Date.now()/1000+60, left:0})
  await context.tick()
  assert.equal(ids.timer.textContent, '')
  assert.match(ids.usage.children[0].title, /7d · 0%/)
  go[0].reset = 1
  await context.tick()
  assert.equal(ids.usage.children.length, 0)
  assert.equal(ids.timer.textContent, '1 session')
})

test('hover keeps icons pinned through delayed resize and ignores brief exits on all edges', async () => {
  for (let edge = 0; edge < 4; edge++) {
    const { ids, context, layouts } = await boot([run('a'), run('b')], false,
      [0, 1, 2, 3].map(i => i === edge))
    await ids.stack.children[0].onclick()
    await ids.mini.onclick()
    const root = context.document.documentElement
    const ring = ids.stack.children[0].children[0]
    const before = layouts.length
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
    let release
    context.delayResize = new Promise(resolve => { release = resolve })
    vm.runInNewContext('const originalResize = resize; resize = async size => { await delayResize; return originalResize(size) }', context)
    root.onpointerenter()
    await wait(125)
    assert.equal(ids.stack.icons, true)
    assert.equal(ids.island.style.width, edge % 2 ? '36px' : '66px')
    root.onpointerleave()
    release()
    await wait(35)
    root.onpointerenter()
    await wait(185)
    assert.equal(layouts.length, before + 1)
    assert.equal(ids.stack.icons, false)
    assert.equal(ids.stack.children[0].children[0], ring)
    let finish
    ids.island.animate = () => ({
      finished: new Promise(resolve => { finish = resolve }),
      cancel() {},
    })
    root.onpointerleave()
    await wait(195)
    assert.equal(layouts.length, before + 1)
    assert.equal(ids.stack.icons, false)
    finish()
    await wait(10)
    assert.equal(layouts.length, before + 2)
    assert.equal(ids.stack.icons, true)
    assert.equal(ids.island.style.width, '')
  }
})

test('quota updates reuse the arc, empty meters leave no dot and a full meter fills the track', async () => {
  const go = [{minutes:300, observed:Date.now(), reset:Date.now()/1000+3600, left:0}]
  const { ids, context } = await boot([run('one')], false, undefined, go)
  await ids.stack.children[0].onclick()
  const meter = ids.usage.children[0]
  const fill = meter.children[0].children[1].children[1]
  assert.equal(fill.style.opacity, '0')
  go[0].left = 100
  await context.tick()
  assert.equal(ids.usage.children[0], meter)
  assert.equal(fill.style.opacity, '1')
  assert.equal(fill.style.strokeDashoffset, '0')
  assert.equal(meter.children[1].children[0].textContent, '100%')
})

test('OpenCode choices wait for explicit send and stay selected across polls', async () => {
  const row = {...run('ses_1','review'), agent:'OpenCode',
    questions:[{text:'تست', options:['بله','نه'], form:'frm_1',revision:1}]}
  const { ids, context } = await boot([row],true)
  const calls = []
  context.action = (name, body) => calls.push([name,body])
  await ids.stack.children[0].onclick()
  assert.equal(ids.reply.children[1].disabled, true)
  ids.rows.children[2].onclick()
  assert.equal(calls.length,0)
  row.at = Date.now()
  await context.tick()
  assert.equal(ids.rows.children[2]['aria-pressed'],'true')
  const send = ids.reply.children[1]
  await Promise.all([send.onclick(),send.onclick()])
  assert.equal(calls.length,1)
  assert.equal(calls[0][0],'reply_choice')
  assert.deepEqual({...calls[0][1]}, {session:'ses_1', form:'frm_1', index:1, revision:1})
  assert.equal(ids.reply.children[1].disabled,true)
  row.questions[0].form='frm_2'
  await context.tick()
  assert.equal(ids.reply.children[1].disabled,true)
  assert.equal(ids.rows.children[2]['aria-pressed'],'false')
  row.questions=[]
  row.state='running'
  await context.tick()
  assert.equal(ids.reply.hidden,true)
})
test('complex forms and permission requests switch to OpenCode without submitting', async () => {
  for (const questions of [[], [{text:'Type a reason', options:[]}]]) {
    const row = {...run('ses_2','review'), agent:'OpenCode',questions}
    const {ids,context} = await boot([row],true)
    const calls=[]
    context.action = name => calls.push(name)
    await ids.stack.children[0].onclick()
    if (!questions.length) await ids.rows.children[0].onclick()
    assert.equal(ids.reply.children.length,1)
    await ids.reply.children[0].onclick()
    assert.deepEqual(calls,['show_opencode'])
    assert.equal(ids.full.hidden,true)
  }
})

test('Codex questions and approvals open only their own thread without sending answers', async () => {
  for (const questions of [[], [{text:'تست تأیید',options:['Approve once','Deny']}]]) {
    const row = {...run('codex:thread','review'),questions}
    const {ids,context} = await boot([row],true)
    const calls = []
    context.action = (name,body) => calls.push([name,body.session])
    await ids.stack.children[0].onclick()
    if (!questions.length) await ids.rows.children[0].onclick()
    assert.equal(ids.reply.hidden,false)
    assert.equal(ids.reply.children.length,1)
    const button = ids.reply.children[0]
    assert.match(button.textContent,questions.length ? /پاسخ در Codex/ : /Review in Codex/)
    await Promise.all([button.onclick(),button.onclick()])
    assert.deepEqual(calls,[['show_codex',row.id]])
    assert.equal(ids.full.hidden,true)
  }
})
test('missing Codex protocol leaves the question visible for retry', async () => {
  const row = {...run('codex:thread','review'),questions:[{text:'Continue?'}]}
  const {ids,context} = await boot([row],true)
  context.action = async () => { throw Error('unavailable') }
  await ids.stack.children[0].onclick()
  await ids.reply.children[0].onclick()
  assert.equal(ids.full.hidden,false)
  assert.match(ids.reply.children[0].textContent,/Retry/)
  assert.equal(ids.reply.children[0].disabled,false)
})

test('OpenCode displays the permission target and sends only the confirmed single decision', async () => {
  for (const index of [0,1]) {
    const q = {permission:'perm_x',revision:7,text:'Allow external directory?',description:'C:/example',options:['Allow once','Deny']}
    const r = {...run('ses_1','review'),agent:'OpenCode',questions:[q]}
    const {ids,context}=await boot([r],true)
    const calls=[]
    context.action = (cmd,args) => calls.push({cmd,args})
    await ids.stack.children[0].onclick()
    assert.equal(ids.rows.children[1].textContent,q.description)
    assert.equal(ids.reply.children[1].disabled,true)
    ids.rows.children[2+index].onclick()
    assert.equal(calls.length,0)
    await ids.reply.children[1].onclick()
    assert.equal(calls.length,1)
    assert.equal(calls[0].args.permission,true)
    assert.equal(calls[0].args.form,'perm_x')
    assert.equal(calls[0].args.index,index)
    assert.equal(calls[0].args.revision,7)
  }
})
test('multi-field OpenCode replies wait for a complete selection',async()=>{
  const questions=[{form:'a',text:'Go?',options:['Yes','No']},{form:'a',text:'Pick',multiple:[1,2],options:['First','Second']}]
  const {ids,context}=await boot([{...run('s','review'),agent:'OpenCode',questions}],true)
  let result
  context.action=(_,args)=>{result=args}
  await ids.stack.children[0].onclick()
  const choices=ids.rows.children.filter(item=>item.className==='choice')
  choices[1].onclick()
  assert.equal(ids.reply.children[1].disabled,true)
  choices[2].onclick()
  choices[3].onclick()
  await ids.reply.children[1].onclick()
  assert.equal(JSON.stringify(result.picks),'[[1],[0,1]]')
})
test('Claude handoff restores the question if the desktop window is unavailable',async()=>{
  const row={...run('claude:a','review'),agent:'Claude Code',questions:[{text:'Pick?',options:['One']}]}
  const {ids,context}=await boot([row],true)
  let action
  context.action=cmd=>{action=cmd;throw Error('no window')}
  await ids.stack.children[0].onclick()
  await ids.reply.children[0].onclick()
  assert.equal(action,'show_claude')
  assert.equal(ids.full.hidden,false)
  assert.match(ids.reply.children[0].textContent,/Retry/)
})

test('a single floating icon stays square through hover, idle and multiple sessions', async () => {
  for (const reduce of [true, false]) {
    const rows = []
    const { ids, context, layouts } = await boot(rows, reduce, [false,false,false,false])
    const square = () => {
      const { width, height } = layouts.at(-1)
      assert.deepEqual([width, height], [36, 36])
      assert.equal(ids.stack.icons, true)
      assert.equal(ids.stack.children.length, 1)
    }
    await ids.stack.children[0].onclick()
    await ids.mini.onclick()
    square()
    for (const agent of ['Claude Code', 'OpenCode', 'Codex Desktop', 'ChatGPT Web']) {
      rows.push({...run(agent), agent})
      await context.tick()
      square()
      await context.peek(true)
      assert.equal(ids.stack.icons, false)
      await context.peek(false)
      square()
      rows.push(run('extra'))
      await context.tick()
      assert.equal(layouts.at(-1).height, 64)
      rows.splice(0)
      await context.tick()
      square()
    }
  }
})

test('same-title requests keep their identities and distinguish questions from approvals', async () => {
  const rows = ['a1234','b1234'].map(id => ({
    ...run(id, 'review'), title: 'Deploy', project: 'Perch',
    questions: [{text:'Proceed?', ...(id.startsWith('b') ? {review:'Permission'} : {})}],
  }))
  const { ids, context } = await boot(rows, true)
  const [ask, approve] = ids.stack.children
  assert.match(ask.children[1].textContent, /#a1234/)
  assert.match(approve.children[1].textContent, /#b1234/)
  assert.match(approve.className, /approval/)
  assert.equal(approve.children[2].textContent, 'Review')
  await approve.onclick()
  assert.match(ids.caption.textContent, /#b1234/)
  assert.match(ids.meta.children[0].textContent, /Perch/)
  assert.equal(ids.meta.children[1].textContent, 'Permission')
  assert.match(ids.reply.children[0].textContent, /Review in Codex/)
  await context.refresh('')
  assert.equal(ids.rows.children[0].children[2].textContent, ask.children[1].textContent)
  assert.equal(ids.rows.children[1].children[4].textContent, 'Review')
})

test('a click during hover resize opens the intended request and does not change compact mode', async () => {
  const rows = [{...run('a','review'), questions:[{text:'First?'}]}, run('b')]
  const { ids, context } = await boot(rows, true)
  await ids.stack.children[1].onclick()
  await ids.mini.onclick()
  context.action = () => {}
  let release
  context.delay = new Promise(resolve => { release = resolve })
  vm.runInNewContext('const original = resize; resize = async s => { await delay; return original(s) }', context)
  context.document.documentElement.onpointerenter()
  await new Promise(resolve => setTimeout(resolve, 130))
  const click = ids.stack.children[0].onclick()
  release()
  await click
  assert.equal(ids.rows.children[0].textContent, 'First?')
  await ids.reply.children[0].onclick()
  assert.equal(ids.stack.icons, true)
})

test('Claude terminal plan and Codex CLI prompts never launch an unrelated desktop window', async () => {
  for (const agent of ['Claude Code', 'Codex']) {
    const r = {...run('s','review'),agent,terminal:true,questions:[{text:'Review',review:'Plan'}]}
    const { ids } = await boot([r],true)
    await ids.stack.children[0].onclick()
    assert.equal(ids.reply.hidden,true)
    assert.equal(ids.reply.children.length,0)
    assert.match(ids.rows.children[0].textContent,/terminal/)
  }
})

test('an unlinked hook only offers a session check and never guesses a terminal or desktop', async () => {
  for (const agent of ['Claude Code', 'Codex']) {
    const row = {...run('unlinked','review'),agent,unlinked:true,
      questions:[{text:'Check the source app for a pending request',review:'Check'}]}
    const {ids}=await boot([row],true)
    assert.equal(ids.stack.children[0].children[2].textContent,'Check')
    await ids.stack.children[0].onclick()
    assert.equal(ids.reply.hidden,true)
    assert.equal(ids.reply.children.length,0)
    assert.doesNotMatch(ids.rows.children[0].textContent,/terminal/)
    assert.equal(ids.meta.children[1].textContent,'Check')
  }
})

test('pending queue counts each request, opens oldest first, and cycles only on Next', async () => {
  const rows = [
    {...run('a', 'review'), questions: [{call: 'a1', text: 'First?'}, {call: 'a2', text: 'Second?'}]},
    {...run('b', 'review'), questions: [{call: 'b1', text: 'Third?'}]},
    run('c'),
  ]
  const {ids, context} = await boot(rows)
  await ids.stack.children[0].onclick()
  assert.equal(ids.queue.hidden, false)
  assert.equal(ids.qlabel.textContent, '3 pending · 1 of 3')
  await ids.qnext.onclick()
  assert.equal(ids.qlabel.textContent, '3 pending · 2 of 3')
  await ids.qnext.onclick()
  assert.equal(ids.qlabel.textContent, '3 pending · 3 of 3')
  assert.equal(ids.caption.textContent, 'Thread b')
  await ids.qnext.onclick()
  assert.equal(ids.qlabel.textContent, '3 pending · 1 of 3')
  assert.equal(ids.caption.textContent, 'Thread a')
  // Removing one request from the source drops only that queue item and
  // never steals focus from the item that is already open.
  rows.splice(1, 1)
  await context.tick()
  assert.equal(ids.qlabel.textContent, '2 pending · 1 of 2')
  assert.equal(ids.caption.textContent, 'Thread a')
})

test('waiting time uses the request time separately from session runtime', async () => {
  const row = {...run('wait', 'review'), start: Date.now() - 3600000,
    questions: [{call: 'w1', text: 'Pick?', since: Date.now() - 120000}]}
  const {ids} = await boot([row])
  await ids.stack.children[0].onclick()
  assert.equal(ids.timer.textContent, '2m')
})

test('waiting time without a source time is shown as an observed minimum', async () => {
  const row = {...run('wait', 'review'), questions: [{call: 'w1', text: 'Pick?'}]}
  const {ids} = await boot([row])
  await ids.stack.children[0].onclick()
  assert.equal(ids.timer.textContent, '≥<1m')
})

test('global shortcut opens the oldest request from collapsed, or the overview when empty', async () => {
  const rows = [
    {...run('a', 'review'), questions: [{call: 'a1', text: 'First?'}]},
    {...run('b', 'review'), questions: [{call: 'b1', text: 'Second?'}]},
  ]
  const {ids, context} = await boot(rows)
  await context.window.__perchHotkey()
  assert.equal(ids.full.hidden, false)
  assert.equal(ids.caption.textContent, 'Thread a')
  assert.equal(ids.qlabel.textContent, '2 pending · 1 of 2')
  await context.window.__perchHotkey()
  assert.equal(ids.full.hidden, true)

  const empty = await boot([run('c')])
  await empty.context.window.__perchHotkey()
  assert.equal(empty.ids.full.hidden, false)
  assert.equal(empty.ids.queue.hidden, true)
})

test('project colors differ by full path, cycle on dot click, and hide globally', async () => {
  const rows = [
    {...run('a'), project: 'Perch', dir: 'C:\\work\\Perch'},
    {...run('b'), project: 'Perch', dir: 'D:\\archive\\Perch'},
    {...run('c'), project: 'Perch', dir: 'C:\\work\\Perch'},
  ]
  const {ids, context} = await boot(rows)
  await ids.stack.children[0].onclick()
  const dots = ids.rows.children.map(r => r.children[1])
  assert.notEqual(dots[0].style.background, dots[1].style.background)
  assert.equal(dots[0].style.background, dots[2].style.background)
  assert.equal(dots[0].title, 'C:\\work\\Perch')
  const before = dots[0].style.background
  await dots[0].onclick({stopPropagation() {}})
  assert.notEqual(ids.rows.children[0].children[1].style.background, before)
  await context.window.__perchToggleProjColors()
  assert.equal(ids.rows.children[0].children[1].style.display, 'none')
})

test('recently finished sessions keep a green tick in the strip for a few minutes', async () => {
  const done = {...run('done1', 'done'), dir: 'C:\\work\\Perch', start: Date.now() - 120000, at: Date.now() - 60000}
  const old = {...run('old1', 'done'), start: Date.now() - 300000, at: Date.now() - 200000}
  const rows = [run('live'), done, old]
  const {ids, context} = await boot(rows)
  assert.equal(ids.stack.children.length, 2)
  const ring = ids.stack.children[1].children[0]
  assert.equal(ring.children.length, 2)
  assert.equal(ring.children[1].textContent, '✓')
  assert.equal(ring.children[1].className, 'done-tick')
  assert.ok(ring.children[1].style.color.length > 0)
  assert.notEqual(ring.children[1].style.color, '#4ade80')
  // Once the finish is older than the TTL the tile leaves the strip on its own.
  done.at -= 200000
  await context.tick()
  assert.equal(ids.stack.children.length, 1)
  // A new run of the same session has no tick.
  done.state = 'running'
  done.start = Date.now()
  done.at = Date.now()
  await context.tick()
  assert.equal(ids.stack.children.length, 2)
  assert.equal(ids.stack.children[1].children[0].children.length, 1)
})

test('changing one OpenCode form invalidates only that selection and its stale send button', async () => {
  const questions = ['a','b'].map(form => ({form, revision:1, text:'Pick', options:['Yes','No']}))
  const row = {...run('s','review'),agent:'OpenCode',questions}
  const { ids, context } = await boot([row],true)
  const sends = () => ids.rows.children.filter(el => el.className === 'send')
  const calls = []
  context.action = (_,args) => calls.push(args.form)
  await ids.stack.children[0].onclick()
  for (const el of ids.rows.children.filter(el => el.textContent === 'Yes')) el.onclick()
  const stale = sends()[0]
  questions[0].revision++
  await context.tick()
  await stale.onclick()
  assert.equal(sends()[0].disabled,true)
  assert.equal(sends()[1].disabled,false)
  await sends()[1].onclick()
  assert.deepEqual(calls,['b'])
})
