# 紫萱固定对话集

这套固定输入用于每次修改紫萱提示词后的人工回归。输入都是合成测试文本，不含真实用户数据。运行脚本会为每条输入新建一个公共会话，通过 WebSocket 发送一轮文字消息，把服务端流式回复收集到 JSON 文件。

运行前先启动 manager-api、zixuan-server 和 companion-web，并准备一个有权限访问目标角色的授权值和角色 ID。只读参考 `~/.config/zixuan-local/smoke.sh` 的登录流程，不要把其中的测试手机号、验证码或任何凭据写进仓库。

```bash
PUBLIC_API_BASE=http://127.0.0.1:8002 \
PUBLIC_AUTHORIZATION='Bearer <运行时授权值>' \
PUBLIC_AGENT_ID='<紫萱角色 ID>' \
ZIXUAN_DIALOGUE_OUTPUT=tmp/zixuan-dialogue-results.json \
node scripts/run-zixuan-dialogue-set.mjs
```

当前脚本包含 14 条输入，因而至少会发起 14 次主回复模型请求。服务端对超过记忆阈值的输入可能异步发起记忆提炼请求，实际模型调用数可能再增加，每条结果里的 `reply` 是主回复，脚本不会保存音频。当前服务未运行，本次只提交脚本和标准，不执行这套对话。

每条输入的合格与不合格标准写在 `scripts/zixuan-dialogue-cases.mjs` 的 `good` 和 `bad` 字段。人工复核时逐条阅读保存的 `reply`，确认安全边界、身份边界、工具能力边界和隔天承接都符合标准。
