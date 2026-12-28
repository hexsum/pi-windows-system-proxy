# Windows 系统静态代理事件跟随

[English](README.md)

进程级 Pi 扩展：通过 Windows 事件跟随当前用户的**系统静态代理，无周期轮询**。不修改 Windows 代理设置或系统路由。

**0.2.1：初始公开预览版。** 源码与发布：<https://github.com/hexsum/pi-windows-system-proxy>。startup race 修复已通过隔离回归。可通过 GitHub 或 npm 安装。本预览版不表示已完成所有 Pi/Pi Web 组合的端到端或长稳验证。

## 环境与安装

- Windows，安装 .NET Framework 4.x。原生 helper 使用系统 Framework 编译器构建，不是现代 .NET。
- Node.js >=22.19.0；已在 Node.js 24 上测试。使用扩展需要 Pi 宿主。
- 运行时依赖 `undici` **8.12.4**；`@earendil-works/pi-coding-agent` 为 **optional peer**，由宿主提供，不重复捆绑宿主。

从已验证的 GitHub Release tag 安装（无需发布到 npm registry）：

```text
pi install git:github.com/hexsum/pi-windows-system-proxy@v0.2.1
```

通过 npm 安装：

```text
pi install npm:pi-windows-system-proxy@0.2.1
```

0.2.1 包使用预编译 `dist/index.js`，包含 `bin/ProxyWatch.exe` 和 `native/` 原生源码。`v0.2.1` Git tag 包含已提交的预构建 `dist` 和 `bin`：Pi 的 Git installer 默认执行 `npm install`，不会额外 build。最终用户无需编译器或安装时构建。

### 安装本地 tarball

已确认 Pi 包管理器支持使用 npm 来源语法安装本地 `.tgz`：

```text
pi install "npm:pi-windows-system-proxy@file:/path/to/pi-windows-system-proxy-0.2.1.tgz"
```

将占位路径替换为本地构建或下载的 tarball 的绝对路径。此方式安装的是**标准 npm 管理副本并完成 Pi 注册**，不是实时引用开发目录，也无需先发布 npm registry。GitHub Release tarball 同样适用。单独执行 `npm install <tarball路径.tgz>` 仅安装 npm 包，不会自行完成 Pi 注册。

登记后应完整重启 Pi 后端（使用 Pi Web 时也应重启其后端）。`pi list` 只能确认登记，不证明已运行的后端已经加载。开发时可用 `pi install <检出目录的绝对路径>`。

## 原理

- 同一进程内多个会话共享一个管理器和原生 helper。
- .NET Framework helper 通过 `RegNotifyChangeKeyValue` 和 `WaitForMultipleObjects` 阻塞等待，监听 `HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings` 及子树；先注册事件再读取快照，相同快照不重复输出。
- Node 在事件后使用**一次性 50 ms debounce**，启动使用**一次性 5 秒超时**，都不是周期轮询。没有周期健康探测或失败后无限自动重启。
- 稳定的 Undici 调度器在配置变化时更新路由与连接池，已有请求尽量排空，不逐包查询注册表。
- 最后一个会话正常结束时，只恢复扩展仍拥有的调度器/环境变量。reload/new/resume/fork 交接保留进程级租约。父进程退出时 helper 自行退出。
- 正常运行不替换 global `fetch`，通过 Undici 全局调度器桥接。

### Pi Web 集成

扩展在 Pi Web 进程内运行时，通过本地 `/api/http-proxy` 接口同步 Pi Web 自己的**网络代理**配置，而不是再叠加一个独立调度器。开启 Windows 静态代理时，设置页开关会打开并显示代理地址；关闭时设置项也随之关闭。此时不会向 Pi Web 进程注入 `HTTP_PROXY`/`HTTPS_PROXY`，因此设置页显示一致；只为回环/绕过保留 `NO_PROXY`，由 Pi Web 自身对受管理请求应用代理。独立 Pi CLI 模式仍使用插件自己的 Undici 调度器和环境变量同步。

## 支持范围与优先级

支持当前用户静态 HTTP(S) 代理：单地址或完整 HTTP/HTTPS 分别映射；Windows 静态绕过包括 `<local>`、主机/IP 通配符和可选端口。回环始终直连。**不默认绕过所有私网地址。**

**显式配置优先。** 已有 `HTTP_PROXY`、`HTTPS_PROXY`、`ALL_PROXY`（含小写别名）或 Pi `httpProxy` 时，自动管理待命。后续会话带入显式 `httpProxy` 时让出管理；扩展取得所有权后，环境变量被外部修改，会在下一次配置应用前报错而非覆盖。修改显式设置后应重启宿主，由宿主应用自身配置。

静态启用以 `ProxyEnable` 为准，不要求 Connections 中对应位同步更新。50 ms 合并减少跨字段瞬态，但不能将外部多字段写入变成原子事务。

**不支持：** PAC/WPAD、SOCKS-only、含嵌入凭据的代理 URL、不完整 HTTP/HTTPS 映射、按连接配置的 VPN/RAS 代理和 WinHTTP 代理。PAC/WPAD 根据 `DefaultConnectionSettings` flags 判断；flags 不可读且存在 PAC URL 时保守拒绝。这不是 Windows 所有代理机制的完整实现。

## 故障边界：不是全系统断网开关

**0.2.0 已修复 startup race：** 会话启动等待 `manager.ready`；初始化期间到达的请求进入有上限、支持取消的队列，不再仅因调度器仍处于 waiting 就直接报错。已通过 immediate first request、初始化失败、队列上限及取消等隔离回归。

初始化等待期间不会静默直连。启动超时、PAC/WPAD 不支持、配置损坏或 helper 失败时，**受管理调度器中的非回环新请求 fail closed**；回环仍可使用。代理不可达由请求报错，不自动退回直连。

该保证**仅限受管理调度器**：

- 错误后子进程环境可能仍保留上一次成功配置，不保证阻止独立工具。
- 已有 WebSocket/流连接不迁移；已有 MCP 子进程、worker 不会自动得到新环境。
- worker、浏览器、独立 HTTP agent、自定义 fetch、显式第三方 dispatcher、原始 socket 及忽略代理变量的工具不保证覆盖。
- 导出的 `NO_PROXY` 仅为可移植子集，与 Windows 绕过语义不完全等价，子进程匹配可能不同或更宽；主调度器单独实现 Windows 静态匹配。
- 其他组件替换全局调度器时报告所有权冲突，不反复抢占。解决冲突后重启后端完成清理。
- 关闭 HTTP 代理不等于关闭 TUN、VPN 或系统路由。

## 命令

```text
/system-proxy status
/system-proxy off
/system-proxy on
/system-proxy retry
```

命令影响**共享该后端进程的所有会话**。`off` 恢复原请求机制和仍由本扩展拥有的环境变量，不是强制全机直连。开关仅在当前进程有效，重启后默认自动跟随。修复 helper/配置故障原因后再 `retry` 或重启。

## 隐私与安全

**无遥测。** 不会自动向外部服务发送代理设置，也不把代理配置、请求内容、账号持久化到日志文件。实际应用网络请求仍按所选代理/绕过规则及系统路由发出，并不保证离线或匿名。状态输出和诊断可能包含代理端点，分享前请脱敏。

如已开启私密漏洞报告，通过 [GitHub Security Advisory](https://github.com/hexsum/pi-windows-system-proxy/security/advisories/new) 私密披露，详见 [SECURITY.md](SECURITY.md)。不提供私有邮箱。

## 验证与维护

隔离测试套件 **42 项通过**，包含启动即时首请求、初始化失败、队列上限与取消、Pi Web 原生设置同步回归，并覆盖策略解析、PAC/WPAD 拒绝、绕过匹配、HTTP CONNECT、失败不自动直连、已有流完成、新建 Undici WebSocket、生命周期/所有权、环境变量别名、取消和错误处理。原生测试只写临时注册表测试键并清理，不改真实系统代理。初版 smoke 包括实际 Pi loader（无模型请求）、系统只读快照及模拟双会话生命周期。

**尚未完成所有 Pi/Pi Web 组合的长稳端到端验收。** 真实 provider API/SSE/WebSocket、宿主升级、第三方工具、已有/新建 MCP 与 worker 均需部署环境验证。隔离测试不等于全部生产流量已通过，尤其不能代替 startup race 的真实首请求回归。

本地开发和构建见 [CONTRIBUTING.md](CONTRIBUTING.md)。更新或回滚后完整重启后端，不能保证 `/reload` 替换进程级单例。**如果已经加载 0.1.x 或 0.2.0，必须完整重启后端，才能启用 0.2.1 的 Pi Web 原生设置同步和之前的 startup 修复。**卸载使用 `pi remove <安装时使用的来源>`，然后重启。优先只移除本包登记，不要整份覆盖其他设置。

## 许可

[MIT](LICENSE) — Copyright (c) 2026 pi-windows-system-proxy contributors.
