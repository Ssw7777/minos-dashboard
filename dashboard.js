'use strict'
const $ = id => document.getElementById(id),
  put = (id, s) => {
    if ($(id).innerHTML !== s) $(id).innerHTML = s
  }
const time = (t, n = 5) => new Date((t + 28800) * 1000).toISOString().slice(11, 11 + n),
  date = t => new Date((t + 28800) * 1000).toISOString().slice(5, 10).replace('-', '/'),
  dt = t => date(t) + ' ' + time(t)
const twoDigits = new Intl.NumberFormat('en-US', {useGrouping:false, maximumFractionDigits:2})
const cents = new Intl.NumberFormat('en-US', {useGrouping:false, minimumFractionDigits:2, maximumFractionDigits:2})
const amt = v => v > 0 && v < 5000000 ? '＜0.01' : twoDigits.format(v / 1e9)
const usd = v => !Number.isFinite(v) ? '—' : v > 0 && v < 0.005 ? '＜0.01 U' : cents.format(v) + ' U'
// Old notices already contain formatted quantities. Keep identifiers untouched.
const noticeTitle = title => String(title).replace(/(\d+\.\d{3,})(?=\s*SN107\b)/g,
  n => amt(Math.round(Number(n) * 1e9)))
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
  if (r.match?.provisional) return '官方已记录 ' + r.paid + ' 个，链上已见 ' + r.match.paid + ' 个。期次暂按单笔金额推定。'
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
function rewardDetail(r, px, demo) {
  if (!r) return '<b>奖励统计</b><p>这一天没有可用的官方汇总。</p>'
  const link = demo ? '示例数据' : `<a target="_blank" rel="noopener noreferrer" href="https://app.theminos.ai/v1/payouts/summary?date=${encodeURIComponent(r.day)}">官方原始数据 ↗</a>`
  const {
    start,
    end
  } = r.interval
  const title = `<div class="row"><b>奖励统计</b>${link}</div><p>${dt(start)} 至 ${dt(end)} 截止</p>`
  if (!r.updated) return title + '<p>暂时没有取到这期数据，稍后自动重试。</p>'
  const price = r.estimate == null ? '暂无每份估算' : `预计每份 <b>${amt(r.estimate)} SN107</b>` + (px == null ? '' : `（约 ${money(r.estimate,px)}）`)
  return `${title}<p>${officialExplanation(r)}</p>
    <p>最低 ${r.minimum} 分 · 已绑地址 ${r.qualified} 个 + 未绑地址 ${r.missing} 个 = ${r.shares} 份</p>
    <p>${r.pool!=null?'预计奖池 '+amt(r.pool)+' SN107 · ':''}${price}</p>
    <p class="sub">${r.delayed?'上次成功同步':'更新于'} ${precise(r.updated)}</p>`
}

function rowBudget(daily) {
  if (innerWidth <= 940) return daily ? 7 : 5
  const top = $('network').getBoundingClientRect().top + scrollY
  const header = $('network').querySelector('.head').offsetHeight
  const small = compact.matches,
    tall = innerHeight >= 960
  const overhead = (small ? 72 : tall ? 94 : 82) + (small ? 28 : 32)
  const row = daily ? (small ? 34 : tall ? 43 : 38) : (small ? 42 : tall ? 54 : 48)
  const free = innerHeight - top - header - overhead
  return Math.min(daily ? 11 : 9, Math.max(3, Math.floor(free / row)))
}



let onlyMine = false
let index = {rows:[], byReceipt:new Map(), byRound:new Map()}

// A styled number works even for rounds beyond the Unicode circled digits.
function badge(n) {
  if (!Number.isInteger(n) || n < 1) return ''
  return `<span class="roundNo" aria-label="第 ${n} 轮" title="第 ${n} 轮">${n}</span>`
}

function badges(numbers) {
  if (!numbers?.length) return ''
  return `<span class="roundNos">${numbers.map(badge).join('')}</span>`
}

function rangeLabel(interval, short = false) {
  if (!interval) return '期次待核'
  const a = date(interval.start), b = date(interval.end)
  return a + '–' + (short && a.slice(0,2) === b.slice(0,2) ? b.slice(3) : b)
}

function buildIndex(d, now) {
  const periods = timelineRows(d, now)
  const byReceipt = new Map(), byRound = new Map(), extra = new Map()
  const key = (b, wallet, unit) => [b.block, b.ex, wallet, unit].join('/')
  const txPeriod = new Map()
  for (const r of periods) {
    r.id = r.interval.day
    r.receipts = []
    if (!r.match) continue
    for (const n of r.match.numbers || []) {
      if (!byRound.has(n)) byRound.set(n, [])
      byRound.get(n).push(r)
    }
    for (const b of r.match.batches) {
      b.mine.forEach((v, j) => {
        if (v) txPeriod.set(key(b,j+1,r.match.unit), r)
      })
    }
  }
  // Never hide finalized deposits while a summary is missing or ambiguous.
  for (const x of d.history || []) {
    if (!x.known) continue
    let r = txPeriod.get(key(x,x.wallet,x.amount))
    if (!r) {
      const id = 'tx-' + (x.roundNo || x.block)
      if (!extra.has(id)) extra.set(id, {id, number:x.roundNo, receipts:[]})
      r = extra.get(id)
    }
    r.receipts.push(x)
    byReceipt.set(x, r)
  }
  return {rows:[...[...extra.values()].reverse(), ...periods], byReceipt, byRound}
}

function walletLabel(receipts) {
  const ids = [...new Set(receipts.map(x => x.wallet))].sort((a,b) => a-b)
  return ids.length ? '地址 ' + ids.join('、') : ''
}


function receiptEstimate(receipts) {
  if (!receipts.length || !receipts.every(x => Number.isFinite(x.receiptValue))) return '待补价'
  return '≈ ' + usd(sum(receipts.map(x => x.receiptValue)))
}

function myAmount(receipts, showWallet = true) {
  if (!receipts.length) return dash
  const value = receiptEstimate(receipts)
  const amount = amt(sum(receipts.map(x => x.amount)))
  return `<span class="receiptAmount" title="按每笔到账时的价格折算">
    <b class="green">+${amount}</b><span class="atValue">${value}</span></span>` +
    (showWallet ? `<small>${walletLabel(receipts)}</small>` : '')
}

function receiptUnit(x) {
  return Number.isFinite(x.receiptPrice) ? '当时单价 ≈ ' + usd(x.receiptPrice) : '当时单价待补'
}

function receiptList(receipts) {
  return receipts.map(x =>
    `<p>地址 ${x.wallet}　${precise(x.ts)}　<b>+${amt(x.amount)} SN107</b>
      <br>${receiptUnit(x)}　到账价值 <b>${receiptEstimate([x])}</b></p>`).join('')
}


function receiptNote(g) {
  const mine = [...index.byReceipt].filter(([x]) => x.roundNo && x.roundNo === g.number)
  const labels = [...new Set(mine.map(([,r]) => rangeLabel(r.interval, narrow.matches)))]
  const count = g.mine.filter(Boolean).length
  if (!labels.length) return `${count} / ${D.addresses.length} 个地址收到`
  return (labels.length > 1 ? labels.length + ' 期' : labels[0]) + ` · ${count}/${D.addresses.length} 地址`
}

function unplacedRow(r, ctx) {
  const open = detail === r.id
  const tag = badge(r.number)
  const label = (ctx.mobile ? tag : '') + '期次待核'
  const values = [expandButton(label, open), myAmount(r.receipts)]
  if (!ctx.mobile) values.unshift(tag || dash)
  const round = D.rounds.find(g => g.number === r.number)
  const row = values.map(x=>`<td>${x}</td>`).join('')
  const note = `${dt(r.receipts[0].ts)} 已到账 · 奖励期待核对`
  return `<tr class="dayrow found unplaced ${open?'picked':''}" data-open="${safe(r.id)}">${row}
    <td colspan="${ctx.columns.length-values.length}">${note}</td></tr>` +
    (open ? `<tr class="moreline"><td colspan="${ctx.columns.length}"><div class="dayDetail">
      <div><b>链上已确认</b>${receiptList(r.receipts)}</div>
      <div>暂时不能确定奖励期。${round ? '本轮开始于 '+precise(round.start)+'。' : ''}</div>
    </div></td></tr>` : '')
}

function focusDeposit() {
  const latest = [...index.byReceipt.values()].at(-1)
  if (!latest) return openSection('ledger')
  mode = 'daily'
  onlyMine = true
  expanded = index.rows.filter(r => r.receipts.length).indexOf(latest) >= rowBudget(true)
  detail = latest.id
  renderTrack()
  const target = $('track').querySelector('.picked')
  if (target) {
    target.scrollIntoView({block:'center'})
    target.querySelector('button')?.focus({preventScroll:true})
  }
}


function timelineRows(data, now) {
  return (data.official || []).map((r, i) => {
    const interval = rewardWindow(r.day)
    const maxAge = i <= 2 ? 900 : i < 7 || r.unpaid ? 7800 : 100800
    const delayed = !r.updated || r.failed || now - r.updated > maxAge
    // The local app may have refreshed its summary since the last finalized block.
    const m = data.matches?.[r.day]
    const valid = m && !r.open && r.updated && m.start >= interval.end &&
      m.estimate === r.estimate && m.pool === r.pool &&
      (m.provisional ? r.qualified === m.qualified && r.paid === m.reportedPaid :
        m.paid === r.paid && m.end <= r.updated)
    return {...r, interval, delayed, match: valid ? m : null}
  }).sort((a, b) => b.interval.end - a.interval.end)
}

function chainDetail(r) {
  const m = r.match
  if (!m) {
    if (!r.updated || r.delayed) return '等待官方数据更新。'
    if (r.interval.end > nowSeconds()) return '本期尚未截止。'
    if (!r.paid) return '官方暂未记录本期付款。'
    return '还不能确定对应批次。可切换到「按轮」查看已确认的转账。'
  }
  const basis = m.basis === 'pool' ? `按链上单笔金额反推奖池分为 ${m.implied} 份，当前估算按 ${r.shares} 份。` :
    m.basis === 'rounded' ? '单笔金额与官方估算保留两位小数后一致。' : '单笔金额与官方估算一致。'
  const id = r.interval.day
  const keepOpen = document.querySelector(`.batches[open][data-id="${id}"]`)
  const receipts = receiptList(r.receipts)
  const reason = m.provisional ? '官方已付数尚未对上，暂按唯一匹配的单笔金额推定。' : '收款地址数与官方已发放数一致。' + basis
  return `<b>${badges(m.numbers)}链上发放 · 推定</b>
    <p>首笔 ${precise(m.start)}　末笔 ${precise(m.end)}</p>
    <p>${m.paid} 笔 · 每笔 ${amt(m.unit)} SN107 · 历时 ${spanTime(m.end-m.start)}</p>
    ${receipts}<p class="sub">${reason}</p>
    <details class="batches" data-id="${id}" ${keepOpen?'open':''}>
    <summary>查看 ${m.batches.length} 批明细</summary>${batchList(m.batches)}</details>`
}


function timelineRow(r, ctx) {
  if (!r.interval) return unplacedRow(r, ctx)
  const {mobile, personal, now, px, demo, columns} = ctx
  const {end, day} = r.interval
  const m = r.match
  const open = detail === day
  const tag = badges(m?.numbers)
  const label = rangeLabel(r.interval, mobile)
  const paid = m ? m.paid : r.updated ? r.paid : null
  const pending = paid === 0 && now >= end && !r.delayed && !r.open
  const status = now < end ? '未截止' : pending ? '暂未发放' : r.delayed || r.open ? '待更新' : '待核对'
  const first = m ? mobile ? `${date(m.start)}<small>${time(m.start)}</small>` : dt(m.start) :
    `<span class="muted">${status}</span>`
  const delay = m ? m.start - end : now - end
  const elapsed = mobile ? Math.floor(delay/3600)+'时'+String(Math.floor(delay/60)%60).padStart(2,'0')+'分' : spanTime(delay)
  const waiting = m ? elapsed : pending ? `<span class="muted">已等${mobile?'<br>':' '}${elapsed}</span>` : dash
  const td = (v, cls = '') => `<td class="${cls}">${v}</td>`
  let cells = mobile ? '' : td(tag || dash)
  cells += td(expandButton(label + (mobile ? tag : ''), open))
  if (personal) cells += td(myAmount(r.receipts), 'received')
  cells += td(first, 'firstPay') + td(waiting)
  if (!mobile) cells += td(r.updated ? r.qualified + ' 个' : dash)
  cells += td(paid == null ? dash : paid + ' 个' + (m?.provisional ? '<small>链上</small>' : ''), paid ? 'paid' : '')
  if (!mobile || !personal) cells += td(m ? amt(m.unit) : dash)
  const line = `<tr class="dayrow ${r.receipts.length?'found':''} ${open?'picked':''}" data-open="${day}">${cells}</tr>`
  if (!open) return line
  return line + `<tr class="moreline"><td colspan="${columns.length}"><div class="dayDetail">
    <div>${rewardDetail(r,px,demo)}</div><div>${chainDetail(r)}</div>
    </div></td></tr>`
}

function renderTimeline(d) {
  const now = nowSeconds()
  const mobile = narrow.matches, personal = d.addresses.length > 0
  const mine = onlyMine && personal
  const rows = mine ? index.rows.filter(r => r.receipts.length) : index.rows
  const count = rowBudget(true)
  const shown = rows.slice(0, expanded ? rows.length : count)
  const boundaries = new Set(shown.flatMap(x => x.interval ? [time(x.interval.start),time(x.interval.end)] : []))
  const cutoff = boundaries.size === 1 ? `每日 ${[...boundaries][0]} 截止` : '点开看起止时间'
  const columns = mobile ? ['奖励期'] : ['轮次', '奖励期']
  if (personal) columns.push(mobile || innerWidth <= 940 ? '我的到账' : '我的到账 · 当时估值')
  columns.push(...(mobile ? ['首笔*', '等待'] : ['首笔发放（推定）', '等待时长', '达标地址']))
  columns.push('已发放')
  if (!mobile || !personal) columns.push('实发每份')
  const ctx = {mobile, personal, now, px:quote(d,now), demo:d.demo, columns}
  const body = shown.map(r => timelineRow(r,ctx)).join('')
  const empty = mine ? '暂未查到我的到账' : '等待奖励数据同步'
  $('track').classList.toggle('personal', personal)
  put('track', head(columns) + `<tbody>${body||'<tr><td colspan="'+columns.length+'">'+empty+'</td></tr>'}</tbody>`)
  $('trackHint').textContent = mobile ? '* 推定 · 北京时间' : `${cutoff} · 等待从截止算到首笔 · 点开看分批`
  moreButton('more', rows.length, count, rows.some(r=>!r.interval)?'条':'期', expanded)
}


const paths = {
  total: 'M3 6h16v14H3z M3 6l12-3v3 M20 11h-6v4h6z',
  mine: 'M12 3v12m-5-5 5 5 5-5 M4 15v5h16v-5',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M12 7v5l4 2',
  next: 'M4 5h16v15H4z M4 10h16 M8 3v4 M16 3v4 M9 15h6'
}

function metric(icon, label, value, note, tone = '', dialog = '') {
  const tag = dialog ? 'button' : 'div'
  const action = dialog === 'locate' ? 'data-locate' : dialog ? 'data-dialog="' + dialog + '"' : ''
  return `<${tag} class="metric" ${action}>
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
  const totalNote = mine.length ? mine.length + ' 笔 · 到账时 ' + receiptEstimate(mine) : '暂无到账'
  const unitChange = prev ? (g.unit / prev.unit - 1) * 100 : null
  const change = prev ? `较上轮 ${unitChange>=0?'+':''}${unitChange.toFixed(1)}%` : '首次记录'
  const seen = latest ? '+' + amt(latest) : stale ? '待同步' : run < 7200 ? '等待核对' : '未见到账'
  const estimateNow = estimate(d.rounds, d.rounds.length - 1)
  const delta = estimateNow ? estimateNow.at - d.ts : 0
  const eta = stale ? '估算暂停' : estimateNow ? dt(estimateNow.at) : '样本不足'
  const etaNote = stale ? '等待链上同步' : !estimateNow ? '等待下一轮' : (delta < 0 ? '已超出 ' : '约剩 ') + spanTime(Math.abs(delta))
  const ageTone = stale ? 'muted' : run >= 172800 ? 'red' : run >= 129600 ? 'amber' : ''
  put('stats',
    (personal ? metric('total', '我的累计到账', amount(total), totalNote, 'green', 'ledger') :
      metric('total', '最近一轮发放', g.count + '<em>笔</em>', g.people + ' 个地址', 'green')) +
    (personal ? metric('mine', badge(g.number) + '本轮到账', seen, receiptNote(g), latest ? 'green' : '', latest ? 'locate' : '') :
      metric('mine', badge(g.number) + '本轮单笔中位数', amount(g.unit), change)) +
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
  put('compare', personal ? head(['收款地址', '本轮到账', '累计到账', '上次到账', '持有量']) + `<tbody>${rows}</tbody>` :
    '<tbody><tr><td class="empty">只看全网 · 运行 <code>python3 app.py --setup</code> 可添加地址。</td></tr></tbody>')
  put('prices', `<span>SN107 ≈ <b>${usd(px)}</b></span><span>TAO ≈ ${usd(now-d.taoTime<900?d.tao:null)}</span><span>本轮始于 ${dt(g.start)}</span>`)
  if (personal) renderLedger(d)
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
    chart += '<rect x="' + (X - w * .29) + '" width="' + w * .58 + '" y="' + Y(h) + '" height="' + (107 - Y(h)) + '" rx="3" fill="' + (h >= 48 ? '#d8a057' : i === gap.length - 1 ? '#16694f' : '#95bdac') + '"><title>' + '第 ' + d.rounds.at(i - gap.length).number + ' 轮 · ' + dt(d.rounds.at(i - gap.length).start) + ' · ' + dur(x) + '</title></rect><text font-size="10" fill="#4e5e55" text-anchor="middle" x="' + X + '" y="' + (Y(h) - 4) + '">' + Math.round(h) + '</text>'
  })
  put('plot', chart + '<text x="30" y="123" font-size="11" fill="#666">' + date(d.rounds.at(-gap.length).start) + '</text><text x="446" y="123" text-anchor="end" font-size="11" fill="#666">' + date(g.start) + '</text></svg>')
  $('chartText').textContent = '近 ' + gap.length + ' 次 · 小时'
}

function render(d) {
  index = buildIndex(d, nowSeconds())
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


function renderLedger(d) {
  const open = new Set([...$('ledgerRows').querySelectorAll('details[open]')].map(x => x.dataset.tx))
  const rows = [...d.history].reverse().map(x => {
    const r = index.byReceipt.get(x)
    const label = x.known ? rangeLabel(r?.interval, narrow.matches) : '来源待核'
    const period = r?.interval ? `推定奖励期　${dt(r.interval.start)} 至 ${dt(r.interval.end)}<br>` : ''
    return `<details class="item" data-tx="${safe(x.id)}" ${open.has(x.id)?'open':''}>
      <summary>
        <span>${date(x.ts)}<small>${time(x.ts, 8)}</small></span>
        <span>${badge(x.roundNo)} 地址 ${x.wallet}<small>${label}</small></span>
        <span class="arrow green"><b>+${amt(x.amount)}</b><small>当时 ${receiptEstimate([x])}</small></span>
      </summary>
      <div class="info">${period}到账数量　${amt(x.amount)} SN107<br>${receiptUnit(x)}　合计 ${receiptEstimate([x])}<br>
        链上交易　${copy(x.block + '-' + x.ex, x.block + '-' + x.ex)}<br>
        区块哈希　${copy(x.hash, x.hash.slice(0, 11) + '…' + x.hash.slice(-8))}<br>
        收款地址　${copy(d.addresses[x.wallet - 1], short(d.addresses[x.wallet - 1]))}<br>
        Finney · StakeAdded 与 StakeTransferred 已匹配</div>
    </details>`
  })
  put('ledgerRows', rows.join('') || '<div class="empty">暂未查到转入</div>')
}


function renderAlerts(d, now) {
  $('status').className = 'control dot ' + (!d.bark.enabled ? 'muted' : d.bark.pending || !d.bark.heartbeat || now - d.bark.heartbeat > 150 ? 'amber' : 'green')
  $('status').textContent = !d.bark.enabled ? 'Bark 未开启' : d.bark.pending ? 'Bark 待发送' : !d.bark.heartbeat ? 'Bark 待同步' : now - d.bark.heartbeat > 150 ? 'Bark 检查延迟' : 'Bark 已开启'
  put('noticeLog', d.bark.log.map(x => '<div>' + dt(x.ts) + '　' + safe(noticeTitle(x.title)) + ' · 服务已接收</div>').join('') || '暂无记录')
  put('method', '<h3>统计方法</h3><div>已知发放地址　' + copy(d.source, short(d.source)) + '</div><div>自 ' + dt(d.firstTime) + ' 起按已知发放地址的成功 SN107 转账统计。相邻两笔间隔满 2 小时划为新一轮。一个链上交易编号算一批，笔数按实际转账事件统计。耗时是同轮首末笔的时间差，距上轮按两轮首笔计算。历史预计时间只用该轮及以前最近 7 次间隔的中位数回算，首次记录无预测。多档金额按实际笔数计算中位数。</div><div>奖励期按人数和金额推定。下次计数重置为北京时间 ' + dt(d.reset) + '。到账估值按每笔链上记录的 TAO 等值，乘以到账前一秒的币安 TAO/USDT 收盘价。持有量按现价折算。合计先按原始数值相加，再保留最多两位小数。</div>')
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
    '<br>单笔分布　' + g.bands.map(([v, c]) => amt(v) + ' × ' + c + ' 笔').join('，') + (g.bandCount > 8 ? ' 等' : '') +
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
    if (k && beijingDay(p.ts) !== beijingDay(b[k-1].ts)) h += '<div class="batchmine">' + date(p.ts) + '</div>'
    const label = p.bands.length === 1 ? amt(p.bands[0][0]) : p.bands.length + ' 档'
    h += '<div class="batchrow ' + (mine ? 'mybatch' : '') + '" title="区块交易 ' + p.block + '-' + p.ex + '"><span>' + (p.position || k + 1) + '</span><span>' + time(p.ts, 8) + '</span><span class="' + (p.gap >= 300 ? 'amber' : '') + '">' + (p.gap == null ? '首批' : spanTime(p.gap)) + '</span><span>' + p.count + '</span><span>' + label + '</span></div>'
    if (mine || p.bands.length > 1) h += '<div class="batchmine">' + p.mine.map((v, j) => v ? '地址 ' + (j + 1) + ' 收到 +' + amt(v) + ' · ' + p.block + '-' + p.ex : '').filter(Boolean).join('　') + (p.bands.length > 1 ? '<div>' + p.bands.map(([v, c]) => amt(v) + ' × ' + c + ' 笔').join('　') + '</div>' : '') + '</div>'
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
  const amount = amt(g.unit) + `<small>${g.bandCount===1?'同额':g.bandCount+' 档'}</small>`
  return [period, interval, duration, `${g.count} / ${g.people}`, D.addresses.length ?
    (mine ? myAmount(D.history.filter(x => x.known && x.roundNo === g.number), false) : dash) : amount
  ]
}

function trackDetails(g, i) {
  const periods = (index.byRound.get(g.number) || []).map(r => rangeLabel(r.interval))
  const note = periods.length ? '<div>推定奖励期　' + periods.join('、') + '</div>' : ''
  return note + `<div class="myLine">${mineLines(g)}</div><div>单笔中位 ${amt(g.unit)} SN107 · ${g.bandCount===1?'每笔同额':g.bandCount+' 档金额'}</div>` + batchView(g, i)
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
  $('mineOnly').hidden = mode !== 'daily' || !personal
  $('mineOnly').setAttribute('aria-pressed', String(onlyMine))
  $('mineOnly').textContent = onlyMine ? '查看全部' : '只看我的'
  const status = $('officialStatus')
  $('brief').hidden = mode === 'daily'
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
    values[0] = badge(g.number) + values[0]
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
  if (b.hasAttribute('data-locate')) return focusDeposit()
  if (b.id === 'mineOnly') {
    onlyMine = !onlyMine
    detail = null
    expanded = false
    return renderTrack()
  }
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
    onlyMine = false;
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
