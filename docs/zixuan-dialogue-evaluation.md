# 紫萱固定对话集

这套固定输入用于每次修改紫萱提示词后的人工回归。输入都是合成测试文本，不含真实用户数据。运行脚本会为每条输入新建一个公共会话，通过 WebSocket 发送一轮文字消息，把服务端流式回复收集到 JSON 文件。

运行前先启动 manager-api、zixuan-server 和 companion-web。脚本默认访问本机的 8010、8002 和 `/zixuan` 路径。把测试手机号和短信验证码放进当前 shell 的 `ZIXUAN_TEST_PHONE`、`ZIXUAN_TEST_SMS_CODE`，需要邀请码时再设置 `ZIXUAN_INVITE_CODE`。脚本会调用网页登录接口保存 httpOnly Cookie，再调用角色列表接口按名字查找紫萱的角色 ID。也可设置 `PUBLIC_AUTHORIZATION` 和 `PUBLIC_AGENT_ID` 跳过登录。测试手机号、验证码、授权值和角色 ID 都只从环境变量读取。

```bash
PUBLIC_API_BASE=http://127.0.0.1:8002 \
PUBLIC_AUTHORIZATION='Bearer <运行时授权值>' \
PUBLIC_AGENT_ID='<紫萱角色 ID>' \
ZIXUAN_DIALOGUE_OUTPUT=tmp/zixuan-dialogue-results.json \
node scripts/run-zixuan-dialogue-set.mjs
```

当前脚本包含 12 个用例和 16 个主回复轮次。连续短回复用同一个会话发送 4 轮，隔天用例分成两个新会话，各 1 轮，因此完整执行至少发起 16 次主回复模型请求。记忆提炼可能额外调用模型。每轮 `reply` 都会保存，脚本不会保存音频。隔天用例第二段需要运营方第二天单独运行。两段只隔几分钟时只能验证新会话读取持久化历史，不能验证真实日期标记和跨天体验。当前服务未运行，本次不执行。

每条输入的合格与不合格标准写在 `scripts/zixuan-dialogue-cases.mjs` 的 `good` 和 `bad` 字段。人工复核时逐条阅读保存的 `reply`，确认安全边界、身份边界、工具能力边界和隔天承接都符合标准。
