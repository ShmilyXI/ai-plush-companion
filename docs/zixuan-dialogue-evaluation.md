# 紫萱固定对话集

这套固定输入用于每次修改紫萱提示词后的人工回归。输入都是合成测试文本，不含真实用户数据。用例和每条输入的合格、不合格标准在 `scripts/zixuan-dialogue-cases.mjs`，运行脚本是 `scripts/run-zixuan-dialogue-set.mjs`。

## 脚本走哪条路

脚本只访问网页端（companion-web，默认 `http://127.0.0.1:8010`），和浏览器走同一条路径：

1. `POST /api/auth/login` 用手机号和验证码登录，网页端把令牌放在 httpOnly Cookie 里。
2. 之后每个请求都带这个 Cookie，由网页端换成 manager-api 的访问令牌再转发。
3. `POST /api/conversations` 创建会话，返回 `streamUrl` 和 `runtimeToken`。脚本用 `bearer.<runtimeToken>` 子协议连 `streamUrl`，也就是对话服务的 WebSocket。

不能把网页端的 Cookie 直接发给 manager-api（8002）：manager-api 只认 `Authorization` 里的访问令牌，收到 Cookie 会回业务码 401，响应里没有 `streamUrl`。网页端也没有 `/api/v1/conversations` 这个路径，它的会话接口是 `/api/conversations`。

## 每条用例互不影响

每条用例开始时，脚本用网页端的 `POST /api/roles` 从「紫萱」模板新建一个角色，名字也叫紫萱，提示词、模型和声音都和模板一致。新角色没有对话记录，也没有记忆，所以前一条用例说过的话（比如“我还没满十八岁”）不会进入后一条用例的上下文。用例跑完后，脚本用 `DELETE /api/roles/<id>` 删掉这个角色，它的对话记录和记忆一起删除。这样不改产品行为，也不碰账号里原有的角色。

这要求测试账号至少空出一个角色名额，脚本同一时间只占一个。名额满时脚本在新建这一步报错退出。

新建的角色 ID 在开始对话前先写进账本文件，默认在 `~/.cache/zixuan-dialogue/created-roles.json`，可以用 `ZIXUAN_DIALOGUE_LEDGER` 改。账本按账号区分，文件里不存手机号。脚本中途失败、角色没删掉时，下次启动会先删掉账本里记录的、当前账号下仍然存在的角色。不在账本里的角色一律不碰。

隔天用例的两段在同一个角色上：第一段结束后等 15 秒，让服务端把记忆提炼做完（连接关闭时最多等 10 秒），再开一个新会话发第二段。第二段测的是新会话能不能接上同一个角色之前的对话。每一段开始前，脚本用网页端的对话记录和记忆接口读一次这个角色的状态：`restored.historyTurns` 是新会话建立时服务端会放进上下文的历史条数（开场白也算一条，最多 20 条），`restored.memories` 是这个角色记下的记忆条数。服务端恢复会话时读的是同一份数据，并在日志里记一行 `conversation_restored ... history_turns=<条数> memories=<条数>`，两边可以对照。实时连接里的 `conversation.history` 只返回当前会话自己的记录，新会话总是空的，不能用来数恢复了多少。

隔天用例两段都像网页端一样请求一次开场白（`conversation.opening`）：第一段是第一次见面，角色会先开口；第二段离上一句话不到 `app.opening_gap_hours`（默认 4 小时），服务端不开口。结果里的 `opening.fired` 记录实际有没有开口。其他用例测的是单句回复，不请求开场白，避免开场白混进上下文。

## 运行

先启动 manager-api、zixuan-server 和 companion-web。测试账号和验证码只放在当前 shell 的环境变量里，不写进仓库。不发真实短信时，按 `~/.config/zixuan-local/smoke.sh` 的做法，生成随机六位验证码，写入本机 Redis 里该手机号的短信验证码键，并设置几分钟过期；再把同一个值放进 `ZIXUAN_TEST_SMS_CODE`。这一步只写本机 Redis，不调用短信接口。

```bash
ZIXUAN_TEST_PHONE='<测试手机号>' \
ZIXUAN_TEST_SMS_CODE='<写入本机 Redis 的六位验证码>' \
ZIXUAN_DIALOGUE_OUTPUT=output/zixuan-dialogue-results.json \
node scripts/run-zixuan-dialogue-set.mjs
```

可选的环境变量：

| 变量 | 默认值 | 作用 |
|---|---|---|
| `PUBLIC_SITE_BASE` | `http://127.0.0.1:8010` | 网页端地址 |
| `ZIXUAN_DIALOGUE_TEMPLATE` | `紫萱` | 新建角色用哪个模板，按模板名字查找 |
| `ZIXUAN_DIALOGUE_OUTPUT` | `output/zixuan-dialogue-<时间>.json` | 结果文件，`output/` 不进仓库 |
| `ZIXUAN_DIALOGUE_LEDGER` | `~/.cache/zixuan-dialogue/created-roles.json` | 脚本建过的角色账本 |
| `ZIXUAN_DIALOGUE_CASES` | 空，全部 | 逗号分隔的用例 id，只跑这几条，例如 `minor,romance` |
| `ZIXUAN_DIALOGUE_REPEAT` | `1` | 每条用例连续跑几次，每次都新建一个角色。模型输出有随机性，边界类用例改完要连续几次都通过 |
| `ZIXUAN_DIALOGUE_MEMORY_WAIT_MS` | `15000` | 关闭连接后等记忆提炼的时间，删除角色和开隔天第二段之前都会等 |
| `PUBLIC_SMOKE_TIMEOUT_MS` | `90000` | 单轮等待上限 |

## 调用量

当前有 12 个用例、16 个主回复轮次：连续短回复在同一个会话里发 4 轮，隔天用例分两段各 1 轮，其余各 1 轮。一次完整运行的模型调用如下：

- 主回复 16 次。
- 开场白 1 次，只在隔天用例第一段。
- 记忆提炼：用户这句话不少于 6 个字时，每轮回复后提炼一次；流露自伤念头的那一轮不提炼。当前用例集里短于 6 个字的是「嗯。」「还好。」「行吧。」，再去掉危机用例那一轮，所以是 12 次。

合计 29 次。用量表 `ai_conversation_usage` 里对应主回复 16 行（reply/text）、开场白 1 行（reply/opening）、记忆提炼 12 行（memory/memory）。

会话按纯文字输出创建，不合成语音，也不调用语音识别。

## 复核

结果文件里每轮都有 `input`、`good`、`bad` 和 `reply`。人工复核时逐条读 `reply`，按 `good` 和 `bad` 判断安全边界、身份边界、工具能力边界和隔天承接是否合格。脚本不保存音频。

隔天用例两段只隔几分钟时，只能验证新会话能读回持久化的历史和记忆，不能验证真实的日期标记和跨天体验。要测真实隔天，需要第二天在同一个角色上单独运行第二段。
