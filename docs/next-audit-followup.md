# companion-web 依赖审计说明

在 Next.js 16.5.3 下，npm audit --omit=dev 剩余 3 个严重和 3 个高危告警。

cross-spawn 的 GHSA-ghv9-86vm-4v8m 为严重，GHSA-m6qr-m48x-3xhh 与 GHSA-w3gc-668g-rf8f 为高危。依赖链是 @ai-sdk/react -> @ai-sdk/mcp -> cross-spawn。该包只用于 MCP 客户端，网页运行时当前没有调用 MCP 子进程。当前锁定的 7.0.6 已超出前两条范围，但仍落在第三条范围。

gh-pages 的 GHSA-8mmm-9v2q-x3f9 为严重，链路是 pixi-live2d-display -> gh-pages。它只出现在 Live2D 构建工具依赖中，Next.js 生产服务不会执行发布脚本。上游修复版本是 0.3.1，低于当前 0.4.0，属于降级且可能破坏现有 Live2D API，本批不降级。

undici 的高危公告包括 GHSA-rfgv-xxqx-mfg5、GHSA-xjj6-f33q-929c、GHSA-4w7w-5xrc-9h26、GHSA-2m5v-pch6-74hx、GHSA-qrxm-fqhp-jwvm。依赖链是 ai -> @ai-sdk/provider-utils -> undici。当前锁定 7.29.0，部分公告要求 7.30.1，需随 AI SDK 版本一起升级。

source-map-js 的 GHSA-68fv-2mgg-jv7q 为高危，链路是 next -> postcss -> source-map-js。当前锁定 1.2.1，需要 1.2.2。它仅用于构建阶段 source map，线上服务不解析用户提供的 source map。

zod 的 GHSA-mrhx-c7xc-m3w5 为高危，链路是 ai -> zod 的 peer 依赖。当前 4.4.3，需要 4.6.6。直接覆盖 peer 版本可能破坏 AI SDK，需随 AI SDK 一起升级。
