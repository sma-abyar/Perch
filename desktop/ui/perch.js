'use strict'
const $ = (id) => document.getElementById(id)
const invoke = window.__TAURI__.core.invoke
const card = $('island'),
  reduce = matchMedia('(prefers-reduced-motion:reduce)')
const paths = {
  down: 'M5 8l5 5 5-5',
  back: 'M10 4l-6 6 6 6M4 10h12',
  up: 'M5 12l5-5 5 5',
  list: 'M7 5h10M7 10h10M7 15h10M3 5h.3M3 10h.3M3 15h.3',
  running: 'M4 10h3l2-6 3 12 2-6h3',
  done: 'M3 10l5 5 9-10',
  limited: 'M10 3v9M10 16v.1',
  failed: 'M5 5l10 10M5 15 15 5',
  review: 'M10 4v7M10 15v.4',
  quiet: 'M4 10h12',
  stopped: 'M5 5h10v10H5z',
  clock: 'M10 2a8 8 0 1 0 .01 0M10 6v5l3 1',
  close: 'M5 5l10 10M5 15 15 5',
  hide: 'M3 3l14 14M6 6q-3 1-5 4 7 9 13 4M9 5q6-1 10 5l-2 2',
}
function icon(kind, color = 'currentColor', size = 15) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  for (const [k, v] of Object.entries({
    viewBox: '0 0 20 20',
    width: size,
    height: size,
    stroke: color,
    fill: 'none',
    'stroke-width': 1.55,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': true,
  }))
    svg.setAttribute(k, v)
  const path = document.createElementNS(svg.namespaceURI, 'path')
  path.setAttribute('d', paths[kind] || paths.clock)
  svg.append(path)
  return svg
}
function logo(agent = '') {
  const img = document.createElement('img')
  const name = !agent
    ? 'perch'
    : agent.startsWith('Claude')
      ? 'claudecode-color'
      : agent.startsWith('ChatGPT')
        ? 'openai'
        : agent === 'OpenCode'
          ? 'opencode'
          : 'codex-color'
  img.src = 'brands/' + name + '.svg'
  img.alt = ''
  img.className = 'brand ' + name
  img.draggable = false
  return img
}
const labels = {
  running: 'Running',
  review: 'Needs review',
  done: 'Completed',
  stopped: 'Stopped',
  failed: 'Failed',
  limited: 'Limit reached',
  quiet: 'Idle',
  stale: 'No signal',
  ready: 'Ready',
  open: 'Open',
  recent: 'Recent',
}
let rows = [],
  go = [],
  expanded = false,
  selected = '',
  busy = false,
  activeOnly = false,
  hovering = false,
  peeking,
  hoverTimer,
  mini = localStorage.getItem('compact') === 'icons',
  width = 156,
  height = 34,
  edges = [true, false, false, false]
const current = () => rows.find((r) => r.id === selected)
const visible = () =>
  rows.filter((r) => !activeOnly || ['running', 'review'].includes(r.state))
function anchor(e) {
  edges = e
  const [t, r, b, l] = e
  ;['top', 'right', 'bottom', 'left'].forEach((x, i) =>
    card.classList.toggle(x, e[i]),
  )
  card.style.setProperty('--ox', l ? '0%' : r ? '100%' : '50%')
  card.style.setProperty('--oy', t ? '0%' : b ? '100%' : '50%')
  card.style.setProperty(
    '--angle',
    (t ? 0 : b ? 180 : l ? -90 : r ? 90 : 0) + 'deg',
  )
}
function node(tag, text, cls = '') {
  const el = document.createElement(tag)
  el.textContent = text
  el.className = cls
  return el
}
function clock(r) {
  if (!r?.start || !['running', 'done', 'failed', 'stopped'].includes(r.state))
    return ''
  const s = Math.max(
    0,
    Math.floor(((r.state === 'running' ? Date.now() : r.at) - r.start) / 1000),
  )
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0')
}
const question = (r) => r?.questions?.[0]?.text
const reviewKind = (r) => r?.questions?.[0]?.review ||
  (r?.questions?.[0]?.permission ? 'Permission' : '')
function rowLabel(r) {
  if (reviewKind(r) === 'Check') return 'Check'
  if (reviewKind(r)) return 'Review'
  if (question(r)) return 'Ask'
  if (r.state === 'review') return 'Review'
  if (r.state === 'limited') return 'Limited'
  if (r.state === 'stopped') return labels.stopped
  return clock(r) || statusText(r)
}
const statusText = (r) => reviewKind(r) || (question(r) ? 'Question' : labels[r.state])
const isLive = (r) => r.state === 'running' || r.state === 'review'
// A finished session stays in the strip briefly with a green tick so its
// completion is visible even when Perch notifications are muted.
const DONE_TTL = 180000
const recentlyDone = (r) =>
  r.state === 'done' && r.at > 0 && Date.now() - r.at < DONE_TTL
const title = (r) => r.title || r.project || r.agent
// Per-project color mark: derived from the full project path so similar
// names in different folders differ. Clicking the dot cycles the color
// (auto -> palette -> off); the tray menu toggles colors globally.
const PALETTE = ['#7dd3fc', '#f9a8d4', '#86efac', '#fde68a', '#c4b5fd', '#fdba74', '#5eead4', '#fca5a5']
let projOff = localStorage.getItem('projColorsOff') === '1'
let projOverrides = {}
try { projOverrides = JSON.parse(localStorage.getItem('projColors') || '{}') } catch { projOverrides = {} }
function projIndex(key) {
  let h = 0
  for (const ch of key) h = (h * 31 + ch.codePointAt(0)) >>> 0
  return h % PALETTE.length
}
function projColor(r) {
  const key = r.dir || r.project || ''
  if (!key || projOff) return ''
  const stored = projOverrides[key]
  if (stored === -1) return ''
  return PALETTE[stored ?? projIndex(key)]
}
function cycleProjColor(key) {
  const order = [undefined, ...PALETTE.keys(), -1]
  const next = order[(order.indexOf(projOverrides[key]) + 1) % order.length]
  if (next === undefined) delete projOverrides[key]
  else projOverrides[key] = next
  localStorage.setItem('projColors', JSON.stringify(projOverrides))
  return refresh()
}
window.__perchToggleProjColors = () => {
  projOff = !projOff
  localStorage.setItem('projColorsOff', projOff ? '1' : '0')
  return refresh()
}
// Keep the same short identifier across views when names alone are ambiguous.
function sessionName(r) {
  const name = title(r)
  if (r.state !== 'review') return name
  const others = rows.filter(other => other.id !== r.id && isLive(other) &&
    other.agent === r.agent && title(other) === name)
  if (!others.length) return name
  let length = 4
  while (length < r.id.length && others.some(other => other.id.slice(-length) === r.id.slice(-length)))
    length++
  return '#' + r.id.slice(-length) + ' · ' + name
}
const description = (r) =>
  [r.agent, sessionName(r), r.project, statusText(r), question(r)]
    .filter(Boolean)
    .filter((part, i, all) => all.indexOf(part) === i)
    .join(' · ')
const stack = $('stack'),
  full = $('full')
const horizontal = () => edges[0] || edges[2]
const iconsOnly = () => mini && !hovering
function compactSize(icons = iconsOnly()) {
  const active = rows.filter(r => isLive(r) || recentlyDone(r)).length
  const n = Math.max(1, active)
  const unit = icons ? 30 : active ? 156 : 86
  if (horizontal())
    return {
      width: icons ? Math.min(10, n) * 30 + 6 : Math.min(n, 2) * unit,
      height: 34,
    }
  const solo = n === 1 && !edges.some(Boolean)
  return { width: icons ? 36 : unit, height: solo ? 36 : 4 + 30 * Math.min(n, 8) }
}
function quotaArc(split, lower) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 28 28')
  svg.setAttribute('class', 'arc')
  svg.setAttribute('aria-hidden', 'true')
  const d = split
    ? lower ? 'M2.25 16.5 A12 12 0 0 0 25.75 16.5' : 'M2.25 11.5 A12 12 0 0 1 25.75 11.5'
    : 'M14 2 A12 12 0 1 1 14 26 A12 12 0 1 1 14 2 Z'
  for (const part of ['track', 'fill']) {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
    path.setAttribute('d', d)
    path.setAttribute('class', part)
    path.setAttribute('pathLength', 100)
    path.setAttribute('stroke-linecap', 'round')
    svg.append(path)
  }
  return svg
}
function drawUsage(sel) {
  const usage = $('usage')
  const codex = rows.flatMap((r) => r.quotas || [])
  const meters = []
  for (const [name, source] of [['Codex', codex], ['OpenCode Go', go]]) {
    if (sel && !sel.agent.startsWith(name.split(' ')[0])) continue
    const windows = [300, 10080].map((minutes) =>
      source.filter((q) => q.minutes === minutes)
        .sort((a, b) => b.observed - a.observed)[0],
    ).filter((q) => q && q.reset * 1000 > Date.now())
    if (windows.length) meters.push({ name, windows })
  }
  const key = JSON.stringify(meters)
  if (usage.dataset.key === key) return
  usage.dataset.key = key
  const layout = JSON.stringify(meters.map(m => [m.name, m.windows.map(q => q.minutes)]))
  if (usage.dataset.layout !== layout) {
    usage.dataset.layout = layout
    usage.replaceChildren()
  }
  for (const [i, { name, windows }] of meters.entries()) {
    let meter = usage.children[i]
    if (!meter) {
      meter = node('span', '', 'meter')
      const gauge = node('span', '', 'gauge')
      const values = node('span', '', 'amounts')
      gauge.append(logo(name === 'Codex' ? name : 'OpenCode'))
      windows.forEach((_, index) => {
        gauge.append(quotaArc(windows.length === 2, index === 1))
        values.append(node('span', ''))
      })
      meter.append(gauge, values)
      usage.append(meter)
    }
    const [gauge, values] = meter.children
    const details = [name]
    for (const [index, q] of windows.entries()) {
      const period = q.minutes === 300 ? '5h' : '7d'
      const ink = q.left <= 10 ? '#f7ae70' : q.minutes === 300 ? '#9dbbff' : '#83d6bc'
      const amount = Math.round(q.left) + '%'
      const label = values.children[index]
      label.textContent = amount
      label.style.color = ink
      const fill = gauge.children[index + 1].children[1]
      fill.style.stroke = ink
      fill.style.strokeDashoffset = String(100 - q.left)
      fill.style.opacity = q.left > 0 ? '1' : '0'
      details.push(period + ' · ' + amount + ' left · resets ' +
        new Date(q.reset * 1000).toLocaleString() + ' · checked ' +
        new Date(q.observed).toLocaleTimeString())
    }
    meter.title = details.join('\n')
    meter.setAttribute('aria-label', meter.title)
  }
}
// Keep arrivals through expanded mode, where the compact DOM is hidden.
const arrivals = new Set()
function trackArrivals(next) {
  const live = new Map(rows.filter(isLive).map((r) => [r.id, r]))
  const pending = new Set()
  for (const r of next.filter(isLive)) {
    const prev = live.get(r.id)
    if (!prev || (r.start && prev.start && r.start !== prev.start) || arrivals.has(r.id))
      pending.add(r.id)
  }
  arrivals.clear()
  pending.forEach((id) => arrivals.add(id))
}
// Pending-request queue: one item per request (a multi-field form is one
// request; two requests in one session are two items), oldest first. The
// first-seen time is only an observing clock until a source time exists.
const pendingSince = new Map()
const groupEls = new Map()
let openItem = ''
const itemKey = (r, fields) =>
  [r.agent, r.id, fields[0].call || fields[0].form || fields[0].text || ''].join('\0')
function pendingItems() {
  const now = Date.now(), seen = new Set(), items = []
  for (const r of rows.filter(x => x.state === 'review'))
    for (const fields of groups(r)) {
      const key = itemKey(r, fields)
      if (!pendingSince.has(key)) pendingSince.set(key, now)
      seen.add(key)
      items.push({ row: r, key, fields, at: fields[0].since || pendingSince.get(key) })
    }
  for (const key of pendingSince.keys())
    if (!seen.has(key)) pendingSince.delete(key)
  return items.sort((a, b) => a.at - b.at || a.key.localeCompare(b.key))
}
function drawQueue() {
  const list = pendingItems()
  $('queue').hidden = !list.length
  if (!list.length) return
  const i = list.findIndex(it => it.key === openItem)
  $('qlabel').textContent =
    list.length + ' pending' + (i >= 0 ? ' · ' + (i + 1) + ' of ' + list.length : '')
}
async function stepQueue() {
  const list = pendingItems()
  if (!list.length || busy) return
  const i = list.findIndex(it => it.key === openItem)
  const item = list[(i + 1) % list.length]
  openItem = item.key
  await refresh(item.row.id)
  const el = groupEls.get(item.key)
  if (el?.offsetTop) $('rows').scrollTop = Math.max(0, el.offsetTop - 8)
}
window.__perchOpenItem = async (key) => {
  const items = pendingItems()
  const item = items.find(it => it.key === key) ||
    items.find(it => it.row.id === key.split('\0')[1])
  openItem = item?.key || ''
  if (!expanded) {
    selected = item?.row.id || ''
    await toggle()
  } else await refresh(item?.row.id || '')
}
window.__perchHotkey = async () => {
  const items = pendingItems()
  if (!expanded) {
    openItem = items[0]?.key || ''
    selected = items[0]?.row.id || ''
    await toggle()
  } else if (!items.length) await refresh('')
  else if (openItem === items[0].key && selected === items[0].row.id) await toggle()
  else {
    openItem = items[0].key
    await refresh(items[0].row.id)
  }
}
function waitLabel(item) {
  const since = item.fields[0].since || pendingSince.get(item.key)
  if (!since) return ''
  const mins = Math.floor(Math.max(0, Date.now() - since) / 60000)
  const text = mins < 1 ? '<1m' : mins < 60 ? mins + 'm' : Math.floor(mins / 60) + 'h ' + (mins % 60) + 'm'
  return (item.fields[0].since ? '' : '≥') + text
}
function setTimer(r) {
  if (!r) return
  const t = $('timer'), v = timerText(r)
  t.textContent = v
  t.setAttribute('aria-label', r.state === 'review' ? 'Waiting ' + v : v)
}
function timerText(r) {
  if (r?.state === 'review') {
    const items = pendingItems().filter(it => it.row.id === r.id)
    const item = items.find(it => it.key === openItem) || items[0]
    if (item) return waitLabel(item)
  }
  return clock(r)
}
function drawStack() {
  const active = rows.filter(r => isLive(r) || recentlyDone(r))
  const items = active.length
    ? active
    : [{ agent: '', id: 'idle', state: 'quiet', title: 'Perch' }]
  stack.classList.toggle('icons', iconsOnly())
  stack.classList.toggle('horizontal', horizontal())
  const old = new Map(Array.from(stack.children, (b) => [b.dataset.session, b]))
  for (const [index, r] of items.entries()) {
    let btn = old.get(r.id)
    old.delete(r.id)
    const arriving = arrivals.delete(r.id)
    if (btn && arriving && !reduce.matches) {
      btn.remove()
      btn = null
    }
    if (!btn) {
      btn = node('button', '', 'tile')
      btn.dataset.session = r.id
      const ring = node('span', '', 'ring')
      if (r.id !== 'idle' && !reduce.matches && (arriving || !expanded)) {
        ring.className += ' arriving'
        ring.onanimationend = (event) => {
          if (event.target === ring) ring.className = 'ring'
        }
      }
      ring.append(logo(r.agent))
      const text = node('span', '', 'summary')
      text.dir = 'auto'
      btn.append(ring, text, node('time', ''))
      btn.onclick = async () => {
        if (peeking) await peeking
        if (busy || expanded) return
        const target = rows.find(item => item.id === btn.dataset.session)
        selected = question(target) ? target.id : ''
        openItem = pendingItems().find(it => it.row.id === target?.id)?.key || ''
        return toggle()
      }
    }
    if (stack.children[index] !== btn)
      stack.insertBefore(btn, stack.children[index] || null)
    const label = description(r)
    btn.title = label
    btn.setAttribute('aria-label', label)
    btn.className = 'tile ' + r.state + (reviewKind(r) ? ' approval' : question(r) ? ' asking' : '')
    const ringEl = btn.children[0]
    if (r.state === 'done' && !ringEl.dataset.tick) {
      ringEl.dataset.tick = '1'
      const tick = node('span', '✓', 'done-tick')
      tick.style.color = projColor(r) || '#4ade80'
      ringEl.append(tick)
    } else if (r.state !== 'done' && ringEl.dataset.tick) {
      delete ringEl.dataset.tick
      ringEl.lastChild?.remove()
    }
    btn.style.setProperty('--proj', projColor(r) || 'transparent')
    btn.children[1].textContent = sessionName(r)
    btn.children[2].textContent = r.state === 'review' ? rowLabel(r) : clock(r)
  }
  old.forEach((el) => el.remove())
  return compactSize()
}
const replies = new Map()
function drawField(q, box) {
  const prompt = node('div', q.text, 'prompt')
  prompt.dir = 'auto'
  box.append(prompt)
  if (q.description && q.description !== q.text) {
    const detail = node('div', q.description, q.permission ? 'hint resource' : 'hint')
    detail.dir = q.permission ? 'ltr' : 'auto'
    box.append(detail)
  }
  if (q.multiple) box.append(node('div', 'Select multiple · min ' + q.multiple[0] + ' · max ' + Math.min(q.multiple[1], q.options.length), 'hint'))
}
function groups(row) {
  const result = []
  for (const q of row.questions || []) {
    const last = result.at(-1)
    if (q.form && last?.[0].form === q.form) last.push(q)
    else result.push([q])
  }
  return result
}
function drawQuestion(sel, fields, box, controls, openCode) {
  const q = fields[0]
  const request = openCode && (q.permission || q.form)
  const rtl = /^[^\p{L}]*[\u0600-\u06ff]/u.test(q.text)
  const key = JSON.stringify([sel.id, fields])
  const state = replies.get(key) || { picks: fields.map(() => []), status: '' }
  const lock = () => state.status === 'sending' || state.status === 'sent'
  const choices = []
  const send = node('button', '', 'send')
  send.dir = rtl ? 'rtl' : 'ltr'
  const sync = () => {
    choices.forEach(({item, field, index}) => {
      item.setAttribute('aria-pressed', String(state.picks[field].includes(index)))
      item.disabled = lock()
    })
    const incomplete = fields.some((f,i) => state.picks[i].length < (f.multiple?.[0] ?? 1))
    send.disabled = lock() || incomplete || state.status === 'error'
    const action = q.permission
      ? ['Confirm allow once', 'Confirm denial'][state.picks[0][0]] || 'Choose decision'
      : 'Send answer'
    send.textContent = rtl
      ? ({sending: 'در حال ارسال…', sent: 'ارسال شد ✓', error: 'در OpenCode بررسی کن'}[state.status] || 'ارسال پاسخ')
      : ({sending: 'Sending…', sent: 'Sent ✓', error: 'Check OpenCode'}[state.status] || action)
  }
  fields.forEach((field, i) => {
    drawField(field, box)
    for (const [index, option] of (field.options || []).entries()) {
      const item = node(request ? 'button' : 'div', option, 'choice')
      item.dir = 'auto'
      if (field.hints?.[index]) item.title = field.hints[index]
      if (request) {
        choices.push({item, field: i, index})
        if (field.multiple) item.classList.toggle('multiple', true)
        item.onclick = () => {
          if (lock()) return
          const picked = state.picks[i]
          if (!field.multiple) state.picks[i] = [index]
          else if (picked.includes(index)) state.picks[i] = picked.filter(n => n !== index)
          else if (picked.length < field.multiple[1]) picked.push(index)
          state.status = ''
          replies.set(key, state)
          sync()
        }
      }
      box.append(item)
    }
  })
  if (!request) return
  sync()
  send.onclick = async () => {
    if (send.disabled || lock() || !expanded || current()?.id !== sel.id ||
        !groups(current()).some(group => JSON.stringify([sel.id, group]) === key)) return
    replies.set(key, state)
    state.status = 'sending'
    sync()
    try {
      const args = { session: sel.id, form: request, revision: q.revision, index: state.picks[0][0] ?? 0 }
      if (fields.length > 1 || q.multiple) args.picks = state.picks
      if (q.permission) args.permission = true
      await invoke('reply_choice', args)
      state.status = 'sent'
    } catch {
      state.status = 'error'
    }
    sync()
    if (expanded && current()?.id === sel.id && !busy) await refresh()
  }
  controls.append(send)
}
function drawReply(sel, box) {
  const bar = $('reply')
  const review = sel?.state === 'review'
  const openCode = review && sel.agent === 'OpenCode'
  const codex = review && sel.agent === 'Codex Desktop'
  const claude = review && sel.agent === 'Claude Code' && !sel.terminal && !sel.unlinked
  bar.hidden = !openCode && !codex && !claude
  bar.classList.toggle('handoff', codex || claude)
  bar.replaceChildren()
  groupEls.clear()
  const rtl = /^[^\p{L}]*[\u0600-\u06ff]/u.test(question(sel) || '')
  if (openCode || claude) {
    const app = claude ? 'Claude' : 'OpenCode'
    const launch = node('button', (rtl ? 'رفتن به ' : '') + app + ' ↗', 'launch')
    launch.dir = rtl ? 'rtl' : 'ltr'
    launch.title = 'Bring the ' + app + ' window to the front'
    launch.onclick = async () => {
      if (launch.disabled || busy || current()?.id !== sel.id) return
      launch.disabled = true
      try {
        // Finish the topmost widget resize before transferring foreground focus.
        await toggle()
        await invoke(claude ? 'show_claude' : 'show_opencode')
      } catch {
        if (!expanded && !busy) {
          selected = sel.id
          await toggle()
        }
        if (current()?.id === sel.id && bar.children[0])
          bar.children[0].textContent = 'Retry ' + app + ' ↗'
      }
    }
    bar.append(launch)
  }
  if (question(sel)) {
    if (bar.hidden) box.append(node('div',
      (reviewKind(sel) ? 'Review in ' : 'Answer in ') + sel.agent + (sel.unlinked ? '' : ' terminal'), 'reply-note'))
    const forms = groups(sel)
    for (const fields of forms) {
      const at = box.children.length
      drawQuestion(sel, fields, box, forms.length > 1 ? box : bar, openCode)
      if (box.children[at]) groupEls.set(itemKey(sel, fields), box.children[at])
    }
  }
  if (codex) {
    const label = question(sel) && !reviewKind(sel)
      ? rtl ? 'پاسخ در Codex' : 'Answer in Codex'
      : 'Review in Codex'
    const jump = node('button', label + ' ↗', 'launch')
    jump.dir = rtl ? 'rtl' : 'ltr'
    jump.title = 'Open this thread in Codex Desktop'
    jump.onclick = async () => {
      if (jump.disabled || current()?.id !== sel.id) return
      jump.disabled = true
      try {
        await invoke('show_codex', { session: sel.id })
        if (expanded && current()?.id === sel.id) await toggle()
      } catch {
        jump.disabled = false
        jump.textContent = rtl ? 'باز نشد، تلاش دوباره ↗' : 'Could not open · Retry ↗'
      }
    }
    bar.append(jump)
    return
  }
}
function draw() {
  if (!expanded) return drawStack()
  const list = visible(),
    sel = current(),
    first = sel || list[0]
  const running = rows.filter((r) => r.state === 'running').length
  const review = rows.filter((r) => r.state === 'review').length
  $('grip').className = first?.state || ''
  $('grip').replaceChildren(logo(first?.agent))
  $('caption').textContent = sel
    ? sessionName(sel)
    : running + ' running' + (review ? ' · ' + review + ' to review' : '')
  $('caption').dir = 'auto'
  $('caption').title = sel ? description(sel) : $('caption').textContent
  drawUsage(sel)
  if (sel) setTimer(sel)
  else
    $('timer').textContent = $('usage').children.length
      ? ''
      : list.length + (list.length === 1 ? ' session' : ' sessions')
  $('arrow').replaceChildren(icon('down', '#aaa', 13))
  $('toggle').setAttribute('aria-label', 'Collapse Perch')
  $('toggle').setAttribute('aria-expanded', 'true')
  $('meta').replaceChildren(
    node(
      'span',
      sel
        ? [sel.agent, sel.project !== title(sel) && sel.project, sel.model].filter(Boolean).join(' · ')
        : 'Agent sessions',
    ),
    node('span', sel ? statusText(sel) : 'Last two hours'),
  )
  if (sel?.state === 'review') {
    const mine = pendingItems().filter(it => it.row.id === sel.id)
    if (mine.length && !mine.some(it => it.key === openItem)) openItem = mine[0].key
  }
  drawQueue()
  const plan = sel?.steps || []
  const track = $('track')
  track.hidden = plan.length === 0
  track.replaceChildren()
  if (plan.length) {
    const completed = plan.filter((status) => status === 'completed').length
    const summary = completed + ' of ' + plan.length + ' steps completed'
    track.title = summary
    track.setAttribute('aria-label', summary)
    plan.forEach((status, i) => {
      const segment = node('span', '', status)
      segment.title = 'Step ' + (i + 1) + ' · ' + status.replace('_', ' ')
      track.append(segment)
    })
  }
  const box = $('rows'),
    scroll = box.dataset.view === selected ? box.scrollTop : 0
  box.dataset.view = selected
  const focus = document.activeElement?.dataset.session
  box.replaceChildren()
  drawReply(sel, box)
  if (sel && !question(sel)) {
    const blocked = (sel.limited || []).filter(
      (at) => at > Date.now() - 86400000,
    )
    if (blocked.length) {
      const notice = node(
        'div',
        blocked.length +
          ' × Limit reached · ' +
          new Date(blocked.at(-1)).toLocaleTimeString(),
        'reply-note',
      )
      notice.title = blocked
        .map((t) => new Date(t).toLocaleString())
        .join(' · ')
      box.append(notice)
    }
    for (const a of sel.activities) {
      const line = node('div', '', 'row')
      const t = a.end || (sel.state === 'running' ? Date.now() : sel.at)
      line.append(
        icon(a.end ? 'done' : sel.state === 'done' ? 'quiet' : sel.state),
        node('span', a.title),
        node('time', (Math.max(t - a.start, 0) / 1000).toFixed(1) + 's'),
      )
      box.append(line)
    }
    if (!sel.activities.length) {
      const info = [
        ['clock', sel.start ? 'Started' : 'Last activity', sel.start || sel.at],
        [sel.state, labels[sel.state], sel.at],
      ]
      for (const [kind, label, at] of info) {
        const line = node('div', '', 'row ' + kind)
        line.append(
          icon(kind),
          node('span', label),
          node('time', new Date(at).toLocaleTimeString()),
        )
        box.append(line)
      }
    }
  } else if (!sel)
    for (const r of list) {
      const btn = node('button', '', 'row ' + r.state)
      btn.dataset.session = r.id
      btn.title = description(r)
      const dot = node('span', '', 'proj-dot')
      const pkey = r.dir || r.project || ''
      dot.style.background = projColor(r) || '#555'
      dot.style.display = pkey && !projOff ? '' : 'none'
      dot.title = pkey
      dot.onclick = (e) => {
        e.stopPropagation()
        if (pkey) return cycleProjColor(pkey)
      }
      btn.append(
        logo(r.agent),
        dot,
        node('bdi', sessionName(r), 'name'),
        node(
          'bdi',
          r.title && r.project
            ? r.project
            : r.project || r.title
              ? r.agent
              : '',
          'action',
        ),
        node('time', rowLabel(r)),
        icon(r.state, r.state === 'review' ? '#ffbf70' : '#aaa', 13),
      )
      btn.onclick = () => {
        openItem = pendingItems().find(it => it.row.id === r.id)?.key || ''
        return refresh(r.id)
      }
      box.append(btn)
    }
  if (!box.children.length)
    box.append(
      node('p', activeOnly ? 'No active runs' : 'Waiting for local sessions…'),
    )
  if (focus)
    Array.from(box.children)
      .find((btn) => btn.dataset.session === focus)
      ?.focus({ preventScroll: true })
  box.scrollTop = scroll
  $('back').replaceChildren(
    icon(sel ? 'back' : 'list'),
    sel ? 'All sessions' : activeOnly ? 'Show all' : 'Active only',
  )
  $('quiet').replaceChildren(icon('hide'), 'Hide')
  let content = 34 * Math.min(box.children.length, 5)
  if (question(sel)) {
    // During opening the panel is still hidden. Measure at its final width
    // in this frame, before the native window starts expanding.
    const hidden = full.hidden
    full.hidden = false
    content = Math.min(155, Math.ceil(box.getBoundingClientRect().height || 155))
    full.hidden = hidden
  }
  return {
    width: 348,
    height: (plan.length ? 129 : 117) + content + ($('reply').hidden ? 0 : 36) +
      ($('queue').hidden ? 0 : 30),
  }
}
// The text stays at its final size while the shell unfolds from the pinned edge.
function clip(fromWidth, fromHeight, toWidth, toHeight) {
  const [, r, b, l] = edges,
    dx = Math.max(0, toWidth - fromWidth),
    dy = Math.max(0, toHeight - fromHeight)
  return (
    'inset(' +
    (b ? dy : 0) +
    'px ' +
    (l ? dx : r ? 0 : dx / 2) +
    'px ' +
    (b ? 0 : dy) +
    'px ' +
    (r ? dx : l ? 0 : dx / 2) +
    'px round ' +
    getComputedStyle(card).borderRadius +
    ')'
  )
}
// Wait for WebView2's actual viewport, which can trail SetWindowPos by a frame.
function viewport(size) {
  return new Promise((resolve) => {
    const ready = () =>
      Math.abs(innerWidth - size.width) < 2 &&
      Math.abs(innerHeight - size.height) < 2
    if (ready()) return resolve()
    const done = () => {
      clearTimeout(timer)
      window.removeEventListener('resize', check)
      resolve()
    }
    const check = () => {
      if (ready()) done()
    }
    const timer = setTimeout(done, 140)
    window.addEventListener('resize', check)
  })
}
async function resize(size, mode = 'resize') {
  const e = await invoke('layout', { ...size, mode })
  width = size.width
  height = size.height
  anchor(e)
  await viewport(size)
}
async function refresh(id = selected) {
  if (busy) return
  const changed = selected !== id
  selected = id
  const next = draw()
  if (changed && !reduce.matches)
    $('rows').animate(
      [
        { opacity: 0.25, transform: 'translateY(4px)' },
        { opacity: 1, transform: 'none' },
      ],
      { duration: 155, easing: 'ease-out' },
    )
  if (width === next.width && height === next.height) return
  busy = true
  try {
    const grow = height < next.height || width < next.width
    const mask = clip(
      Math.min(width, next.width),
      Math.min(height, next.height),
      Math.max(width, next.width),
      Math.max(height, next.height),
    )
    if (!grow)
      await motion(
        [{ clipPath: clip(width, height, width, height) }, { clipPath: mask }],
        130,
      )
    await resize(next)
    if (grow)
      await motion(
        [{ clipPath: mask }, { clipPath: clip(width, height, width, height) }],
        190,
      )
  } finally {
    busy = false
  }
}
async function motion(frames, ms) {
  if (!reduce.matches)
    await card.animate(frames, {
      duration: ms,
      easing: 'cubic-bezier(.21,.78,.25,1)',
    }).finished
}
// Stage both views inside the larger native bounds. Only the shell is
// clipped, so letters and logos keep their aspect ratio throughout the morph.
async function toggle(asIcons = mini) {
  if (busy) return
  busy = true
  try {
    const opening = !expanded
    if (!opening) {
      hovering = false
      clearTimeout(hoverTimer)
      mini = asIcons
      localStorage.setItem('compact', mini ? 'icons' : 'rows')
      selected = ''
    }
    const small = drawStack()
    expanded = true
    const large = opening ? draw() : { width, height }
    const canvas = {
      width: large.width,
      height: Math.max(large.height, small.height),
    }
    const from = opening ? stack : full,
      to = opening ? full : stack
    stack.style.width = small.width + 'px'
    stack.style.height = small.height + 'px'
    full.style.height = large.height + 'px'
    if (width !== canvas.width || height !== canvas.height) {
      card.style.clipPath = clip(width, height, canvas.width, canvas.height)
      await resize(canvas)
    }
    const mask = (size) =>
      clip(size.width, size.height, canvas.width, canvas.height)
    const a = mask(small),
      b = mask(large)
    card.style.clipPath = ''
    to.hidden = false
    if (!reduce.matches) {
      const duration = opening ? 260 : 205
      const exit = from.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: duration * 0.42,
        fill: 'forwards',
      })
      const enter = to.animate(
        [
          {
            opacity: 0,
            transform: 'translateY(' + (edges[2] ? 3 : -3) + 'px)',
          },
          { opacity: 1, transform: 'none' },
        ],
        {
          delay: duration * 0.25,
          duration: duration * 0.75,
          fill: 'backwards',
          easing: 'ease-out',
        },
      )
      const shell = card.animate(
        [{ clipPath: opening ? a : b }, { clipPath: opening ? b : a }],
        { duration, easing: 'cubic-bezier(.22,.78,.22,1)', fill: 'forwards' },
      )
      await Promise.all([shell.finished, enter.finished])
      card.style.clipPath = opening ? b : a
      exit.cancel()
      shell.cancel()
    }
    from.hidden = true
    expanded = opening
    const next = opening ? large : small
    if (width !== next.width || height !== next.height) await resize(next)
    card.style.clipPath = ''
    stack.style.height = stack.style.width = full.style.height = ''
    if (opening) hovering = false
  } finally {
    busy = false
  }
}
async function drag() {
  busy = true
  try {
    anchor([false, false, false, false])
    anchor(await invoke('drag', { width, height, reduced: reduce.matches }))
    if (!expanded) {
      hovering = false
      await resize(drawStack())
    }
    const [t, r, b, l] = edges
    if (edges.some(Boolean)) {
      const squash =
        'scale(' + (l || r ? 0.92 : 1) + ',' + (t || b ? 0.84 : 1) + ')'
      await motion(
        [
          { transform: 'none' },
          { transform: squash, offset: 0.2 },
          { transform: 'none', offset: 0.52 },
          { transform: 'scale(.99,.975)', offset: 0.74 },
          { transform: 'none' },
        ],
        370,
      )
    }
  } finally {
    busy = false
  }
}
$('grip').onpointerdown = (e) => {
  if (!busy && e.button === 0) drag()
}
let startPoint = null
// Keep the shell at icon width while WebView2 changes its native bounds.
// Both layouts are measured in the same viewport before the browser paints.
async function peek(open) {
  busy = true
  const small = compactSize(true)
  const large = compactSize(false)
  const effects = []
  const tiles = Array.from(stack.children)
  const positions = () => tiles.map(tile => tile.children[0].getBoundingClientRect().left)
  const scroll = stack.scrollLeft
  const pointed = horizontal() && open ? tiles.findIndex(tile => tile.matches(':hover')) : -1
  const layout = (icons) => {
    card.style.width = icons ? small.width + 'px' : ''
    stack.classList.toggle('icons', icons)
  }
  try {
    if (open) {
      layout(true)
      await resize(large)
    }
    if (!reduce.matches) {
      layout(true)
      const start = positions()
      layout(false)
      if (horizontal()) {
        // Keep the pointed session in view when ten icons become two visible rows.
        stack.scrollLeft = open && pointed >= 0
          ? Math.max(0, pointed - 1) * 156
          : scroll
      }
      const end = positions()
      const duration = open ? 245 : 185
      const animate = (el, frames, options = {}) => {
        effects.push(el.animate(frames, {
          duration,
          direction: open ? 'normal' : 'reverse',
          easing: open ? 'cubic-bezier(.2,.76,.24,1)' : 'cubic-bezier(.64,0,.8,.3)',
          fill: 'both',
          ...options,
        }))
      }
      animate(card, [
        { clipPath: clip(small.width, small.height, large.width, large.height) },
        { clipPath: clip(large.width, large.height, large.width, large.height) },
      ])
      tiles.forEach((tile, i) => {
        animate(tile.children[0], [
          { transform: 'translateX(' + (start[i] - end[i]) + 'px)' },
          { transform: 'none' },
        ])
        for (const label of [tile.children[1], tile.children[2]]) {
          animate(label, [{ opacity: 0 }, { opacity: 0, offset: 0.42 }, { opacity: 1 }], {
            easing: 'linear',
          })
        }
      })
      await Promise.all(effects.map(effect => effect.finished))
    }
    hovering = open
    layout(!open)
    effects.forEach(effect => effect.cancel())
    if (!open) await resize(small)
  } finally {
    card.style.width = ''
    stack.classList.toggle('icons', iconsOnly())
    busy = false
  }
}
function preview(on) {
  clearTimeout(hoverTimer)
  if (!mini || expanded) return
  hoverTimer = setTimeout(
    async function apply() {
      if (expanded || !mini) return
      if (busy || startPoint) {
        hoverTimer = setTimeout(apply, 55)
        return
      }
      if (hovering === on) return
      peeking = peek(on)
      try {
        await peeking
      } finally {
        peeking = null
      }
    },
    on ? 90 : 160,
  )
}
// The document covers the entire native window even when the shell is clipped.
document.documentElement.onpointerenter = () => preview(true)
document.documentElement.onpointerleave = () => preview(false)
stack.onwheel = (e) => {
  if (horizontal() && e.deltaY) {
    stack.scrollLeft += e.deltaY
    e.preventDefault()
  }
}
stack.onpointerdown = (e) => {
  if (e.button === 0) {
    startPoint = [e.screenX, e.screenY]
    e.target.setPointerCapture(e.pointerId)
  }
}
stack.onpointermove = (e) => {
  if (!(e.buttons & 1) || !startPoint || busy) return
  if (Math.hypot(e.screenX - startPoint[0], e.screenY - startPoint[1]) > 3) {
    startPoint = null
    drag()
  }
}
stack.onpointerup = stack.onpointercancel = () => {
  startPoint = null
}
$('toggle').onclick = () => toggle()
$('qnext').onclick = () => stepQueue()
$('collapse').onclick = () => toggle(false)
$('mini').onclick = () => toggle(true)
$('quiet').onclick = () => invoke('hide')
$('back').onclick = () => {
  if (!selected) activeOnly = !activeOnly
  openItem = ''
  refresh('')
}
window.onkeydown = (e) => {
  if (e.key === 'Escape' && expanded) selected ? refresh('') : toggle()
  else if (expanded && e.key === 'ArrowRight' && pendingItems().length) stepQueue()
}
window.resetPosition = async () => {
  await resize({ width, height }, 'reset')
  if (!expanded) await resize(drawStack())
}
// A slow IPC response must never overwrite a more recent snapshot.
let requested = 0, applied = 0
async function poll() {
  if (busy) return
  const request = ++requested
  const { rows: next, go: usage } = await invoke('snapshot')
  if (busy || request <= applied) return
  applied = request
  go = usage
  if (JSON.stringify(rows) !== JSON.stringify(next)) {
    trackArrivals(next)
    rows = next
    for (const id of replies.keys()) {
      if (!rows.some(r => groups(r).some(group => JSON.stringify([r.id, group]) === id)))
        replies.delete(id)
    }
    await refresh(current() ? selected : '')
  } else {
    if (!expanded) {
      if (rows.some((r) => r.state === 'done' && Date.now() - r.at >= DONE_TTL &&
          Array.from(stack.children).some((b) => b.dataset.session === r.id))) {
        await refresh('')
        return
      }
      const active = rows.filter(isLive)
      Array.from(stack.children).forEach((btn, i) => {
        if (active[i]?.state === 'running')
          btn.lastChild.textContent = clock(active[i])
      })
      return
    }
    if (selected) setTimer(current())
    drawUsage(current())
    if (!selected) {
      const count = visible().length
      $('timer').textContent = $('usage').children.length ? '' :
        count + (count === 1 ? ' session' : ' sessions')
    }
    if (expanded && selected) {
      const acts = current()?.activities || []
      document.querySelectorAll('.row time').forEach((el, i) => {
        const a = acts[i]
        if (a && !a.end && current().state === 'running')
          el.textContent = (Math.max(0, Date.now() - a.start) / 1000).toFixed(1) + 's'
      })
    }
    if (expanded && !selected) {
      const list = visible()
      document.querySelectorAll('.row time').forEach((el, i) => {
        if (list[i]) el.textContent = rowLabel(list[i])
      })
    }
  }
}
async function boot() {
  const initial = await invoke('snapshot')
  rows = initial.rows
  go = initial.go
  await resize(draw(), 'restore')
  const size = drawStack()
  if (size.width !== width || size.height !== height) await resize(size)
}
boot().then(() => setInterval(poll, 1000))
