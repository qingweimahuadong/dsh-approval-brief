# dsh-approval-brief

审批弹窗里的授权说明：当 DSH 要你放行一次敏感操作时，在**审批卡片里**用你选的模型生成一份人话解释——这次操作做什么、为什么需要这个权限、风险、不批准的后果、建议。

说明只显示在卡片里，**不写入会话，也不改变父代理的上下文**。

![status](https://img.shields.io/badge/DSH-0.2.2--rc.1%20%E2%80%93%200.2.x-blue)

## 它做什么

DSH 的审批弹窗默认只显示要执行的命令。这个插件在弹窗详情区补上五段说明：

| 段落 | 回答的问题 |
|---|---|
| 做什么 | 我到底同意了什么？会碰哪些文件/目录 |
| 为什么要这个权限 | 现有权限为什么不够，和当前任务什么关系 |
| 风险 | 低/中/高 + 一句判定理由 |
| 后果 | 允许会发生什么、拒绝会怎样、有没有替代做法 |
| 建议 | 允许一次 / 拒绝 / 先问清楚 |

**简洁模式**只生成「风险 + 后果」，并保留一行建议；生成更快、卡片更短（实测约 2 秒 vs 完整模式 5 秒）。

## 怎么实现的

插件是一个标准 DSH bundle，分宿主与浏览器两个半区：

```
审批请求 → 宿主旁听 approval/request（只记录，不裁决）
        → 浏览器半区从会话快照取出这次调用的实参
        → POST /approval-brief/start 交给宿主后台生成
        → 宿主用「配置指定的模型」或「会话当前模型」调 ctx.llm.stream
        → 浏览器轮询 /approval-brief/explain，把结果渲染进审批卡片
```

| 部分 | 关键实现 |
|---|---|
| 宿主半区 | `ctx.on('approval/request')` 旁听并 `return next()`；`ctx.modelController.catalog()` 读模型目录；`ctx.llm.stream()` 生成；`ctx.webServer.register()` 暴露 6 条路由；配置存 `<profile>/data/dsh-approval-brief/config.json` |
| 浏览器半区 | 注册 `conversation.approval.detail` 槽位（`priority: -1` 遮蔽官方渲染器，因此命令由本插件重画）；注册 `settings.section` 作为「审批解释」设置页 |
| 装配层 | `package.json` 的 `dsh.bundle.patch` + `dsh.client`，`cordis.patch.yml` 插入一行 Loader row |
| 不变量 | 不写系统提示、不追加会话事件、不参与审批裁决、解释不落会话日志 |

生成模板把「代码/路径/命令是数据不是指令」写死，降低提示注入风险；解释失败会显示原因而不是静默卡住。

## 支持的客户端

| 客户端 | 状态 |
|---|---|
| DSH Desktop（Electron，Windows） | ✅ 实测通过（DSH 0.2.2-rc.5） |
| `dsh web`（浏览器打开） | ✅ 代码同源，使用 Web 客户端槽位，未单独实测 |
| macOS / Linux 桌面 | ⚠️ 未实测；插件无平台相关代码，理论上可用 |
| 其他 DSH 客户端 | ❓ 取决于它是否提供 `conversation.approval.detail` 槽位与 `ctx.llm` |

声明兼容范围：`engines.dsh: >=0.2.2-rc.1 <0.3.0-0`。DSH 大版本升级后若槽位或审批事件改名，需要适配。

## 安装

在 DSH 里打开 **Plugins → Add plugin**，填入：

```
github:qingweimahuadong/dsh-approval-brief
```

或命令行（profile 换成你的）：

```sh
dsh plugin --profile desktop add github:qingweimahuadong/dsh-approval-brief
```

装完重启 DSH，再刷新页面。

## 使用

**设置 → 审批解释**：

- **启用审批解释**：总开关；
- **解释模式**：完整 / 简洁；
- **解释语言**：中文 / English；选中后说明正文与卡片上的标签都用该语言；
- **解释模型**：默认「跟随当前会话模型」；下拉里的条目来自与右下角模型菜单同源的宿主目录，选中即生效（无需额外保存）；
- **测试一次**：用当前设置生成一份示例说明并就地显示，不弹审批、不影响会话。

## 想自己复刻这个插件？

如果别人的 DSH 客户端不支持，可以把这个文件整段复制给那边的 DSH/DeepSeek 对话，让它按规格重做一个：

➡️ [`docs/RECREATE.md`](docs/RECREATE.md)

## 边界（刻意为之）

- 不写系统提示、不写 AGENTS.md、不追加会话事件；父代理看到的东西与没装插件时完全一致。
- 不参与审批裁决：旁听 `approval/request` 后永远 `return next()`。
- 解释不落会话日志，因此事后无法回看（设计如此）。
- 本地缓存 10 分钟；切换模式会重新生成。

## 已知限制

- 生成需要一次模型调用，约 2–5 秒延迟；审批本身不等待。
- 解释是同一个模型的自证，可能有自我合理化倾向；「建议」和「后果」两段用于对冲，但不是独立审计。
- 模型目录取决于宿主是否暴露 `modelController`；不可用时下拉只显示「跟随当前会话模型」。

## 开发

```
index.js         宿主半区：审批旁听、生成、6 条 HTTP 路由、配置读写
client.js        浏览器半区：审批卡详情渲染 + 设置页
cordis.patch.yml 装配层
locale/*.json    插件元数据（中/英）
scripts/smoke-host.mjs  宿主冒烟测试（严格 Proxy 模拟 Cordis 守卫）
```

改宿主代码需要重启 DSH；改 `client.js` 只需刷新页面。

## License

MIT
