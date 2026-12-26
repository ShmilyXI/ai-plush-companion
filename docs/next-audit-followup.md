# companion-web 依赖审计说明

升级前（next 16.3.3）`npm audit --omit=dev` 报 4 个 critical、4 个 high，主要是 next 自身的公告。next 升到 16.5.3 之后还剩 3 个 critical、3 个 high：

| 等级 | 包 | 来源 | 处理 |
|---|---|---|---|
| critical | cross-spawn | `@ai-sdk/mcp` 的依赖 | `overrides` 指定 7.1.1 |
| critical | gh-pages（GHSA-8mmm-9v2q-x3f9，原型污染） | `pixi-live2d-display` 0.4.0 把发布用的 gh-pages 4 写进了运行依赖 | `overrides` 指定 6.3.0 |
| critical | pixi-live2d-display | 只因为上面的 gh-pages | 随 gh-pages 一起消除 |
| high | source-map-js | next 自带的 postcss 的依赖 | `overrides` 指定 1.2.2 |
| high | undici | `@ai-sdk/provider-utils` 的依赖 | `overrides` 指定 7.30.1 |
| high | zod（GHSA-mrhx-c7xc-m3w5，校验超大集合时耗尽内存） | `ai`、`@ai-sdk/*` 的 peer 依赖，装的是 4.4.3 | `overrides` 指定 4.6.7，仍在它们声明的 `^4.1.8` 范围内 |

gh-pages 只在 pixi-live2d-display 自己的 `deploy` 脚本里用，库的运行代码不引用它；网页端代码也不引用 `ai`、`@ai-sdk/*` 或 zod（`app`、`components`、`lib` 里没有这些 import）。所以这两项覆盖不改变页面运行时加载的代码，不需要为了 gh-pages 把 pixi-live2d-display 降到 0.3.1。

加上这些 `overrides` 后 `npm audit --omit=dev` 为 0。管理台（companion-console）的 high 不在这次范围内。
