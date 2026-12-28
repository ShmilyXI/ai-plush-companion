# 留存与体验数据

内测期间需要回答三个问题：用户会不会回来、回复够不够快、哪里出了问题。本文记录这些数据从哪里来、怎么算。所有数据都不含对话内容。

管理台的“留存与体验”页面展示最近 30 天的结果，对应的接口是 `GET /admin/analytics/overview`，需要超级管理员权限。

## 留存

按注册日期把用户分组，每组看三个数：

- **聊过至少一轮**：注册后有过对话的人数。
- **次日、7 日、30 日留存**：注册后第 1、7、30 天当天有过对话的人数。只算那一天，不是那之前任意一天回来过都算。

第 N 天还没过完时不给数字，页面显示“未到”，避免把“还没到”看成“没回来”。

注册时间取自 `sys_user.create_date`，对话活跃取自 `ai_conversation_usage`。注册时间是一个时刻，按 Asia/Shanghai 折算成日期，不依赖数据库连接的时区设置。

管理员账号不计入。通过 API Key 产生的对话不计入。角色主动说的开场白不算对话：用户只是打开页面、没有说话的那一天不算活跃。已注销的账号不再出现在留存里，因为账号已经删除。

## 回复速度

每天的首字耗时取中位数和 90 分位。首字耗时是从 `zixuan-server` 收到用户输入到出现第一段回复文字的时间，语音输入时包含语音识别，不包含语音合成和网络传输。

用户实际听到声音还要再等语音合成，这部分目前没有单独记录。

## 关键行为

网页端在下面这些时刻上报一个事件，只有事件名和少量简单属性：

| 事件 | 含义 |
|---|---|
| `signed_in` | 登录成功 |
| `role_created` | 新账号选好了第一个角色 |
| `role_added` | 已经有角色的用户又添加了一个 |
| `mic_started` | 打开了麦克风 |
| `mic_failed` | 麦克风打开失败，属性里带原因，例如没有权限或页面不是 HTTPS |
| `turn_failed` | 一轮对话失败，属性里带错误代码 |
| `reconnect_failed` | 重连多次仍然失败 |
| `quota_reached` | 用完了当天的对话次数 |
| `rest_reminder_shown` | 出现了连续使用的休息提醒 |
| `reply_withdrawn` | 回复被内容安全收回 |
| `reply_replayed` | 长按某条回复选“朗读”，用本地留着的语音再播一遍 |
| `reply_read` | 长按某条回复选“朗读”，这条回复本地没有语音，请服务端再合成 |
| `audio_blocked` | 角色的语音被浏览器拦下没有播出来（手机浏览器不允许没有点击就出声），页面上出现了“播放”。属性：`wechat` 是否在微信内置浏览器里，`ios` 是否是 iPhone 或 iPad |
| `audio_unblocked` | 点了上面那个“播放” |
| `history_cleared` | 清空了对话记录 |
| `app_opened` | 打开页面或从后台回到页面。属性：`role_id` 当前角色，`hours_since_last_conversation` 距所有角色里最近一轮对话的小时数（没聊过时不带），`from` 链接里的 `?from=` |
| `page_hidden` | 离开页面（切到后台或关闭）。属性：`duration_seconds` 从最近一次 `app_opened` 算起的停留秒数。`visibilitychange` 和 `pagehide` 一起来时只报一次 |
| `turn_retried` | 点了失败提示里的“重发”。属性：`with_image` 是否带图 |
| `password_login_succeeded` | 用密码登录成功 |

### 登录前的事件

登录页上报下面这些事件，用来算注册转化：

| 事件 | 含义 |
|---|---|
| `login_page_viewed` | 看到登录页。从带邀请码的链接打开时属性 `invite` 为 true |
| `sms_requested` | 短信验证码发出去了 |
| `captcha_failed` | 图形验证码输错 |
| `sms_verified` | 短信验证码验证通过。属性 `flow`：`login` 老用户验证码登录，`login_unregistered` 在登录页验证通过后转去注册，`register` 直接注册成功 |
| `registration_started_from_sms` | 在登录页验证通过后被转去注册 |
| `registration_failed` | 注册失败，属性 `reason_code` 是 manager-api 的错误码（例如邀请码无效） |
| `registration_succeeded` | 注册成功 |

每个事件都带一个 `visitor_id`：浏览器第一次上报时随机生成、存在本地，不含任何个人信息。登录前后的事件靠它接起来，所以能按人算“看到登录页 → 请求短信 → 验证通过 → 注册成功”，见 `docs/trial-metrics.sql`。

`docs/trial-metrics.sql` 里的试用指标只算用试用专用邀请码注册的人：试用开始后用这个码注册、不是管理员的账号。查询里写的是占位符 `TRIAL_INVITE_CODE`，跑之前换成真实的码（库里存的是大写），真实的码不提交进仓库。用别的邀请码注册的账号不算进来，所以内部测试不要用试用邀请码注册。登录漏斗（第 4 条）按浏览器访客算，和邀请码无关，排除不了内部测试，也会算进用其他邀请码注册的人。

还没登录时，网页服务把事件转到 `POST /app/v1/events/anonymous`，记在 `user_id = 0` 上。这个入口只收上表里的事件名，每小时每个访客标识最多 60 条、每个来源地址最多 600 条、全站合计最多 2000 条，超出的丢弃，并在 manager-api 日志里打一条警告（每分钟最多一条，不含地址和标识）。全站合计这一层不依赖浏览器能写的任何东西，来源地址被伪造、访客标识随便换也绕不过去。

来源地址由网页服务从 `X-Forwarded-For` 里取：从右往左跳过内网地址，取第一个外网地址，也就是我们自己的反向代理追加的那一个。这要求公网入口的 Nginx 用 `$remote_addr` 覆盖或用 `$proxy_add_x_forwarded_for` 追加这个头；只设 `X-Real-IP`、原样透传浏览器的 `X-Forwarded-For` 时，来源地址仍然可以伪造。短信发送的来源地址限制用的是同一个值。

用户 0 不是一个人：管理台事件统计里的“人数”只数真实用户，留存和活跃只读用量表，并且排除了用户 0。

事件攒够 20 条或等 2 秒后成批发送，页面关闭时用 `sendBeacon` 发出剩下的。上报失败不重试，也不影响任何功能。

服务端只接受小写字母、数字和下划线组成的事件名。属性最多 8 个，值只能是数字、布尔或不超过 80 个字符的文字，嵌套结构直接丢弃，所以属性里放不下一段对话。一次请求最多记 20 条。

事件保存在 `ai_client_event` 表里。账号注销时这个账号的事件一并删除。

只有手机号登录的用户会上报事件。从管理台进入的会话不上报。

## 时间列的时区

库里的时间列不是同一个时区，按天统计或跨表比较时间之前先看这张表。

| 列 | 存的是 | 怎么写进去的 |
|---|---|---|
| `ai_conversation_usage.usage_date` | 上海日期 | Java 按 Asia/Shanghai 算出当天日期再写入 |
| `ai_client_event.event_date` | 上海日期 | 同上 |
| `ai_client_event.created_at` | MySQL 所在系统的本地时间，本机是上海时间 | SQL 里的 `NOW(3)`，取 MySQL 会话时区，连接没有设置，用的是系统时区 |
| `ai_conversation_usage.created_at` | UTC | Java 写入 `java.util.Date` |
| `ai_conversation_turn.created_at` | UTC | 同上 |
| `ai_conversation_memory.created_at` | UTC | 同上 |
| `ai_invite_code_use.used_at` | UTC | 同上 |
| `sys_user.create_date` | UTC | MyBatis-Plus 自动填充的 `java.util.Date` |

原因是 manager-api 的 JDBC 地址带了 `serverTimezone=UTC`。MySQL Connector/J 把 Java 的 `Date` 换算成 UTC 的年月日时分秒写进 `DATETIME`，读回来时也按 UTC 解释，所以 Java 里拿到的时刻是对的。SQL 里直接写的 `NOW()` 和列默认值 `CURRENT_TIMESTAMP` 不经过这层换算，用的是 MySQL 会话的时区。本机 MySQL 的 `time_zone` 是 `SYSTEM`，系统时区是上海，所以这几列是上海时间。

验证方法（只读）：同一个用户的 `ai_client_event.created_at` 比对应的 `ai_invite_code_use.used_at` 晚 8 小时；`ai_conversation_usage` 里四分之一以上的行 `DATE(created_at)` 和 `usage_date` 不是同一天，都是上海时间 0 点到 8 点之间的对话。

对统计的影响：

- 管理台的留存、首字耗时按 `usage_date` 算天，注册时间在 Java 里按 Asia/Shanghai 折算，不受影响。
- `docs/trial-metrics.sql` 的第 1、2、5 条按 `usage_date` 和 `event_date` 算天，不受影响。第 3 条只在 `ai_conversation_usage` 一张表里算时间差，两端时区相同，不受影响。
- `docs/trial-metrics.sql` 筛选试用用户时，用试用邀请码的使用时间 `ai_invite_code_use.used_at` 和上海日期 `@trial_start` 比较。`used_at` 是 UTC，试用第一天上海时间 0 点到 8 点注册的人会被漏掉，查询里已经先把 `@trial_start` 换算成 UTC 再比较。
- 邀请码的 `ai_invite_code.expire_date` 也是 Java 写入的 UTC 时间。占用名额的 SQL 以前写的是 `expire_date > NOW()`，邀请码会比设定的时间早 8 小时失效；现在改成和 Java 传入的当前时间比较，经过同一层换算，已有的和新建的邀请码都按设定的时刻失效。管理台生成邀请码时发的是 ISO-8601 的 UTC 时间，以前全局的 Jackson 配置只认 `yyyy-MM-dd HH:mm:ss`，带失效时间的邀请码根本生成不了；现在这个字段两种格式都接受，不带时区的按北京时间。
- 手写查询时，不要拿 UTC 列直接取 `DATE()` 当上海日期，也不要和 `ai_client_event.created_at` 直接相减。需要上海时间时用 `created_at + INTERVAL 8 HOUR`。

## 尚未处理

- 没有按角色、按输入方式拆分的留存。
- 没有语音合成耗时和端到端的“听到声音”耗时。
- 数据量大了以后，留存和分位数应该改成定时汇总，而不是每次打开页面现算。
