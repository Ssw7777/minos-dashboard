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
  if (r.inferred) return '链上已收款 ' + r.match.paid + ' 个地址，官方已记录 ' + r.paid + ' 个。'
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
  const title = `<div class="row"><b>第 ${r.number} 轮</b>${link}</div><p>${dt(start)} 至 ${dt(end)} 截止</p>`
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
  if (!interval) return '等待归期'
  const a = date(interval.start), b = date(interval.end)
  return a + '–' + (short && a.slice(0,2) === b.slice(0,2) ? b.slice(3) : b)
}

function buildIndex(d, now) {
  const rows = timelineRows(d, now)
  const byReceipt = new Map(), byRound = new Map()
  const byDay = new Map(rows.map(r => [r.day, r]))
  const byEvent = new Map()
  const key = (b, wallet, unit) => [b.block, b.ex, wallet, unit].join('/')
  for (const r of rows) {
    r.id = r.interval.day
    r.receipts = []
    if (!r.match) continue
    for (const n of r.match.numbers || []) {
      if (!byRound.has(n)) byRound.set(n, [])
      byRound.get(n).push(r)
    }
    for (const b of r.match.batches) {
      b.mine.forEach((v, j) => {
        if (v) byEvent.set(key(b, j + 1, r.match.unit), r)
      })
    }
  }
  // Only the calendar creates rows. Unmatched payments stay in the ledger.
  for (const x of d.history || []) {
    if (!x.known) continue
    const r = byDay.get(x.rewardDay) || byEvent.get(key(x, x.wallet, x.amount))
    if (!r) continue
    r.receipts.push(x)
    byReceipt.set(x, r)
  }
  return {rows, byReceipt, byRound}
}

function waveDays(g) {
  return [...(index.byRound.get(g.number) || [])].reverse()
}

function dayNames(rows) {
  const ids = rows.map(r => r.number)
  return ids.length ? `第 ${ids.join('、')} 轮` : ''
}

function receiptNote(g) {
  const mine = waveDays(g).filter(r => r.receipts.some(x => x.roundNo === g.number))
  const count = g.mine.filter(Boolean).length
  const title = mine.length > 3 ? `${mine.length} 轮合发` : dayNames(mine)
  return [title, `${count}/${D.addresses.length} 地址`].filter(Boolean).join(' · ')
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




function focusDeposit() {
  const latest = index.rows.find(r => r.receipts.length)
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
    const number = r.rewardNo || 1 + Math.round((Date.parse(r.day)-Date.UTC(2026,10,29))/86400000)
    const maxAge = i <= 2 ? 900 : i < 7 || r.unpaid ? 7800 : 100800
    const delayed = !r.updated || r.failed || now - r.updated > maxAge
    const m = data.matches?.[r.day]
    // Price and eligibility revisions never clear a confirmed transfer.
    const match = m && m.start >= interval.end && (!m.rewardNo || m.rewardNo === number) ? m : null
    const inferred = match && (match.provisional || match.paid !== r.paid || !r.updated)
    return {...r, interval, number, delayed, match, inferred}
  }).sort((a,b) => b.number - a.number)
}

function chainDetail(r) {
  const m = r.match
  if (!m) {
    if (r.interval.end > nowSeconds()) return `<b>今天的奖励</b><p>${dt(r.interval.end)} 截止，达标人数还会变化。</p>`
    if (r.paid) return `<b>官方已记录 ${r.paid} 个地址</b><p>等待链上明细同步。</p>`
    return '<b>等待发放</b><p>发到这一轮时，时间和金额会自动填到这里。</p>'
  }
  const basis = m.basis === 'pool' ? `按奖池和单笔金额反推为 ${m.implied} 份。` :
    m.basis === 'rounded' ? '金额按两位小数吻合。' : '单笔金额与官方估算一致。'
  const keep = document.querySelector(`.batches[open][data-id="${r.id}"]`)
  const reason = r.inferred ?
    `到账已确认。第 ${r.number} 轮按发放顺序推定，等待官方数据核对。` :
    '收款地址数与官方已发放数一致。' + basis
  const more = m.waves > 1 ? ` · 分 ${m.waves} 次发放` : ''
  return `<b>链上记录</b><p>首笔 ${precise(m.start)}　末笔 ${precise(m.end)}</p>
    <p>${m.count ?? m.paid} 笔 · 每笔 ${amt(m.unit)} SN107 · 历时 ${spanTime(m.end-m.start)}${more}</p>
    ${receiptList(r.receipts)}<p class="sub">${reason}</p>
    <details class="batches" data-id="${r.id}" ${keep?'open':''}>
      <summary>查看 ${m.batches.length} 批明细</summary>${batchList(m.batches)}</details>`
}

function timelineRow(r, ctx) {
  const {mobile, personal, now, px, demo, columns} = ctx
  const {end, day} = r.interval
  const m = r.match, open = detail === day
  const ongoing = now < end
  const label = rangeLabel(r.interval, mobile)
  const paid = m ? m.paid : r.updated ? r.paid : null
  const pending = !m && !ongoing && !paid
  const state = m ? 'done' : ongoing ? 'today' : paid ? 'syncing' : 'queued'
  const status = ongoing ? '统计中' : paid ? '同步中' : r.delayed ? '待更新' : '待发放'
  const first = m ? (mobile ? `${date(m.start)}<small>${time(m.start)}</small>` : dt(m.start)) :
    `<span class="stateLabel"><i></i>${status}</span>`
  const span = m ? m.start - end : Math.max(0,now-end)
  const elapsed = mobile ? Math.floor(span/3600)+'时'+String(Math.floor(span/60)%60).padStart(2,'0')+'分' : spanTime(span)
  const wait = m ? elapsed : pending ? `<span class="muted">${mobile?'':'已等 '}${elapsed}</span>` : dash
  const td = (v, cls = '') => `<td class="${cls}">${v}</td>`
  let cells = td(badge(r.number),'ordinal')
  cells += td(expandButton(label, open), 'dayLabel')
  if (personal) cells += td(myAmount(r.receipts), 'received')
  cells += td(first + (r.inferred ? '<span class="inferred" title="到账已确认，归期按发放顺序推定">按序</span>' : ''), 'firstPay')
  cells += td(wait)
  if (!mobile) cells += td(r.updated ? r.qualified : dash)
  cells += td(paid == null ? dash : paid, paid ? 'paid' : 'quiet')
  if (!mobile || !personal) cells += td(m ? amt(m.unit) : dash)
  const line = `<tr class="dayrow ${state} ${r.receipts.length?'found':''} ${open?'picked':''}" data-open="${day}" data-day="${r.number}">${cells}</tr>`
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
  const boundaries = new Set(shown.flatMap(x => [time(x.interval.start),time(x.interval.end)]))
  const cutoff = boundaries.size === 1 ? `每日 ${[...boundaries][0]} 截止` : '点开看起止时间'
  const columns = ['轮次','奖励期']
  if (personal) columns.push(mobile || innerWidth <= 940 ? '我的到账' : '我的到账 · 当时估值')
  columns.push(...(mobile ? ['首笔','等待'] : ['发放首笔','等待时长','达标地址']))
  columns.push('已发放')
  if (!mobile || !personal) columns.push('实发每份')
  const ctx = {mobile, personal, now, px:quote(d,now), demo:d.demo, columns}
  const body = shown.map(r => timelineRow(r,ctx)).join('')
  const empty = mine ? '暂时没有可归期的到账，逐笔记录见到账明细。' : '等待奖励数据同步'
  $('track').classList.toggle('personal', personal)
  put('track', head(columns) + `<tbody>${body||'<tr><td colspan="'+columns.length+'">'+empty+'</td></tr>'}</tbody>`)
  const inferred = shown.some(r => r.inferred)
  $('trackHint').textContent = mobile ? (inferred?'按序推定 · 北京时间':'北京时间 · '+cutoff) :
    `${cutoff} · ${inferred?'「按序」表示轮次按发放顺序推定':'等待从截止算到首笔'} · 点行看明细`
  moreButton('more', rows.length, count, '期', expanded)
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
    <span class="val ${tone}">${value}</span><small>${note}</small>${icon==='total'?$('alpine').innerHTML:''}</${tag}>`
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
  const change = prev ? `较上次 ${unitChange>=0?'+':''}${unitChange.toFixed(1)}%` : '首次记录'
  const seen = latest ? '+' + amount(latest) : stale ? '待同步' : run < 7200 ? '等待核对' : '未见到账'
  const estimateNow = estimate(d.rounds, d.rounds.length - 1)
  const delta = estimateNow ? estimateNow.at - d.ts : 0
  const eta = stale ? '估算暂停' : estimateNow ? dt(estimateNow.at) : '样本不足'
  const etaNote = stale ? '等待链上同步' : !estimateNow ? '等待下次' : (delta < 0 ? '已超出 ' : '约剩 ') + spanTime(Math.abs(delta))
  const ageTone = stale ? 'muted' : run >= 172800 ? 'red' : run >= 129600 ? 'amber' : ''
  put('stats',
    (personal ? metric('total', '我的累计到账', amount(total), totalNote, 'green', 'ledger') :
      metric('total', '最近一次发放', g.count + '<em>笔</em>', g.people + ' 个地址', 'green')) +
    (personal ? metric('mine', latest ? '最近到账' : '本次到账', seen, receiptNote(g), latest ? 'green' : '', latest ? 'locate' : '') :
      metric('mine', '最近单笔中位数', amount(g.unit), change)) +
    metric('clock', '距上次全网发放', stale ? '数据延迟' : dur(run), dt(g.end) + ' 末笔', ageTone) +
    metric('next', '预计下次首笔', eta, etaNote, !stale && delta < 0 ? 'amber' : '', 'forecast'))
  const txText = (day, label) => label + (!day ? '暂无记录' : day.count ? ` <b>${day.count}</b> 笔` : ' 0 笔')
  put('brief', `<span>${txText(d.daily[0],'今天')} · ${txText(d.daily[1],'昨天')}</span><span>单笔中位 <b>${amt(g.unit)}</b> ${prev?`<span class="${unitChange<0?'amber':'green'}">${unitChange>=0?'+':''}${unitChange.toFixed(1)}%</span>`:''}</span>`)
  put('timing', cycles.length ? `<span>近 ${Math.min(cycles.length,7)} 次中位 <b>${hrs(median(cycles.slice(-7)))} 小时</b></span><span>最长 <b>${hrs(Math.max(...cycles))} 小时</b></span>` : '等待下次')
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
    return `<tr><td><span class="walletId">地址 ${i+1}</span><small>${copy(address,short(address))}</small></td>
      <td>${current}</td><td>${amt(sum(txs.map(x=>x.amount)))}<small>${txs.length} 笔</small></td>
      <td>${last?`${date(last.ts)}<small>${time(last.ts)}</small>`:dash}</td>
      <td>${bal?amt(d.balances[i]):dash}${bal&&px!=null?'<small>≈ '+money(d.balances[i],px)+'</small>':''}</td></tr>`
  }).join('')
  put('compare', personal ? head(['收款地址', '本次到账', '累计到账', '最近到账', '持有量']) + `<tbody>${rows}</tbody>` :
    '<tbody><tr><td class="empty">只看全网 · 运行 <code>python3 app.py --setup</code> 可添加地址。</td></tr></tbody>')
  put('prices', `<span>SN107 ≈ <b>${usd(px)}</b></span><span>TAO ≈ ${usd(now-d.taoTime<900?d.tao:null)}</span><span>本次始于 ${dt(g.start)}</span>`)
  if (personal) renderLedger(d)
}

function renderChart(d, cycles) {
  if (!cycles.length) {
    put('plot', '<div class="empty">等待第二次发放</div>')
    $('chartText').textContent = ''
    return
  }
  const gap = cycles.slice(-14)
  const ceiling = Math.ceil(Math.max(48, ...gap.map(x => x / 3600)) / 12) * 12
  const Y = x => 107 - 93 * x / ceiling
  const guides = [0,24,48].map(n =>
    `<text x="0" y="${Y(n)+4}" font-size="11" fill="#707571">${n}h</text>
     <path d="M29 ${Y(n)} H448" stroke="${n===48?'#dbac69':'#e8ebe9'}" stroke-dasharray="${n?'4 4':'0'}"/>`).join('')
  const w = 418 / gap.length
  const bars = gap.map((x, i) => {
    const g = d.rounds.at(i-gap.length)
    const related = waveDays(g)
    const label = [dayNames(related),dt(g.start),dur(x)].filter(Boolean).join(' · ')
    const hours = x/3600, center = 29 + w * (i + .5)
    const width = Math.min(w * .49, 23)
    const color = hours >= 48 ? '#e9ad61' : i === gap.length-1 ? '#16694f' : '#8cc7b2'
    return `<g role="button" aria-label="查看 ${label}" data-wave="${g.number}" tabindex="0">
      <title>${label}</title>
      <rect x="${center-w/2}" y="0" width="${w}" height="108" fill="transparent"/>
      <rect class="bar" x="${center-width/2}" y="${Y(hours)}" width="${width}" height="${107-Y(hours)}" rx="4" fill="${color}"/>
      <text font-size="10" fill="#4e5e55" text-anchor="middle" x="${center}" y="${Y(hours)-4}">${Math.round(hours)}</text>
    </g>`
  }).join('')
  put('plot', `<svg viewBox="0 0 450 127" role="group" aria-label="最近发放间隔，点柱子查对应奖励">
    ${guides}${bars}
    <text x="30" y="123" font-size="11" fill="#666">${date(d.rounds.at(-gap.length).start)}</text>
    <text x="446" y="123" text-anchor="end" font-size="11" fill="#666">${date(d.rounds.at(-1).start)}</text>
    </svg>`)
  $('chartText').textContent = `近 ${gap.length} 次 · 小时 · 点柱看轮次`
}

function jumpToWave(e) {
  const bar = e.target.closest('[data-wave]')
  if (!bar || e.type === 'keydown' && !['Enter',' '].includes(e.key)) return
  e.preventDefault()
  const number = Number(bar.dataset.wave)
  const rows = index.byRound.get(number) || []
  const target = rows.at(-1)
  onlyMine = false
  mode = target ? 'daily' : 'rounds'
  detail = target ? target.id : D.rounds.length-1-D.rounds.findIndex(g=>g.number===number)
  expanded = (target ? index.rows.indexOf(target) : detail) >= rowBudget(!!target)
  renderTrack()
  const selected = $('track').querySelector('.picked')
  if (!selected) return
  const first = rows.length > 1 && $('track').querySelector(`[data-day="${rows[0].number}"]`)
  ;(first || selected).scrollIntoView({block:'center'})
  selected.querySelector('button')?.focus({preventScroll:true})
}
$('plot').addEventListener('click', jumpToWave)
$('plot').addEventListener('keydown', jumpToWave)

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
        <span>${badge(r?.number)} 地址 ${x.wallet}<small>${label}</small></span>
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
  put('method', '<h3>统计方法</h3><div>已知发放地址　' + copy(d.source, short(d.source)) + '</div><div>自 ' + dt(d.firstTime) + ' 起按已知发放地址的成功 SN107 转账统计。相邻两笔间隔满 2 小时划为新一次发放。一个链上交易编号算一批，笔数按实际转账事件统计。耗时是同次首末笔的时间差，距上次按两次首笔计算。历史预计时间只用该次及以前最近 7 次间隔的中位数回算，首次记录无预测。多档金额按实际笔数计算中位数。</div><div>每天一轮，按截止顺序归期，再核对人数和金额。下次计数重置为北京时间 ' + dt(d.reset) + '。到账估值按每笔链上记录的 TAO 等值，乘以到账前一秒的币安 TAO/USDT 收盘价。持有量按现价折算。合计先按原始数值相加，再保留最多两位小数。</div>')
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
    put('projection', '历史间隔不足，暂无法预计下次。');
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
  let note = observing ? '本次仍在观察，请留意后续批次。' : ''
  if (!stale && over) {
    if (remain.length >= 3) note += '过去 ' + gaps.length + ' 次里有 ' + remain.length + ' 次等得更久。这些记录的中位数对应 ' + dt(g.start + median(remain)) + '，距当前约 ' + spanTime(median(remain) - elapsed) + '。'
    else if (remain.length) note += '过去 ' + gaps.length + ' 次仅 ' + remain.length + ' 次等得更久。若与历史最长间隔（' + spanTime(longest) + '）相同，会到 ' + dt(g.start + longest) + '，仍可能更晚。'
    else note += '已超过近 ' + gaps.length + ' 次最长间隔 ' + spanTime(longest) + '，暂时难估还要等多久。'
  }
  put('projection', '<div class="forecastTop"><b>预计时间　' + precise(e.at) + '</b>　<strong class="' + (stale ? 'muted' : over ? 'amber' : 'green') + '">' + diffLabel + '</strong></div>' +
    '<div class="sub">上次开始 ' + dt(g.start) + ' · 已过 ' + spanTime(elapsed) + ' · 按近 ' + e.n + ' 次间隔中位数推算，仅供参考</div>' +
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
  const summary = multi === a.length ? '近 ' + a.length + ' 次全部分批' : '近 ' + a.length + ' 次中 ' + multi + ' 次分批'
  return '<div class="ministats">' + [
      ['每次耗时中位数', spanTime(median(a.map(g => g.duration)))],
      ['最常见批量', common[0] + ' 笔'],
      ['批间隔中位数', gaps.length ? spanTime(median(gaps)) : '—']
    ].map(([k, v]) => '<div><small>' + k + '</small><b>' + v + '</b></div>').join('') +
    '</div><div class="miniNote">' + summary + ' · ' + same + ' 次同额，' + (a.length - same) + ' 次有多档金额</div>'
}

function mineLines(g) {
  return g.batches.flatMap((p, k) => p.mine.map((v, j) => v ? '<span>地址 ' + (j + 1) + ' 在第 ' + (k + 1) + ' 批收到 <b>+' + amt(v) + '</b> · ' + (p.ts === g.start ? '首批到账' : '本次开始后 ' + spanTime(p.ts - g.start)) + '</span>' : '').filter(Boolean)).join('')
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
    (g.pause != null ? '<br>距上次末笔 ' + spanTime(g.pause) : '') +
    (gaps.length ? '<br>最长停顿 ' + spanTime(maxGap) + '（第 ' + pos + ' 批到第 ' + (pos + 1) + ' 批）' : '') +
    '<br>单笔分布　' + g.bands.map(([v, c]) => amt(v) + ' × ' + c + ' 笔').join('，') + (g.bandCount > 8 ? ' 等' : '') +
    (g.people < g.count ? '<br>有地址收到多笔，链上无法确定是否为补发。' : '') +
    (e ? '<br>按当时最近 ' + e.n + ' 次间隔推算下次为 ' + precise(e.at) + (e.n < 3 ? '（样本少）' : '') : '<br>此前没有间隔样本，无法估计下次。') +
    (after ? '<br>下次实际开始 ' + precise(after.start) : '') +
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
  const periods = waveDays(g).map(r => '第 '+r.number+' 轮 · '+rangeLabel(r.interval))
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
  const pending = index.rows.filter(r => r.interval.end <= nowSeconds() && !r.match && !r.paid && r.updated)
  $('queueText').hidden = mode !== 'daily' || onlyMine || !pending.length
  $('queueText').textContent = pending.length + ' 轮待发'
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
  const columns = predictions ? ['本次开始', '预计下次', '实际下次', '相差时间'] : ['发放时间', '距上次', '耗时', '笔数 / 地址', personal ? '我的到账' : '单笔中位']
  const count = rowBudget(false)
  const body = rows.slice(0, expanded ? rows.length : count).map((g, i) => {
    const open = i === detail,
      found = sum(g.mine) > 0
    const values = predictions ? estimateRow(g, D.rounds.length - 1 - i) : roundRow(g)
    const ids = waveDays(g).map(r => r.number)
    if (ids.length) values[0] = (narrow.matches ? '<small>第 '+ ids.join('、') +' 轮</small>' : badges(ids)) + values[0]
    const cells = values.map((x, k) => `<td>${!k&&g.count?expandButton(x,open):x}</td>`).join('')
    const line = `<tr class="roundrow ${found?'found':''} ${open?'picked':''}" ${g.count?'data-open="'+i+'"':''}>${cells}</tr>`
    return line + (open && g.count ? `<tr class="moreline"><td colspan="${columns.length}">${trackDetails(g,i)}</td></tr>` : '')
  }).join('')
  put('track', head(columns) + '<tbody>' + body + '</tbody>')
  $('trackHint').textContent = predictions ? '每次只使用当时已有记录' : '点日期查看分批和单笔金额'
  moreButton('more', rows.length, count, '次', expanded)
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
