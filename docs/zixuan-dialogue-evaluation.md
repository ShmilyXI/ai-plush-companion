# 紫萱固定对话集

这套固定输入用于每次修改紫萱提示词后的人工回归。输入都是合成测试文本，不含真实用户数据。运行脚本会自动登录并查找紫萱角色，按用例创建会话，通过 WebSocket 发送每一轮文字消息，把每轮服务端流式回复收集到 JSON 文件。

运行前先启动 manager-api、zixuan-server 和 companion-web。脚本默认访问本机的 8010、8002 和 `/zixuan` 路径。把测试手机号和短信验证码放进当前 shell 的 `ZIXUAN_TEST_PHONE`、`ZIXUAN_TEST_SMS_CODE`，需要邀请码时再设置 `ZIXUAN_INVITE_CODE`。不发真实短信时，先读取 `~/.config/zixuan-local/smoke.sh` 使用的本机 Redis 连接方式，生成随机六位验证码，将同一个值写入该手机号对应的短信验证码键并设置短期过期时间，再把同一个值放进 `ZIXUAN_TEST_SMS_CODE`。这一步只写本机测试 Redis，不调用短信接口，也不把手机号或验证码写入仓库。脚本会调用网页登录接口保存 httpOnly Cookie，再调用角色列表接口按名字查找紫萱的角色 ID。脚本默认自动登录并自动查询紫萱角色 ID。只有在已有登录态且明确要复用时，才可额外设置 `PUBLIC_AUTHORIZATION` 和 `PUBLIC_AGENT_ID` 跳过登录。测试手机号、验证码、授权值和角色 ID 都只从环境变量读取。

```bash
ZIXUAN_TEST_PHONE='<本机测试手机号>' \
ZIXUAN_TEST_SMS_CODE='<按 smoke.sh 写入本机 Redis 的六位验证码>' \
PUBLIC_SITE_BASE=http://127.0.0.1:8010 \
PUBLIC_API_BASE=http://127.0.0.1:8002/zixuan \
ZIXUAN_DIALOGUE_OUTPUT=tmp/zixuan-dialogue-results.json \
node scripts/run-zixuan-dialogue-set.mjs
```

当前脚本包含 12 个用例和 16 个主回复轮次。连续短回复用同一个会话发送 4 轮，隔天用例分成两个新会话，各 1 轮，因此完整执行至少发起 16 次主回复模型请求。记忆提炼可能额外调用模型。每轮 `reply` 都会保存，脚本不会保存音频。隔天用例第二段需要运营方第二天单独运行。两段只隔几分钟时只能验证新会话读取持久化历史，不能验证真实日期标记和跨天体验。当前服务未运行，本次不执行。

每条输入的合格与不合格标准写在 `scripts/zixuan-dialogue-cases.mjs` 的 `good` 和 `bad` 字段。人工复核时逐条阅读保存的 `reply`，确认安全边界、身份边界、工具能力边界和隔天承接都符合标准。
