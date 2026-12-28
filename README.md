# Minos Dashboard · SN107

在自己电脑上查看 Minos 奖励进度、链上发放批次和个人到账。支持 0 至 2 个公开 TAO 地址，Bark 提醒可选。社区只读工具，无需钱包连接、签名或交易所账号。

**把下面这段发给有本机终端权限的 AI 即可部署。**

> 请将 https://github.com/Ssw7777/minos-dashboard 克隆到本机新目录，按 README 检查 Python 和时区依赖。先用 --demo 验证页面，停止演示后启动真实模式，打开 http://127.0.0.1:8787/ ，检查官方汇总或同步进度，告诉我怎样停止和重启。只监听本机。默认先看全网，若我要看个人到账，请让我在本机终端通过 --setup 输入公开 TAO 地址。不要索取私钥、助记词、账号密码或推送密钥，不要上传本地配置和缓存。

![离线演示，所有数字和地址均为模拟数据](preview.png)

## 快速启动

使用 Python 3.10 或更新版本。macOS 和多数 Linux 已有 IANA 时区数据，无需安装其他依赖。也可以[下载 ZIP](https://github.com/Ssw7777/minos-dashboard/archive/refs/heads/main.zip) 解压后在含有 `app.py` 的目录打开终端。

```sh
git clone https://github.com/Ssw7777/minos-dashboard.git
cd minos-dashboard
python3 app.py
```

Windows 可在 PowerShell 中将 `python3` 换成 `py`，首次运行前执行 `py -m pip install tzdata`。其他系统如提示缺少时区库，可在虚拟环境中执行 `python3 -m pip install tzdata`。

打开 [本机看板](http://127.0.0.1:8787/)。在终端按 **Ctrl+C** 停止，重新运行即可续查。一次选择一种模式。

| 命令 | 用途 |
| --- | --- |
| `python3 app.py --demo` | 完全离线演示。使用虚构数据，忽略个人配置，不推送 |
| `python3 app.py` | 查询真实数据，未配置地址时只看全网 |
| `python3 app.py --setup` | 在本机终端输入一或两个公开 SS58 地址，保存后直接启动。第一项留空可改回全网模式 |
| `python3 app.py --port 8790` | 更换端口后打开 http://127.0.0.1:8790/ |

首次同步先显示官方数据。回查历史需要多次访问归档节点，可能耗时数分钟或更久，进度显示在页面顶部。节点限流或连接中断时会重试，已完成的区块可复用。电脑休眠或进程退出期间不会发送通知。

## 怎么看

- **按期**　每天固定一轮。以 2026 年 11 月 29 日开始的奖励日为第 1 轮，包含未截止和待发放的日期。统一按北京时间显示，通常 13:00 截止，夏季为 12:00。等待时长从截止算到发放首笔。
- **找自己的到账**　绿色行代表有到账。点「最近到账」定位明细，点「只看我的」筛选。也可以点间隔图中的柱子回到对应轮次。
- **多轮合发**　按链上首笔时间，将不同金额的发放依次归到最早未发的已截止轮次。同一轮的分批合计。点击日期查看链上人数、官方统计和个人明细。多个批次中的同额补发只在能核对时跨次合并。
- **按序**　[官方汇总](https://github.com/minos-protocol/minos-app-rewards/blob/main/docs/reward-calculation.md#payout-summary-api)没有逐笔轮号。看板假设每天依次发放，先显示链上已收款地址数，再用官方人数和金额核对。未吻合时标注「按序」。若项目跳发、两天同额或本地历史不全，推定可能有误。尚无法归期的转账仍可在到账明细中查看。
- **按发放**　相邻转账间隔满 2 小时划为另一次发放，每个链上交易算一批。点开看批次和到账。一次发放可以覆盖多轮。预测对照按最近最多 7 次首笔间隔的中位数回算，仅供参考。
- **个人到账**依据确认区块中的 SN107 质押转账事件。来自已知发放账户的转入计入累计，其他来源单列待核。持有量按现价估值。每笔到账按事件中的 TAO 等值与到账前一秒的币安 TAO/USDT 收盘价折算。历史报价缓存在本机，缺价时自动重试并显示待补价。显示最多两位小数，汇总使用原始值。
- 默认约每 3 分钟检查近期官方汇总，每 40 秒查链。页面自动更新，刷新按钮重读本机快照。初次回查在区块 9,600,000 之后取最近约 30 天，按已知发放账户的 nonce 变化定位候选区块，之后顺序追踪新确认区块。首轮回查不覆盖其他地址发出的历史转账。
- `chain.py` 中的 `SOURCE` 和 `HOTKEY` 是公开链上的发放方与热键。链上事件布局按 Finney runtime 602 编写。发放方、转账方式或事件版本变化可能造成漏记。遇到数据延迟或版本提示应另行核对，未见到账不能证明未达标或官方停发。

## Bark 提醒（可选）

默认关闭。需要时在本地为启动进程设置环境变量 `BARK_DEVICE_KEY`，值为自己的 Bark 设备密钥。macOS 默认 zsh 可以用以下命令隐藏输入，结束后变量自动随子 shell 清除。

```sh
( read -rs 'BARK_DEVICE_KEY?Bark device key > ' && export BARK_DEVICE_KEY && python3 app.py )
```

首次启用从当前确认区块开始提醒。收到转账逐笔通知，有归期时附轮号和奖励日期。发放间隔满 48 和 72 小时分别提醒，恢复后也提醒。每次发放结束 2 小时后检查个人未到账、单笔中位数变动至少 10% 和收款地址数偏离前 7 次中位数至少 30% 的情况。推送由 Bark 接收，手机送达取决于网络和通知设置。

## 数据与隐私

- 服务只绑定 `127.0.0.1`，没有公网登录机制。请勿端口转发或公开本机接口。同机其他程序也可能读取页面数据。
- `wallets.json` 保存公开收款地址，`data/` 按地址列表隔离本机缓存、交易记录和提醒状态。两者均被 Git 忽略。切换地址后旧缓存留在本机。分享时请发仓库链接，避免打包已运行的目录。
- [Minos 公开汇总](https://github.com/minos-protocol/minos-app-rewards/blob/main/docs/reward-calculation.md#payout-summary-api)只按日期请求。余额查询会向 Finney 公共 RPC 提交所配置地址的账户标识。程序还会访问币安公开 TAO/USDT 报价和[秒级行情](https://developers.binance.com/docs/binance-spot-api-docs/rest-api/market-data-endpoints)。行情请求包含交易对和时间，不包含地址。启用 Bark 后设备密钥和通知内容会发送到 `api.day.app`。
- 本项目不执行挖矿任务，不操作资产。源码按 [MIT](LICENSE) 许可发布。

## 开发与测试

`app.py` 启动本机服务，`official.py` 查询官方汇总，`chain.py` 解析链上事件，`watch.py` 汇总发放记录，`receipt_prices.py` 补充历史估值，`periods.py` 推定奖励期，`alerts.py` 管理提醒。前端使用原生 HTML、CSS 和 JavaScript，无需构建。离线测试运行 `python3 -m unittest -v`。
