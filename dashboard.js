'use strict'
const $ = id => document.getElementById(id),
  put = (id, s) => {
    if ($(id).innerHTML !== s) $(id).innerHTML = s
  }
const time = (t, n = 5) => new Date((t + 28800) * 1000).toISOString().slice(11, 11 + n),
  date = t => new Date((t + 28800) * 1000).toISOString().slice(5, 10).replace('-', '/'),
  dt = t => date(t) + ' ' + time(t)
const amt = (v, d = 5) => (v / 1e9).toFixed(d),
  raw = v => amt(v, 9).replace(/\.?0+$/, '') || '0',
  usd = v => v == null ? '—' : v.toFixed(2) + ' U'
const dur = v => Math.floor(v / 3600) + '小时' + String(Math.floor(v / 60) % 60).padStart(2, '0') + '分'
const hrs = v => (v / 3600).toFixed(1),
  median = arr => {
    const a = [...arr].sort((x, y) => x - y);
    return (a[Math.floor((a.length - 1) / 2)] + a[Math.floor(a.length / 2)]) / 2
  }
const safe = s => String(s).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';')
const short = s => s.slice(0, 5) + '…' + s.slice(-4)
const icon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><rect x="8" y="8" width="12" height="13" rx="2"/><path d="M15 5V3H3v12h2"/></svg>'
const copy = (s, label) => '<button type="button" title="复制 ' + safe(s) + '" class="copy" data-copy="' + safe(s) + '">' + safe(label) + ' ' + icon + '</button>'
const dash = '<span class="muted">—</span>',
  sum = a => a.reduce((n, x) => n + x, 0)
let lastLoad = 0,
  D = null,
  mode = 'daily',
  expanded = false,
  detail = null,
  busy = false,
  tipTimer, offset = 0

function quote(d, now) {
  return now - d.alphaTime < 600 && now - d.taoTime < 900 ? d.alpha / 1e9 * d.tao : null
}
const nowSeconds = () => Math.floor((Date.now() + offset) / 1000)
const money = (v, px) => px == null ? '—' : usd(v / 1e9 * px)
const head = cells => '<thead><tr>' + cells.map(s => `<th scope="col">${s}</th>`).join('') + '</tr></thead>'
const expandButton = (label, open) => `<button aria-expanded="${open}">${label}</button>`

function moreButton(id, total, count, unit, open) {
  const b = $(id)
  b.hidden = total <= count
  b.textContent = open ? '收起 ↑' : `查看全部 ${total} ${unit} ›`
  b.setAttribute('aria-expanded', String(open))
}
// The paid counter is independent of eligibility. Never derive it by subtraction.
function officialExplanation(r) {
  const diff = r.paid + r.unpaid - r.qualified
  const base = `已发放 ${r.paid} 个地址，当前达标但待发的有 ${r.unpaid} 个。`
  if (diff) {
    const comparison = `已发 ${r.paid} + 待发 ${r.unpaid} = ${r.paid+r.unpaid}，比当前达标的 ${r.qualified} 个${diff>0?'多':'少'} ${Math.abs(diff)} 个。`
    return comparison + '已发按付款记录统计，达标按当前资格统计。仅凭这两个数字无法判断是否多发或漏发。'
  }
  if (r.open) return base + '本期还没截止，数字可能变化。'
  if (!r.qualified) return '当天没有已绑定收款地址的达标账户。'
  if (r.paid && r.unpaid) return base + '这里只能看出部分地址已收到，具体发放时间以链上记录为准。'
  return base
}
const narrow = matchMedia('(max-width:700px)')
const compact = matchMedia('(min-width:941px) and (max-height:830px)')
const beijingDay = ts => new Date((ts + 28800) * 1000).toISOString().slice(0, 10)
const shortDay = iso => iso.slice(5).replace('-', '/')
const sourceClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'America/New_York',
  hour: '2-digit',
  hourCycle: 'h23'
})
// Resolve each boundary separately. At UTC 00:00 it is still the previous
// evening in New York, before that night's offset change. A period may
// span 23 or 25 hours. API keys are kept untouched for links.
function rewardWindow(day) {
  const base = Date.parse(day + 'T00:00:00Z')

  function boundary(utc) {
    return utc / 1000 + (24 - Number(sourceClock.format(utc))) * 3600
  }
  const start = boundary(base),
    end = boundary(base + 86400000)
  return {
    start,
    end,
    day: beijingDay(end)
  }
}
// A date is a display key only. Never infer a reward ID from a transfer.
function timelineRows(data, now) {
  const days = new Map()

  function forDay(day) {
    if (!days.has(day)) days.set(day, {
      day,
      parts: []
    })
    return days.get(day)
  }
  for (const [i, r] of(data.official || []).entries()) {
    const interval = rewardWindow(r.day)
    const maxAge = i <= 2 ? 900 : i < 7 || r.unpaid ? 7800 : 100800
    const delayed = !r.updated || r.failed || now - r.updated > maxAge
    forDay(interval.day).reward = {
      ...r,
      interval,
      delayed
    }
  }
  for (const x of data.daily || []) forDay(x.day).chain = x
  for (const group of data.rounds || []) {
    const split = new Map()
    for (const [i, b] of group.batches.entries()) {
      const day = beijingDay(b.ts)
      if (!split.has(day)) split.set(day, [])
      split.get(day).push({
        ...b,
        position: i + 1
      })
    }
    for (const [day, batches] of split) {
      const item = forDay(day)
      item.parts.push({
        group,
        batches
      })
    }
  }
  return [...days.values()].sort((a, b) => b.day.localeCompare(a.day))
}
// Find the middle one or two transfers in the amount histogram.
function transferMedian(bands, count) {
  if (!count || sum(bands.map(x => x[1])) !== count) return null
  let n = 0,
    first
  for (const [amount, size] of bands.sort((a, b) => a[0] - b[0])) {
    n += size
    if (n * 2 >= count && first === undefined) first = amount
    if (n * 2 > count) return Math.floor((first + amount) / 2)
  }
  return null
}

function chainSummary(row) {
  const batches = row.parts.flatMap(x => x.batches)
  const count = sum(batches.map(x => x.count))
  const {
    chain
  } = row
  if (!count && !chain) return null
  const complete = count > 0 && (!chain || count === chain.count)
  const bands = batches.flatMap(b => b.bands)
  const perTx = complete ? transferMedian(bands, count) : null
  const record = chain || {
    count,
    people: null,
    total: sum(bands.map(([v, n]) => v * n)),
    start: batches[0].ts,
    end: batches.at(-1).ts,
    mine: batches[0].mine.map((_, i) => sum(batches.map(b => b.mine[i])))
  }
  const times = !record.count ? '' : row.parts.length > 1 && complete ?
    row.parts.map(x => time(x.batches[0].ts)).join('、') :
    time(record.start) + (record.end !== record.start ? '–' + time(record.end) : '')
  return {
    ...record,
    perTx,
    times,
    complete
  }
}

function rewardDetail(r, px, demo) {
  if (!r) return '<b>奖励统计</b><p>这一天没有可用的官方汇总。</p>'
  const link = demo ? '示例数据' : `<a target="_blank" rel="noopener noreferrer" href="https://app.theminos.ai/v1/payouts/summary?date=${encodeURIComponent(r.day)}">官方原始数据 ↗</a>`
  const {
    start,
    end
  } = r.interval
  const title = `<div class="row"><b>奖励统计</b>${link}</div><p>${dt(start)} 至 ${dt(end)} 截止</p>`
  if (!r.updated) return title + '<p>暂时没有取到这期数据，稍后自动重试。</p>'
  const price = r.estimate == null ? '暂无每份估算' : `预计每份 <b>${raw(r.estimate)} SN107</b>` + (px == null ? '' : `（约 ${money(r.estimate,px)}）`)
  return `${title}<p>${officialExplanation(r)}</p>
    <p>最低 ${r.minimum} 分 · 已绑地址 ${r.qualified} 个 + 未绑地址 ${r.missing} 个 = ${r.shares} 份</p>
    <p>${r.pool!=null?'预计奖池 '+raw(r.pool)+' SN107 · ':''}${price}</p>
    <p class="sub">${r.delayed?'上次成功同步':'更新于'} ${precise(r.updated)}</p>`
}

function chainDetail(row, x) {
  let h = `<b>${safe(row.day)} 当天的实际转账</b>`
  if (row.day > beijingDay(nowSeconds())) return h + '<p>尚未到这一天，链上数据届时更新。</p>'
  if (!x) return h + '<p>暂无这一天的链上数据。</p>'
  if (!x.count) return h + '<p>在已确认区块中还没有查到发放。</p>'
  h += `<p>${x.count} 笔${x.people==null?'':` · ${x.people} 个地址`} · 共 ${raw(x.total)} SN107</p>`
  if (x.perTx != null) h += `<p>单笔中位数 ${raw(x.perTx)} SN107</p>`
  if (x.mine.length) h += '<p>' + x.mine.map((v, j) => `地址 ${j+1} ${v?`<b class="green">+${raw(v)}</b>`:'未见到账'}`).join('　') + '</p>'
  if (!x.complete) return h + `<p>${time(x.start,8)} 至 ${time(x.end,8)}，批次明细暂不可用。</p>`
  for (const {
      group,
      batches
    }
    of row.parts) {
    const first = batches[0],
      last = batches.at(-1)
    const cross = batches.length !== group.batches.length
    const head = `${time(first.ts,8)}${first.ts===last.ts?'':'–'+time(last.ts,8)} · ${batches.length} 批`
    const id = String(Number(first.block)) + '-' + Number(first.ex)
    const open = document.querySelector('.batches[open][data-id="' + id + '"]')
    h += `<details class="batches" data-id="${id}" ${open?'open':''}><summary>${head}${cross?' · 跨日轮次':''} · 查看明细</summary>`
    if (cross) h += `<p>本轮开始于 ${dt(group.start)}，只列出当天的批次。</p>`
    h += batchList(batches) + '</details>'
  }
  return h
}

function timelineHeader(personal, cutoff) {
  const last = personal ? '我的到账' : '发放总量'
  const mobile = narrow.matches
  const labels = mobile ? ['达标', '已发放', '笔数', last] : ['达标地址', '已发放', '预计每份', '转账时间', '笔数 / 地址', '单笔中位', last]
  const lhs = mobile ? 2 : 3,
    rhs = mobile ? 2 : 4
  const official = cutoff ? `官方奖励 · 当日 ${cutoff} 截止` : '官方奖励 · 按截止日'
  return `<thead><tr><th rowspan="2" scope="col">日期</th>
    <th class="leftGroup" colspan="${lhs}" scope="colgroup">${mobile?(cutoff?'奖励 · '+cutoff+' 截止':'官方奖励'):official}</th>
    <th class="rightGroup" colspan="${rhs}" scope="colgroup">${mobile?'当天链上转账':'当天链上转账 · 00:00 至 24:00'}</th></tr>
    <tr>${labels.map((label,i)=>`<th scope="col" class="${i===lhs?'split':''}">${label}</th>`).join('')}</tr></thead>`
}

function timelineRow(row, ctx) {
  const {
    personal,
    today,
    cutoff,
    px,
    demo
  } = ctx
  const r = row.reward
  const x = chainSummary(row)
  const open = detail === row.day
  const mine = x ? sum(x.mine) : 0
  const endText = r ? time(r.interval.end) : ''
  const note = r?.delayed ? (r.updated ? '上次记录' : '待更新') : row.day > today ? '明日截止' :
    !cutoff && r ? `${endText} 截止` : row.day === today ? '今天' : ''
  const paid = r?.updated ? r.paid : null
  const amount = personal ? mine : x?.total
  const hasAmount = amount > 0
  const finalValue = hasAmount ? `<b class="${personal?'green':''}">${personal?'+':''}${amt(amount,personal?5:2)}</b>` : dash
  const txCount = x ? x.count + (narrow.matches ? ' 笔' : x.count && x.people != null ? ' / ' + x.people : ' 笔') : dash
  const td = (s, cls = '') => `<td class="${cls}">${s}</td>`
  let cells = td(expandButton(shortDay(row.day), open) + (note ? `<small>${note}</small>` : ''))
  cells += td(r?.updated ? r.qualified + ' 个' : dash)
  cells += td(paid == null ? dash : paid + ' 个', paid ? 'paid' : '')
  if (!narrow.matches) {
    cells += td(r?.updated && r.estimate != null ? amt(r.estimate) : dash)
    cells += td(x?.times || dash, 'split')
    cells += td(txCount)
    cells += td(x?.perTx == null ? dash : amt(x.perTx))
  } else cells += td(txCount, 'split')
  cells += td(finalValue)
  const line = `<tr class="dayrow ${mine?'found':''} ${open?'picked':''}" data-open="${safe(row.day)}">${cells}</tr>`
  if (!open) return line
  return line + `<tr class="moreline"><td colspan="${narrow.matches?5:8}"><div class="dayDetail">
    <div>${rewardDetail(r,px,demo)}</div><div>${chainDetail(row,x)}</div>
    </div></td></tr>`
}

function rowBudget(daily) {
  if (innerWidth <= 940) return daily ? 7 : 5
  const top = $('network').getBoundingClientRect().top + scrollY
  const header = $('network').querySelector('.head').offsetHeight
  const small = compact.matches,
    tall = innerHeight >= 960
  const overhead = (small ? 72 : tall ? 94 : 82) + (daily ? 2 : 1) * (small ? 28 : 32)
  const row = daily ? (small ? 34 : tall ? 43 : 38) : (small ? 42 : tall ? 54 : 48)
  const free = innerHeight - top - header - overhead
  return Math.min(daily ? 11 : 9, Math.max(3, Math.floor(free / row)))
}

function renderTimeline(d) {
  const now = nowSeconds(),
    rows = timelineRows(d, now)
  const count = rowBudget(true)
  const shown = rows.slice(0, expanded ? rows.length : count)
  const boundaries = new Set(shown.filter(x => x.reward).map(x => time(x.reward.interval.end)))
  const cutoff = boundaries.size === 1 ? [...boundaries][0] : null
  const ctx = {
    personal: d.addresses.length > 0,
    today: beijingDay(now),
    px: quote(d, now),
    demo: d.demo,
    cutoff
  }
  const body = shown.map(x => timelineRow(x, ctx)).join('')
  put('track', timelineHeader(ctx.personal, cutoff) + `<tbody>${body||'<tr><td colspan="'+(narrow.matches?5:8)+'">等待数据同步</td></tr>'}</tbody>`)
  $('trackHint').textContent = '奖励按截止日，转账按到账日，可能相隔几天。'
  moreButton('more', rows.length, count, '天', expanded)
}
const paths = {
  total: 'M3 6h16v14H3z M3 6l12-3v3 M20 11h-6v4h6z',
  mine: 'M12 3v12m-5-5 5 5 5-5 M4 15v5h16v-5',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M12 7v5l4 2',
  next: 'M4 5h16v15H4z M4 10h16 M8 3v4 M16 3v4 M9 15h6'
}

function metric(icon, label, value, note, tone = '', dialog = '') {
  const tag = dialog ? 'button' : 'div'
  return `<${tag} class="metric" ${dialog?`data-dialog="${dialog}"`:''}>
    <span class="label"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="${paths[icon]}"/></svg>${label}${dialog?' ›':''}</span>
    <span class="val ${tone}">${value}</span><small>${note}</small></${tag}>`
}

function renderOverview(d, ctx) {
  const {
    g,
    prev,
    run,
    personal,
    stale,
    mine,
    px,
    cycles
  } = ctx
  const total = sum(mine.map(x => x.amount)),
    latest = sum(g.mine)
  const amount = v => amt(v) + '<em>SN107</em>'
  const totalNote = `${mine.length} 笔` + (px != null ? ' · 现价约 ' + money(total, px) : '')
  const unitChange = prev ? (g.unit / prev.unit - 1) * 100 : null
  const change = prev ? `较上轮 ${unitChange>=0?'+':''}${unitChange.toFixed(1)}%` : '首次记录'
  const paidCount = g.mine.filter(Boolean).length
  const seen = latest ? '+' + amt(latest) : stale ? '待同步' : run < 7200 ? '等待核对' : '未见到账'
  const estimateNow = estimate(d.rounds, d.rounds.length - 1)
  const delta = estimateNow ? estimateNow.at - d.ts : 0
  const eta = stale ? '估算暂停' : estimateNow ? dt(estimateNow.at) : '样本不足'
  const etaNote = stale ? '等待链上同步' : !estimateNow ? '等待下一轮' : (delta < 0 ? '已超出 ' : '约剩 ') + spanTime(Math.abs(delta))
  const ageTone = stale ? 'muted' : run >= 172800 ? 'red' : run >= 129600 ? 'amber' : ''
  put('stats',
    (personal ? metric('total', '我的累计到账', amount(total), totalNote, 'green', 'ledger') :
      metric('total', '最近一轮发放', g.count + '<em>笔</em>', g.people + ' 个地址', 'green')) +
    (personal ? metric('mine', '最近一轮 · 我的到账', seen, `${paidCount} / ${d.addresses.length} 个地址收到`, latest ? 'green' : '') :
      metric('mine', '最近一轮单笔中位数', amount(g.unit), change)) +
    metric('clock', '距上次全网发放', stale ? '数据延迟' : dur(run), dt(g.end) + ' 末笔', ageTone) +
    metric('next', '预计下轮首笔', eta, etaNote, !stale && delta < 0 ? 'amber' : '', 'forecast'))
  const txText = (day, label) => label + (!day ? '暂无记录' : day.count ? ` <b>${day.count}</b> 笔` : ' 0 笔')
  put('brief', `<span>${txText(d.daily[0],'今天')} · ${txText(d.daily[1],'昨天')}</span><span>单笔中位 <b>${amt(g.unit)}</b> ${prev?`<span class="${unitChange<0?'amber':'green'}">${unitChange>=0?'+':''}${unitChange.toFixed(1)}%</span>`:''}</span>`)
  put('timing', cycles.length ? `<span>近 ${Math.min(cycles.length,7)} 次中位 <b>${hrs(median(cycles.slice(-7)))} 小时</b></span><span>最长 <b>${hrs(Math.max(...cycles))} 小时</b></span>` : '等待下一轮')
  nextPanel(d, stale)
  put('roundMetrics', roundMetrics(d))
}

function renderAccounts(d, ctx) {
  const {
    g,
    run,
    bal,
    mine,
    px,
    personal,
    now,
    stale
  } = ctx
  $('openLedger').hidden = !personal
  $('openLedger').textContent = `到账明细 ${d.history.length} 笔 ›`
  const rows = d.addresses.map((address, i) => {
    const txs = mine.filter(x => x.wallet === i + 1),
      last = txs.at(-1)
    const value = g.mine[i]
    const current = value ? `<b class="green">+${amt(value)}</b>` : stale ? '待同步' : run < 7200 ? '待核对' : '未到账'
    return `<tr><td>地址 ${i+1}<small>${copy(address,short(address))}</small></td>
      <td>${current}</td><td>${amt(sum(txs.map(x=>x.amount)))}<small>${txs.length} 笔</small></td>
      <td>${last?`${date(last.ts)}<small>${time(last.ts)}</small>`:dash}</td>
      <td>${bal?amt(d.balances[i]):dash}${bal&&px!=null?'<small>≈ '+money(d.balances[i],px)+'</small>':''}</td></tr>`
  }).join('')
  put('compare', personal ? head(['收款地址', '最近一轮', '累计到账', '上次到账', '持有量']) + `<tbody>${rows}</tbody>` :
    '<tbody><tr><td class="empty">只看全网 · 运行 <code>python3 app.py --setup</code> 可添加地址。</td></tr></tbody>')
  put('prices', `<span>SN107 ≈ <b>${usd(px)}</b></span><span>TAO ≈ ${usd(now-d.taoTime<900?d.tao:null)}</span><span>本轮始于 ${dt(g.start)}</span>`)
  if (personal) renderLedger(d, px)
}

function renderChart(d, cycles) {
  if (!cycles.length) {
    put('plot', '<div class="empty">等待第二轮发放</div>')
    $('chartText').textContent = ''
    return
  }
  const g = d.rounds.at(-1)
  let gap = cycles.slice(-14),
    ceiling = Math.ceil(Math.max(48, ...gap.map(x => x / 3600)) / 12) * 12
  const Y = x => 107 - 93 * x / ceiling
  let chart = '<svg viewBox="0 0 450 127" role="img" aria-label="最近各轮开始时间间隔，单位小时">'
  for (const n of [0, 24, 48]) chart += '<text x="0" y="' + (Y(n) + 4) + '" font-size="11" fill="#707571">' + n + 'h</text><path d="M29 ' + Y(n) + ' H448" stroke="' + (n === 48 ? '#d7a55d' : '#e8ebe9') + '" stroke-dasharray="' + (n ? '4 4' : '0') + '"/>'
  gap.forEach((x, i) => {
    let w = 418 / gap.length,
      h = x / 3600,
      X = 29 + w * (i + .5);
    chart += '<rect x="' + (X - w * .29) + '" width="' + w * .58 + '" y="' + Y(h) + '" height="' + (107 - Y(h)) + '" rx="3" fill="' + (h >= 48 ? '#d8a057' : i === gap.length - 1 ? '#16694f' : '#95bdac') + '"><title>' + dt(d.rounds.at(i - gap.length).start) + ' · ' + dur(x) + '</title></rect><text font-size="10" fill="#4e5e55" text-anchor="middle" x="' + X + '" y="' + (Y(h) - 4) + '">' + Math.round(h) + '</text>'
  })
  put('plot', chart + '<text x="30" y="123" font-size="11" fill="#666">' + date(d.rounds.at(-gap.length).start) + '</text><text x="446" y="123" text-anchor="end" font-size="11" fill="#666">' + date(g.start) + '</text></svg>')
  $('chartText').textContent = '近 ' + gap.length + ' 次 · 小时'
}

function render(d) {
  const now = nowSeconds(),
    personal = d.addresses.length > 0,
    waiting = !d.rounds?.length
  $('banner').hidden = !d.demo
  $('panels').hidden = false
  $('panels').classList.toggle('waiting', waiting)
  $('stats').hidden = waiting
  $('openLedger').hidden = waiting || !personal
  if (waiting) {
    $('sync').textContent = d.ts ? '等待发放' : '正在同步'
    $('problem').textContent = d.status || '暂无可识别的发放轮次，官方汇总独立更新。'
    $('status').textContent = '监测规则'
    mode = 'daily'
    renderTrack()
    put('compare', '<tbody><tr><td class="empty">' + (personal ? '已设置 ' + d.addresses.length + ' 个地址，等待同步' : '运行 python3 app.py --setup 可添加地址') + '</td></tr></tbody>')
    return
  }
  const g = d.rounds.at(-1),
    prev = d.rounds.at(-2),
    run = d.ts - g.end
  const stale = now - d.ts > 180,
    bal = now - d.balanceTime < 300 && d.balances?.length === d.addresses.length
  const mine = d.history.filter(x => x.known),
    px = quote(d, now),
    cycles = d.rounds.slice(1).map(x => x.gap)
  const ctx = {
    g,
    prev,
    run,
    personal,
    stale,
    bal,
    mine,
    px,
    cycles,
    now
  }
  const errors = d.status ? [d.status] : []
  if (stale) errors.push('确认区块延迟，保留上次数据，暂停估算。')
  if (personal && !bal) errors.push('余额待同步。')
  if (d.version && d.version !== 602) errors.push('链上版本更新，需复核发放记录。')
  if (d.bark.pending) errors.push(d.bark.pending + ' 条提醒待发送。')
  if (d.bark.heartbeat && now - d.bark.heartbeat > 150) errors.push('Bark 检查延迟。')
  $('problem').textContent = errors.join(' ')
  $('sync').textContent = (stale ? '延迟 ' : '') + time(d.ts, 8)
  $('sync').title = '最近确认区块时间（北京）'
  $('sync').className = 'dot ' + (stale ? 'red' : 'green')
  renderOverview(d, ctx)
  renderAccounts(d, ctx)
  renderChart(d, cycles)
  renderAlerts(d, now)
  renderTrack()
  $('foot').textContent = `Finney #${d.block} · 每 40 秒查链`
}

function renderLedger(d, px) {
  const q = v => money(v, px)
  const open = new Set([...$('ledgerRows').querySelectorAll('details[open]')].map(x => x.dataset.tx))
  put('ledgerRows', [...d.history].reverse().map(x => '<details class="item" data-tx="' + safe(x.id) + '" ' + (open.has(x.id) ? 'open' : '') + '><summary><span>' + date(x.ts) + '<small>' + time(x.ts, 8) + '</small></span><span>地址 ' + x.wallet + '<small>' + (x.known ? 'Minos' : '来源待核') + '</small></span><span class="arrow green"><b>+' + amt(x.amount) + '</b><small>现价约 ' + q(x.amount) + '</small></span></summary>' +
    '<div class="info">到账数量　' + raw(x.amount) + ' SN107<br>链上交易　' + copy(x.block + '-' + x.ex, x.block + '-' + x.ex) + '<br>区块哈希　' + copy(x.hash, x.hash.slice(0, 11) + '…' + x.hash.slice(-8)) + '<br>收款地址　' + copy(d.addresses[x.wallet - 1], short(d.addresses[x.wallet - 1])) + '<br>Finney · StakeAdded 与 StakeTransferred 已匹配</div></details>').join('') || '<div class="empty">暂未查到转入</div>')
}

function renderAlerts(d, now) {
  $('status').className = 'control dot ' + (!d.bark.enabled ? 'muted' : d.bark.pending || !d.bark.heartbeat || now - d.bark.heartbeat > 150 ? 'amber' : 'green')
  $('status').textContent = !d.bark.enabled ? 'Bark 未开启' : d.bark.pending ? 'Bark 待发送' : !d.bark.heartbeat ? 'Bark 待同步' : now - d.bark.heartbeat > 150 ? 'Bark 检查延迟' : 'Bark 已开启'
  put('noticeLog', d.bark.log.map(x => '<div>' + dt(x.ts) + '　' + safe(x.title) + ' · 服务已接收</div>').join('') || '暂无记录')
  put('method', '<h3>统计方法</h3><div>已知发放地址　' + copy(d.source, short(d.source)) + '</div><div>自 ' + dt(d.firstTime) + ' 起按已知发放地址的成功 SN107 转账统计。相邻两笔间隔满 2 小时划为新一轮。一个链上交易编号算一批，笔数按实际转账事件统计。耗时是同轮首末笔的时间差，距上轮按两轮首笔计算。历史预计时间只用该轮及以前最近 7 次间隔的中位数回算，首次记录无预测。多档金额按实际笔数计算中位数。按天使用北京时间，区分未见发放与查询中断。</div><div>到账时间无法确定对应的任务日或达标时间。下次计数重置为北京时间 ' + dt(d.reset) + '。价格按链上 SN107/TAO 与币安 TAO/USDT 折算，不含滑点和费用。</div>')
}
const spanTime = v => {
  v = Math.max(0, Math.round(v))
  let h = Math.floor(v / 3600),
    m = Math.floor(v / 60) % 60,
    s = v % 60
  return h ? h + '小时' + (m ? m + '分' : '') : m ? m + '分' + (s ? String(s).padStart(2, '0') + '秒' : '') : s + '秒'
}
const precise = t => date(t) + ' ' + time(t, 8)
const estimate = (a, i) => {
  const past = a.slice(Math.max(0, i - 6), i + 1).map(g => g.gap).filter(n => n != null && n > 0)
  if (!past.length) return null
  return {
    n: past.length,
    at: a[i].start + median(past),
    low: a[i].start + Math.min(...past),
    high: a[i].start + Math.max(...past)
  }
}

function nextPanel(d, stale) {
  const a = d.rounds,
    g = a.at(-1),
    e = estimate(a, a.length - 1)
  if (!e) {
    put('projection', '历史间隔不足，暂无法预计下轮。');
    return
  }
  const elapsed = d.ts - g.start,
    diff = d.ts - e.at,
    over = diff > 0
  const gaps = a.map(x => x.gap).filter(x => x > 0),
    remain = gaps.filter(x => x > elapsed),
    longest = Math.max(...gaps)
  const diffLabel = stale ? '快照延迟，预估暂停' : over ? '已超出 ' + spanTime(diff) : '预计还需 ' + spanTime(-diff)
  const observing = elapsed < 7200 || d.ts - g.end < 7200
  let note = observing ? '本轮仍在观察，请留意后续批次。' : ''
  if (!stale && over) {
    if (remain.length >= 3) note += '过去 ' + gaps.length + ' 次里有 ' + remain.length + ' 次等得更久。这些记录的中位数对应 ' + dt(g.start + median(remain)) + '，距当前约 ' + spanTime(median(remain) - elapsed) + '。'
    else if (remain.length) note += '过去 ' + gaps.length + ' 次仅 ' + remain.length + ' 次等得更久。若与历史最长间隔（' + spanTime(longest) + '）相同，会到 ' + dt(g.start + longest) + '，仍可能更晚。'
    else note += '已超过近 ' + gaps.length + ' 次最长间隔 ' + spanTime(longest) + '，暂时难估还要等多久。'
  }
  put('projection', '<div class="forecastTop"><b>预计时间　' + precise(e.at) + '</b>　<strong class="' + (stale ? 'muted' : over ? 'amber' : 'green') + '">' + diffLabel + '</strong></div>' +
    '<div class="sub">上轮开始 ' + dt(g.start) + ' · 已过 ' + spanTime(elapsed) + ' · 按近 ' + e.n + ' 次间隔中位数推算，仅供参考</div>' +
    (note ? '<div class="noteNext">' + note + '</div>' : ''))
}

function roundMetrics(d) {
  const a = d.rounds.filter(r => d.ts - r.end >= 7200 && r.batches?.length)
  if (!a.length) return ''
  const txs = a.flatMap(g => g.batches),
    sizes = txs.map(b => b.count),
    gaps = txs.map(b => b.gap).filter(g => g != null)
  const ct = new Map()
  for (const k of sizes) ct.set(k, (ct.get(k) || 0) + 1)
  const common = [...ct.entries()].sort((x, y) => y[1] - x[1])[0]
  const multi = a.filter(g => g.batches.length > 1).length,
    same = a.filter(g => g.bandCount === 1).length
  const summary = multi === a.length ? '近 ' + a.length + ' 轮全部分批' : '近 ' + a.length + ' 轮中 ' + multi + ' 轮分批'
  return '<div class="ministats">' + [
      ['每轮耗时中位数', spanTime(median(a.map(g => g.duration)))],
      ['最常见批量', common[0] + ' 笔'],
      ['批间隔中位数', gaps.length ? spanTime(median(gaps)) : '—']
    ].map(([k, v]) => '<div><small>' + k + '</small><b>' + v + '</b></div>').join('') +
    '</div><div class="miniNote">' + summary + ' · ' + same + ' 轮同额，' + (a.length - same) + ' 轮有多档金额</div>'
}

function mineLines(g) {
  return g.batches.flatMap((p, k) => p.mine.map((v, j) => v ? '<span>地址 ' + (j + 1) + ' 在第 ' + (k + 1) + ' 批收到 <b>+' + amt(v) + '</b> · ' + (p.ts === g.start ? '首批到账' : '本轮开始后 ' + spanTime(p.ts - g.start)) + '</span>' : '').filter(Boolean)).join('')
}

function batchView(g, i) {
  const a = D.rounds,
    j = a.length - 1 - i,
    after = a[j + 1],
    e = estimate(a, j),
    b = g.batches
  const gaps = b.slice(1).map(p => p.gap),
    maxGap = Math.max(0, ...gaps),
    pos = b.findIndex(p => p.gap === maxGap)
  const active = D.ts - g.end < 7200
  let h = '<div class="roundInfo"><b>' + precise(g.start) + ' – ' + (date(g.end) === date(g.start) ? time(g.end, 8) : precise(g.end)) + '</b><br>' +
    '首末笔相隔 ' + spanTime(g.duration) + ' · ' + b.length + ' 批 · 共 ' + amt(g.total) + ' SN107' + (active ? ' · 仍在观察' : '') +
    (g.pause != null ? '<br>距上轮末笔 ' + spanTime(g.pause) : '') +
    (gaps.length ? '<br>最长停顿 ' + spanTime(maxGap) + '（第 ' + pos + ' 批到第 ' + (pos + 1) + ' 批）' : '') +
    '<br>单笔分布　' + g.bands.map(([v, c]) => raw(v) + ' × ' + c + ' 笔').join('，') + (g.bandCount > 8 ? ' 等' : '') +
    (g.people < g.count ? '<br>有地址收到多笔，链上无法确定是否为补发。' : '') +
    (e ? '<br>按当时最近 ' + e.n + ' 次间隔推算下轮为 ' + precise(e.at) + (e.n < 3 ? '（样本少）' : '') : '<br>此前没有间隔样本，无法估计下轮。') +
    (after ? '<br>下轮实际开始 ' + precise(after.start) : '') +
    '</div>'
  return h + batchList(b)
}

function batchList(b) {
  let h = '<div class="batchlist"><div class="batchtitle"><span>批次</span><span>到账时间</span><span>距前批</span><span>笔数</span><span>单笔数量</span></div>'
  b.forEach((p, k) => {
    const mine = sum(p.mine)
    const label = p.bands.length === 1 ? amt(p.bands[0][0], 5) : p.bands.length + ' 档'
    h += '<div class="batchrow ' + (mine ? 'mybatch' : '') + '" title="区块交易 ' + p.block + '-' + p.ex + '"><span>' + (p.position || k + 1) + '</span><span>' + time(p.ts, 8) + '</span><span class="' + (p.gap >= 300 ? 'amber' : '') + '">' + (p.gap == null ? '首批' : spanTime(p.gap)) + '</span><span>' + p.count + '</span><span>' + label + '</span></div>'
    if (mine || p.bands.length > 1) h += '<div class="batchmine">' + p.mine.map((v, j) => v ? '地址 ' + (j + 1) + ' 收到 +' + raw(v) + ' · ' + p.block + '-' + p.ex : '').filter(Boolean).join('　') + (p.bands.length > 1 ? '<div>' + p.bands.map(([v, c]) => raw(v) + ' × ' + c + ' 笔').join('　') + '</div>' : '') + '</div>'
  })
  return h + '</div>'
}

function estimateRow(g, j) {
  const e = estimate(D.rounds, j),
    next = D.rounds[j + 1]
  const delta = next && e ? next.start - e.at : null
  const diff = delta == null ? dash : Math.abs(delta) < 60 ? '不到 1 分' : (delta > 0 ? '晚 ' : '早 ') + spanTime(Math.abs(delta))
  return [date(g.start) + `<small>${time(g.start)}</small>`, e ? dt(e.at) : dash, next ? dt(next.start) : '待确认', diff]
}

function roundRow(g) {
  const period = date(g.start) + `<small>${time(g.start)}–${date(g.start)===date(g.end)?'':'次日'}${time(g.end)}</small>`
  const duration = spanTime(g.duration) + `<small>${g.batches.length} 批${D.ts-g.end<7200?' · 观察中':''}</small>`
  const interval = g.gap ? `<span class="${g.gap>=172800?'amber':''}">${hrs(g.gap)} h</span>` : dash
  const mine = sum(g.mine)
  const amount = amt(g.unit, 4) + `<small>${g.bandCount===1?'同额':g.bandCount+' 档'}</small>`
  return [period, interval, duration, `${g.count} / ${g.people}`, D.addresses.length ?
    (mine ? `<b class="green">+${amt(mine)}</b>` : dash) : amount
  ]
}

function trackDetails(g, i) {
  return `<div class="myLine">${mineLines(g)}</div><div>单笔中位 ${raw(g.unit)} SN107 · ${g.bandCount===1?'每笔同额':g.bandCount+' 档金额'}</div>` + batchView(g, i)
}

function renderTrack() {
  if (!D) return
  const personal = D.addresses.length > 0
  const predictions = mode === 'estimates'
  for (const b of document.querySelectorAll('[data-mode]')) {
    b.disabled = b.dataset.mode !== 'daily' && !D.rounds?.length
    b.setAttribute('aria-pressed', String(b.dataset.mode === mode))
  }
  $('track').className = mode
  const status = $('officialStatus')
  status.hidden = mode !== 'daily'
  if (mode === 'daily') {
    const latest = D.official?.[0]
    const late = !latest?.updated || latest.failed || nowSeconds() - latest.updated > 900
    status.className = late ? 'amber' : ''
    status.textContent = late ? '奖励数据待更新' : '奖励更新 ' + time(latest.updated)
    return renderTimeline(D)
  }
  const rows = [...D.rounds].reverse()
  const columns = predictions ? ['本轮开始', '预计下轮', '实际下轮', '相差时间'] : ['发放时间', '距上轮', '耗时', '笔数 / 地址', personal ? '我的到账' : '单笔中位']
  const count = rowBudget(false)
  const body = rows.slice(0, expanded ? rows.length : count).map((g, i) => {
    const open = i === detail,
      found = sum(g.mine) > 0
    const values = predictions ? estimateRow(g, D.rounds.length - 1 - i) : roundRow(g)
    const cells = values.map((x, k) => `<td>${!k&&g.count?expandButton(x,open):x}</td>`).join('')
    const line = `<tr class="roundrow ${found?'found':''} ${open?'picked':''}" ${g.count?'data-open="'+i+'"':''}>${cells}</tr>`
    return line + (open && g.count ? `<tr class="moreline"><td colspan="${columns.length}">${trackDetails(g,i)}</td></tr>` : '')
  }).join('')
  put('track', head(columns) + '<tbody>' + body + '</tbody>')
  $('trackHint').textContent = predictions ? '每轮只使用当时已有记录' : '点日期查看分批和单笔金额'
  moreButton('more', rows.length, count, '轮', expanded)
}

function openSection(id) {
  const dialog = $(id)
  if (!dialog || dialog.open) return
  dialog.showModal()
  dialog.scrollTop = 0
}
for (const el of document.querySelectorAll('dialog')) {
  el.addEventListener('click', e => {
    if (e.target.closest('[data-close]')) el.close()
    if (e.target !== el) return
    const r = el.getBoundingClientRect()
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) el.close()
  })
}
let resizeFrame
window.addEventListener('resize', () => {
  cancelAnimationFrame(resizeFrame)
  resizeFrame = requestAnimationFrame(renderTrack)
})

function tip(text) {
  clearTimeout(tipTimer);
  $('tip').textContent = text;
  tipTimer = setTimeout(() => $('tip').textContent = '', 2200)
}
document.addEventListener('click', async e => {
  const line = e.target.closest('tr[data-open]')
  if (line) {
    const i = mode === 'daily' ? line.dataset.open : Number(line.dataset.open);
    detail = detail === i ? null : i;
    renderTrack();
    return
  }
  const b = e.target.closest('button');
  if (!b) return
  if (b.dataset.dialog) {
    openSection(b.dataset.dialog);
    return
  }
  if (b.dataset.copy) {
    try {
      await navigator.clipboard.writeText(b.dataset.copy);
      tip('已复制')
    } catch {
      tip('');
      clearTimeout(tipTimer);
      const a = document.createElement('input');
      a.readOnly = true;
      a.value = b.dataset.copy;
      $('tip').append(a);
      a.focus();
      a.select();
      a.onblur = () => tip('')
    }
    return
  }
  if (b.dataset.mode) {
    mode = b.dataset.mode;
    detail = null;
    expanded = false;
    renderTrack()
  }
  if (b.id === 'more') {
    expanded = !expanded;
    detail = null;
    renderTrack()
  }
  if (b.id === 'reload') refresh(true)
})
async function refresh(manual = false) {
  if (busy) return;
  busy = true
  try {
    const r = await fetch('/api/live', {
      cache: 'no-store',
      signal: AbortSignal.timeout(9000)
    })
    if (!r.ok) throw Error()
    const data = await r.json()
    if (D && mode !== 'daily' && D.rounds?.at(-1)?.first !== data.rounds?.at(-1)?.first) detail = null
    lastLoad = Date.now();
    D = data;
    offset = data.now - Date.now();
    render(D);
    if (manual) tip('已读取最新快照')
  } catch (e) {
    $('sync').className = 'dot red';
    $('sync').textContent = '读取失败';
    $('problem').textContent = '未能读取最新快照，稍后自动重试。' + (D ? '已保留上次数据。' : '')
  } finally {
    busy = false
  }
}
refresh();
setInterval(() => {
  if (!document.hidden && (!D?.rounds?.length || Date.now() - lastLoad > 19000)) refresh()
}, 4000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refresh()
})
