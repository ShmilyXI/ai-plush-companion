# 角色的记忆

网页对话里，角色会记住关于用户的事，下次聊天还记得。本文记录它是怎么记、怎么用、用户怎么管，以及它的局限。

## 以前的情况

在这之前，网页端的角色用的记忆设置是“无记忆”（`Memory_nomem`）。角色能接上之前的话，靠的只是每次对话开始时取回来的最近若干轮对话记录，更早的内容它不知道。

现有的几种记忆实现（`mem_local_short`、`mem0ai`、`tencentdb` 等）是为实体设备设计的，按设备的地址找配置和存储位置，管理接口也是按设备划分的，网页对话接不上。所以这里另做了一套简单的。

## 怎么记

每一轮对话说完、已经记进对话记录之后，对话服务在后台多调用一次大模型，把用户刚说的话交给它，让它挑出以后还用得上的事实，写成一句句简短的话，例如“用户养了一只叫年糕的猫”。

- 这一步在后台进行，不影响回复和语音的速度。
- 用户这句话太短（不到 6 个字）或者只有标点时不提炼，省一次模型调用。
- 值得记的有三类：稳定的个人信息（称呼、身边的人和宠物、工作、喜好）、正在经历或计划的事、明确说过的愿望和顾虑。正在经历的事连日期一起记，例如“用户12月3日工作上出了差错，加班到很晚，很烦躁”；用户说“下周三”这类相对时间时记成“12月3日说下周三……”，不让模型自己换算。为此提炼时会告诉模型今天是几月几日星期几。
- 不记寒暄附和、没有具体事情的情绪（“突然有点烦”）、只和眼下有关的小细节、用户问角色的问题和一次性的小请求、用户对角色本身的要求和感情（想让角色做恋人、只要角色陪着）、只是接着聊已经记得的事而没有新信息的话、猜测，也不记证件号和密码这类信息。情绪是某件具体的事引起的，记那件事。这只是对模型的要求，不是保证。
- 识别到自伤风险的那一轮不提炼（见 `docs/content-safety.md`）。自伤念头是敏感的心理健康信息，也是当下的状态，交给这一轮的回应和求助信息，不写进用户在“它记得的事”里能看到的长期记忆。对话记录照常保存，下一轮照常提炼。
- 以前的提示词把“正在经历的事”列为值得记，又说“一时的情绪、只和眼下这句话有关的细节”不记，“今天项目出了岔子，我忙到很晚，心里特别烦”被判成了空，隔天只能靠最近 20 轮对话记录接上。固定的提炼输入在 `zixuan-server/tests/fixtures/memory_extraction_cases.json`（值得记 7 条、不该记 8 条，都是合成句子，其中一条带着“已经记得的事”），改提炼提示词前后用 `zixuan-server/scripts/check_memory_extraction.py` 对真实模型各跑一遍做对比，每条一次模型调用。
- 已经记得的事不重复记：对话服务先比对一遍，manager-api 保存时再比对一遍，比对时不看空白和标点。
- 模型的输出格式不对、保存失败时什么都不记，对话照常进行，但会留一行日志（见下文）。
- 提炼用单独的模型实例，不会把主回复记下的 token 用量覆盖掉。

记下的事存在 manager-api 的 `ai_conversation_memory` 表里，按“用户 + 角色”保存。每条最长 200 个字，每个角色最多 60 条，记满后丢掉最早的。

只有登录用户的对话有记忆，和对话记录是同一个开关（运行时配置里的 `historyThread`）。用 API Key 接入的第三方背后是很多不同的终端用户，他们的事不能记在一起，所以不记。角色的设备记忆配置（例如 `Memory_nomem`）和 `chat_history_conf` 不影响这套记忆。运行时配置里的 `memoryEnabled` 只有明确为 `false` 时才停止提炼，缺省是开的，留给以后的“关闭记忆”开关用。

提炼调用的模型用量单独记一行：`ai_conversation_usage.usage_type = 'memory'`（主回复是 `'reply'`）。它计入 token 总量，不算对话轮数、不占每日次数、不算活跃用户，也不参与首字耗时统计。

## 怎么用

对话开始时，对话服务把这个角色记得的事取回来，写在提示词里角色设定的后面、平台安全守则的前面，并要求模型自然地用上、不要逐条复述。同一次对话里新记下的事，下一轮就带上。

同时放进提示词的还有两样：角色自己的名字（用户自建的角色提示词里不一定写了）和用户希望被怎么称呼。

## 用户怎么管

在网页端的角色设置里有一栏“它记得的事”：

- 逐条删除，或者全部忘掉。
- 自己写一条让它记住。
- 这里的改动立刻保存。正在进行的对话不会马上知道，下一次开始对话时生效。

另外两个入口也会清掉记忆：清空和某个角色的对话记录时，这个角色记得的事一起清掉；注销账号时全部删除。

## 怎么确认它在工作

对话服务的日志里每一步都有一行，只有会话编号和数量，不含用户的话和记下的内容：

| 日志 | 含义 |
|---|---|
| `conversation_restored ... history_turns=N memories=M remembers=True` | 新会话接上了几轮历史、几条记忆，这次会不会提炼 |
| `conversation_restore_failed ... kind=history\|memory error_type=...` | 取历史或取记忆失败，两者互不影响 |
| `memory_write_succeeded ... extracted=N added=M` | 提炼出 N 条，manager-api 实际新增 M 条（重复的不算） |
| `memory_extraction_completed ... extracted=0 output=empty` | 模型输出了 `[]`，认为这一轮没什么可记 |
| `memory_extraction_completed ... extracted=0 output=blank` | 模型什么都没输出，要查模型或 provider（比如只在思考里作答） |
| `memory_extraction_completed ... extracted=0 output=known` | 提出来的都已经记得 |
| `memory_extraction_completed ... extracted=0 output=invalid` | 模型输出不是 JSON 数组 |
| `memory_extraction_failed ... stage=llm error_type=...` | 提炼的模型调用失败 |
| `memory_write_failed ... error_type=...` | 写入 manager-api 失败 |
| `memory_extraction_drain_timeout ... pending=N` | 连接关闭时等了 10 秒还没做完，任务留在后台继续 |

## 接口

对话服务用的（需要服务间密钥）：

- `GET /internal/public-conversations/{conversationId}/memories`
- `POST /internal/public-conversations/{conversationId}/memories`，内容是 `{"items": ["…"]}`

登录用户用的：

- `GET /api/v1/conversations/threads/{agentId}/memories`
- `POST /api/v1/conversations/threads/{agentId}/memories`，内容是 `{"content": "…"}`
- `DELETE /api/v1/conversations/threads/{agentId}/memories/{memoryId}`
- `DELETE /api/v1/conversations/threads/{agentId}/memories`

## 局限

- **会记错。** 事实是模型提炼的，可能理解错、记下不重要的事，或者漏掉重要的事。没有评估过提炼的质量。
- **每轮多一次模型调用**，成本会增加，可以按 `usage_type = 'memory'` 的用量行统计。没有做成“攒几轮再提炼”。
- **不会更新旧的事实。** 用户说“我的猫去年走了”，它会新记一条，但不会删掉“用户养了一只猫”。两条都在，由用户自己删。
- **全部带进对话。** 最多 60 条一起放进提示词，没有按话题挑选相关的。
- **明文保存**，和对话记录一样。
- **设备对话不用这套记忆**，仍然用各自配置的记忆实现。同一个角色在设备上和网页上记得的事不相通。
