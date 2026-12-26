# companion-web 依赖审计说明

原始审计为 3 个 critical 和 3 个 high。critical 包是 cross-spawn、gh-pages、pixi-live2d-display。high 包是 source-map-js、undici、zod。

本次在 package.json overrides 中指定 cross-spawn 7.1.1、undici 7.30.1、source-map-js 1.2.2，vitest、tsc、next build 全部通过，审计降为 2 critical 和 1 high。剩余 critical 是 gh-pages 和 pixi-live2d-display，它们来自 pixi-live2d-display 自带的 gh-pages 4.0.0。剩余 high 是 zod 4.4.3 的 peer 依赖。gh-pages 修复需要把 pixi-live2d-display 降到 0.3.1，可能破坏当前 Live2D API，因此未降级。zod 需要随 AI SDK 一起升级，直接覆盖 peer 版本风险较高。

source-map-js、undici、cross-spawn 的 overrides 已验证可用，新的 audit 数字为 2 critical、1 high。
