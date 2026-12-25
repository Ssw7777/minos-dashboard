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
  mode = 'rounds',
  expanded = false,
  allHistory = false,
  detail = null,
  busy = false,
  tipTimer, offset = 0

function quote(d, now) {
  return now - d.alphaTime < 600 && now - d.taoTime < 900 ? d.alpha / 1e9 * d.tao : null
}
let showOfficial = false,
  officialDay = null

function renderOfficial(d, now) {
  const rows = d.official || [],
    fresh = rows[0],
    valid = fresh?.updated && now - fresh.updated < 900
  const timeText = valid && !fresh.failed ? '更新 ' + time(fresh.updated, 8) : fresh?.updated ? '上次成功 ' + dt(fresh.updated) : '数据待更新'
  $('officialStatus').textContent = timeText
  $('officialStatus').className = valid && !fresh.failed ? 'sub' : 'sub amber'
  const count = 4
  $('officialMore').hidden = rows.length <= count
  $('officialMore').textContent = showOfficial ? '收起' : '查看全部 ' + rows.length + ' 天'
  $('officialMore').setAttribute('aria-expanded', String(showOfficial))
  if (!rows.length) {
    put('officialTable', '<tbody><tr><td>暂无官方汇总，个人到账仍按链上记录更新</td></tr></tbody>');
    return
  }
  const px = quote(d, now)
  let table = '<thead><tr><th>奖励日</th><th>达标地址</th><th>已发</th><th>待发</th><th>预计每份</th><th>进度</th></tr></thead><tbody>'
  for (const [i, r] of rows.slice(0, showOfficial ? rows.length : count).entries()) {
    const day = safe(r.day),
      isOpen = officialDay === r.day,
      valid = !!r.updated
    const bad = !valid || r.failed || now - r.updated > (i <= 2 ? 900 : (i < 7 || r.unpaid ? 7800 : 100800))
    const odd = valid && r.qualified !== r.paid + r.unpaid
    const state = !valid ? '待同步' : bad ? '更新延迟' : r.open ? '统计中' : odd ? '有差异' : !r.qualified ? '无地址' : r.unpaid === 0 ? '已发完' : !r.paid ? '未发' : '发放中'
    const tone = bad || odd ? 'amber' : r.open ? 'muted' : r.unpaid ? 'amber' : r.qualified ? 'green' : 'muted'
    const price = valid && r.estimate != null ? amt(r.estimate, 5) : dash
    table += '<tr class="offrow' + (isOpen ? ' selected' : '') + '" data-offday="' + day + '"><td><button aria-expanded="' + isOpen + '" aria-label="' + day + ' 奖励明细">' + day.slice(5).replace('-', '/') + '</button></td><td>' + (valid ? r.qualified : dash) + '</td><td class="' + (r.paid ? 'green' : '') + '">' + (valid ? r.paid : dash) + '</td><td>' + (valid ? r.unpaid : dash) + '</td><td>' + price + '</td><td class="' + tone + '">' + state + '</td></tr>'
    if (!isOpen) continue
    let extra = '<div class="row"><b>' + day + ' 美东奖励日</b><a href="https://app.theminos.ai/v1/payouts/summary?date=' + encodeURIComponent(r.day) + '" target="_blank" rel="noopener noreferrer">官方原始数据 ↗</a></div>'
    if (d.demo) extra = '<b>' + day + ' · 示例数据</b>'
    if (valid) {
      extra += '<p>每日最低 ' + r.minimum + ' 个有效积分 · 达标地址 ' + r.qualified + ' 个 + 未绑地址 ' + r.missing + ' 个 = 共 ' + r.shares + ' 份</p>'
      if (r.pool != null) extra += '<p>预计奖池 ' + raw(r.pool) + ' SN107</p>'
      if (r.estimate != null) extra += '<p>预计每份 <b>' + raw(r.estimate) + ' SN107</b>' + (px == null ? '' : ' · 按现价约 ' + usd(px * r.estimate / 1e9)) + '</p>'
      else extra += '<p>' + (r.open ? '当天还在计数，官方暂未估算每份奖励。' : '官方暂无每份估算。') + '</p>'
      if (odd) extra += '<p class="amber">官方已发与待发之和与达标地址数不一致，保留原值。</p>'
      extra += '<p>最近成功同步于北京时间 ' + precise(r.updated) + '。' + (bad ? '当前显示上次记录。' : '') + '</p>'
    } else extra += '<p>本日汇总暂不可用，等待自动重试。</p>'
    extra += '<p>每日矿工编号无法对应钱包。个人达标请在 Mac 客户端核对，实际转入见「我的到账明细」。</p>'
    table += '<tr class="offdetail"><td colspan="6">' + extra + '</td></tr>'
  }
  put('officialTable', table + '</tbody>')
}
$('officialTable').addEventListener('click', e => {
  const row = e.target.closest('tr[data-offday]')
  if (!row || !D) return
  officialDay = officialDay === row.dataset.offday ? null : row.dataset.offday
  renderOfficial(D, Math.floor((Date.now() + offset) / 1000))
})
$('officialMore').addEventListener('click', () => {
  if (!D) return
  showOfficial = !showOfficial;
  officialDay = null
  renderOfficial(D, Math.floor((Date.now() + offset) / 1000))
})


function render(d) {
  const now = Math.floor((Date.now() + offset) / 1000),
    lag = now - d.ts,
    stale = lag > 180,
    bal = now - d.balanceTime < 300
  const personal = d.addresses.length > 0,
    waiting = !d.rounds?.length
  $('banner').hidden = !d.demo
  $('banner').textContent = d.demo ? '离线演示 · 以下均为虚构数据，不代表链上到账或官方奖励。' : ''
  $('panels').hidden = false
  $('panels').classList.toggle('waiting', waiting)
  if (waiting) {
    $('sync').textContent = d.ts ? '等待发放' : '首次同步'
    $('problem').textContent = d.status || '暂无可识别的发放轮次。'
    $('stats').hidden = true
    put('forecast', '链上回查期间可先查看官方记录。同步完成后自动显示轮次、间隔和个人到账。')
    put('compare', '<tbody><tr><td class="empty">' + (personal ? '已配置 ' + d.addresses.length + ' 个地址，等待同步。' : '运行 python3 app.py --setup 添加公开收款地址') + '</td></tr></tbody>')
    renderOfficial(d, now)
    return
  }
  const g = d.rounds.at(-1),
    prev = d.rounds.at(-2),
    run = d.ts - g.end,
    cycles = d.rounds.slice(1).map(x => x.gap),
    avg = median(cycles.slice(-7))
  const mine = d.history.filter(x => x.known),
    total = sum(mine.map(x => x.amount)),
    px = quote(d, now),
    q = v => px == null ? '—' : usd(v / 1e9 * px)
  const ageClass = stale ? 'muted' : run >= 172800 ? 'red' : run >= 129600 ? 'amber' : ''
  const err = d.status ? [d.status] : []
  if (stale) err.push('确认区块延迟，以下为上次快照，发放判断已暂停。')
  if (personal && !bal) err.push('余额数据延迟。')
  if (d.version !== 602) err.push('链上版本更新，需复核发放解析。')
  if (d.bark.pending) err.push(d.bark.pending + ' 条提醒等待推送。')
  if (d.bark.heartbeat && now - d.bark.heartbeat > 150) err.push('Bark 检查延迟。')
  $('problem').textContent = err.join(' ')
  $('sync').textContent = (stale ? '上次确认 ' : '已确认 ') + time(d.ts, 8)
  $('sync').className = 'dot ' + (stale ? 'red' : 'green')
  $('stats').hidden = $('panels').hidden = false
  const stat = (title, value, note, cls = '') => '<div><span class="label">' + title + '</span><span class="val ' + cls + '">' + value + '</span><small>' + note + '</small></div>'
  put('stats', (personal ? stat('我的累计到账', amt(total) + ' <em>SN107</em>', mine.length + ' 笔 · 按现价约 ' + q(total), 'green') : stat('最近一轮发放', g.count + ' <em>笔</em>', g.people + ' 个地址', 'green')) +
    stat('距最近一笔发放', dur(run), (run >= 259200 ? '超过 72 小时' : run >= 172800 ? dt(g.end + 259200) + ' 满 72 小时' : run >= 129600 ? dt(g.end + 172800) + ' 满 48 小时' : dt(g.end) + ' 末笔'), ageClass) + stat('近 7 次间隔中位数', cycles.length ? hrs(avg) + ' <em>小时</em>' : '—', '按每轮开始时间计算'))
  const addr = d.addresses.map((a, i) => mine.filter(x => x.wallet === i + 1))

  function row(name, fn, c = '') {
    return '<tr class="' + c + '"><th>' + name + '</th>' + addr.map((xs, i) => '<td>' + fn(xs, i) + '</td>').join('') + '</tr>'
  }
  put('compare', '<thead><tr><th>收款地址</th>' + d.addresses.map((a, i) => '<th>地址 ' + (i + 1) + '<small>' + copy(a, short(a)) + '</small></th>').join('') + '</tr></thead><tbody>' +
    row('最近一轮', (_, i) => g.mine[i] ? '<span class="green">+' + amt(g.mine[i]) + '</span>' : (run < 7200 ? '等待核对' : '未见到账')) +
    row('累计到账', xs => amt(sum(xs.map(x => x.amount))), 'em') +
    row('到账次数', xs => xs.length + ' 笔') +
    row('最近到账', xs => xs.length ? dt(xs.at(-1).ts) + '<small>+' + amt(xs.at(-1).amount) + '</small>' : '暂无记录') +
    row('当前持有', (_, i) => bal ? amt(d.balances[i]) + '<small>约 ' + q(d.balances[i]) + '</small>' : dash) + '</tbody>')
  put('prices', '<span>SN107 ≈ ' + usd(px) + '</span><span>TAO ≈ ' + usd(now - d.taoTime < 900 ? d.tao : null) + '</span><span>持有与累计分开统计</span>')
  if (!personal) put('compare', '<tbody><tr><td class="empty">当前只看全网。停止程序后运行 <code>python3 app.py --setup</code> 添加收款地址。</td></tr></tbody>')
  $('ledger').hidden = !personal
  const open = new Set([...$('ledgerRows').querySelectorAll('details[open]')].map(x => x.dataset.tx))
  put('ledgerRows', [...d.history].reverse().slice(0, allHistory ? Infinity : 5).map(x => '<details class="item" data-tx="' + x.id + '" ' + (open.has(x.id) ? 'open' : '') + '><summary><span>' + date(x.ts) + '<small>' + time(x.ts, 8) + '</small></span><span>地址 ' + x.wallet + '<small>' + (x.known ? 'Minos' : '来源待核') + '</small></span><span class="arrow green"><b>+' + amt(x.amount) + '</b><small>现价约 ' + q(x.amount) + '</small></span></summary>' +
    '<div class="info">到账数量　' + raw(x.amount) + ' SN107<br>链上交易　' + copy(x.block + '-' + x.ex, x.block + '-' + x.ex) + '<br>区块哈希　' + copy(x.hash, x.hash.slice(0, 11) + '…' + x.hash.slice(-8)) + '<br>收款地址　' + copy(d.addresses[x.wallet - 1], short(d.addresses[x.wallet - 1])) + '<br>Finney · StakeAdded 与 StakeTransferred 已匹配</div></details>').join('') || '<div class="empty">尚未查到转入</div>')
  $('older').hidden = d.history.length <= 5;
  $('older').textContent = allHistory ? '收起' : '展开全部到账'
  const today = d.daily[0], y = d.daily[1]
  const daily = x => !x ? '暂无数据' : x.count ? '<b>' + x.count + '</b> 笔' + (!personal ? '' : ' · 我的 ' + (sum(x.mine) ? '<b class="green">+' + amt(sum(x.mine)) + '</b>' : '未见到账')) : '未见发放'
  const delta = prev ? (g.unit / prev.unit - 1) * 100 : 0
  put('brief', '<p>今天 ' + daily(today) + '　昨天 ' + daily(y) + '</p><p>最近一轮 <b>' + dt(g.start) + ' – ' + (date(g.start) === date(g.end) ? time(g.end) : dt(g.end)) + '</b> · ' + g.batches.length + ' 批 · ' + g.people + ' 个地址</p>' +
    '<p>单笔中位数 <b>' + amt(g.unit) + '</b> SN107' + (prev ? '　较上轮 <b class="' + (delta < 0 ? 'red' : 'green') + '">' + (delta >= 0 ? '+' : '') + delta.toFixed(1) + '%</b>' : '') + '</p>')
  renderOfficial(d, now)
  nextPanel(d, stale)
  renderTrack()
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
  put('timing', '<span>近 ' + cycles.length + ' 次中位数 ' + hrs(median(cycles)) + ' 小时</span><span>最长 ' + hrs(Math.max(...cycles)) + ' 小时</span>')
  if (!cycles.length) {
    put('timing', '等待下一轮');
    put('plot', '')
  }
  $('status').className = 'dot ' + (!d.bark.enabled ? 'muted' : d.bark.pending || !d.bark.heartbeat || now - d.bark.heartbeat > 150 ? 'amber' : 'green')
  $('status').textContent = !d.bark.enabled ? 'Bark 未开启' : d.bark.pending ? 'Bark 待发送' : !d.bark.heartbeat ? 'Bark 待同步' : now - d.bark.heartbeat > 150 ? 'Bark 检查延迟' : 'Bark 已开启'
  put('noticeLog', d.bark.log.map(x => '<div>' + dt(x.ts) + '　' + safe(x.title) + ' · 服务已接收</div>').join('') || '暂无记录')
  put('method', '<div>已知发放地址　' + copy(d.source, short(d.source)) + '</div><div>自 ' + dt(d.firstTime) + ' 起按已知发放地址的成功 SN107 转账统计。相邻两笔间隔满 2 小时划为新一轮。一个链上交易编号算一批，笔数按实际转账事件统计。耗时是同轮首末笔的时间差，距上轮按两轮首笔计算。历史预计时间只用该轮及以前最近 7 次间隔的中位数回算，首次记录无预测。多档金额按实际笔数计算中位数。按天使用北京时间，区分未见发放与查询中断。</div><div>到账时间无法确定对应的任务日或达标时间。按美东零点估算，下次计数重置为北京时间 ' + dt(d.reset) + '。价格按链上 SN107/TAO 与币安 TAO/USDT 折算，不含滑点和费用。</div>')
  put('foot', '<span>官方奖励日按美东时间 · 其余时间均为北京时间 · 每 40 秒查链</span><span>Finney #' + d.block + ' · ' + dt(d.ts) + ':' + time(d.ts, 8).slice(-2) + '</span>')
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
    put('forecast', '历史间隔不足，暂无法预计下轮。');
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
  const progress = Math.min(100, 100 * elapsed / (e.at - g.start))
  put('forecast', '<div class="forecastTop"><b>预计下轮首笔　' + precise(e.at) + '</b><strong class="' + (stale ? 'muted' : over ? 'amber' : 'green') + '">' + diffLabel + '</strong></div>' +
    '<div class="progressLine"><i style="width:' + progress + '%;background:' + (stale ? '#afb4b1' : over ? '#d49c52' : '#449876') + '"></i></div>' +
    '<div class="sub">上轮开始 ' + dt(g.start) + ' · 已过 ' + spanTime(elapsed) + ' · 按近 ' + e.n + ' 次发放间隔中位数推算，非官方排期</div>' +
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
    '</div><div class="batchlist"><div class="batchtitle"><span>批次</span><span>到账时间</span><span>距前批</span><span>笔数</span><span>单笔数量</span></div>'
  b.forEach((p, k) => {
    const mine = sum(p.mine)
    const label = p.bands.length === 1 ? amt(p.bands[0][0], 5) : p.bands.length + ' 档'
    h += '<div class="batchrow ' + (mine ? 'mybatch' : '') + '" title="区块交易 ' + p.block + '-' + p.ex + '"><span>' + (k + 1) + '</span><span>' + time(p.ts, 8) + '</span><span class="' + (p.gap >= 300 ? 'amber' : '') + '">' + (p.gap == null ? '首批' : spanTime(p.gap)) + '</span><span>' + p.count + '</span><span>' + label + '</span></div>'
    if (mine || p.bands.length > 1) h += '<div class="batchmine">' + p.mine.map((v, j) => v ? '地址 ' + (j + 1) + ' 收到 +' + raw(v) + ' · ' + p.block + '-' + p.ex : '').filter(Boolean).join('　') + (p.bands.length > 1 ? '<div>' + p.bands.map(([v, c]) => raw(v) + ' × ' + c + ' 笔').join('　') + '</div>' : '') + '</div>'
  })
  return h + '</div>'
}

function renderTrack() {
  const rounds = mode === 'rounds',
    data = rounds ? [...D.rounds].reverse() : D.daily
  document.querySelectorAll('[data-mode]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === mode)))
  $('track').className = rounds ? 'rounds' : 'daily'
  put('roundMetrics', rounds ? roundMetrics(D) : '')
  const heads = rounds ? ['发放时间', '耗时', '距上轮', '笔数 / 地址', '单笔中位'] : ['日期', '总量', '笔数 / 地址', '末笔', '我的']
  let html = '<thead><tr>' + heads.map(s => '<th>' + s + '</th>').join('') + '</tr></thead><tbody>'
  data.slice(0, expanded ? Infinity : 9).forEach((g, i) => {
    const n = sum(g.mine),
      open = i === detail
    let cells = []
    if (rounds) {
      const timeLabel = time(g.start) + '–' + (date(g.start) === date(g.end) ? '' : '次日') + time(g.end)
      cells = ['<b>' + date(g.start) + '</b><small>' + timeLabel + '</small>',
        '<b>' + spanTime(g.duration) + '</b><small>' + g.batches.length + ' 批' + (D.ts - g.end < 7200 ? ' · 观察中' : '') + '</small>',
        g.gap ? '<span class="' + (g.gap >= 172800 ? 'amber' : '') + '">' + hrs(g.gap) + 'h</span>' : dash,
        g.count + ' / ' + g.people, amt(g.unit, 4) + '<small>' + (g.bandCount === 1 ? '同额' : g.bandCount + ' 档') + '</small>'
      ]
    } else {
      cells = [g.day.slice(5).replace('-', '/'), g.count ? amt(g.total, 2) : dash, g.count ? g.count + ' / ' + g.people : dash, g.end ? time(g.end) : dash, n ? '<span class="green">' + g.mine.map((v, j) => v ? '地址 ' + (j + 1) : '').filter(Boolean).join('<br>') + '</span>' : dash]
    }
    html += '<tr class="roundrow ' + (n ? 'found ' : '') + (open ? 'picked' : '') + '" ' + (g.count ? 'data-open="' + i + '"' : '') + '>' + cells.map((c, k) => '<td>' + (k === 0 && g.count ? '<button data-idx="' + i + '" aria-expanded="' + open + '" title="查看发放明细">' + c + '</button>' : c) + '</td>').join('') + '</tr>'
    if (rounds) {
      const j = D.rounds.length - i - 1,
        e = estimate(D.rounds, j),
        next = D.rounds[j + 1]
      let note = e ? '预计下轮 ' + dt(e.at) : '首次记录 · 暂无预测'
      if (next) {
        note += '　实际 ' + dt(next.start)
        if (e) {
          const dif = next.start - e.at;
          note += '　' + (Math.abs(dif) < 60 ? '相差不到 1 分' : (dif > 0 ? '晚 ' : '早 ') + spanTime(Math.abs(dif)))
        }
      } else if (e) {
        note += '　' + (D.ts > e.at ? '已超出 ' + spanTime(D.ts - e.at) : '预计还需 ' + spanTime(e.at - D.ts))
      }
      html += '<tr class="estimrow ' + (n ? 'found' : '') + '" data-open="' + i + '"><td colspan="5">' + (n ? '<div class="myLine">' + mineLines(g) + '</div>' : '') + '<div class="prediction">' + note + '</div></td></tr>'
    }
    if (open && g.count) html += '<tr class="moreline"><td colspan="5">' + (rounds ? batchView(g, i) : dt(g.start) + ' 至 ' + dt(g.end) + ' · 发放 ' + amt(g.total) + ' SN107' + g.mine.map((v, j) => '<br>地址 ' + (j + 1) + '　' + amt(v)).join('')) + '</td></tr>'
  })
  put('track', html + '</tbody>')
  $('more').textContent = expanded ? '收起记录' : '展开全部 ' + data.length + (rounds ? ' 轮' : ' 天') + '　·　点日期查明细'
  $('more').hidden = data.length <= 9
}


function tip(text) {
  clearTimeout(tipTimer);
  $('tip').textContent = text;
  tipTimer = setTimeout(() => $('tip').textContent = '', 2200)
}
document.addEventListener('click', async e => {
  const line = e.target.closest('tr[data-open]')
  if (line) {
    const i = Number(line.dataset.open);
    detail = detail === i ? null : i;
    renderTrack();
    return
  }
  const b = e.target.closest('button');
  if (!b) return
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
  if (b.id === 'older') {
    allHistory = !allHistory;
    render(D)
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
    if (D && (D.rounds?.at(-1)?.first !== data.rounds?.at(-1)?.first || D.daily?.[0]?.day !== data.daily?.[0]?.day)) detail = null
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
