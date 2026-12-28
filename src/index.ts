import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { getProcessManager } from './manager.mjs';

export default function windowsSystemProxy(pi: ExtensionAPI, manager = getProcessManager()) {
  const token = {};
  let lastNotice = '';

  pi.on('session_start', async (_event, ctx) => {
    await manager.acquire(token, status => {
      if (!ctx.hasUI) return;
      ctx.ui.setStatus('windows-system-proxy', `系统代理: ${status.mode}`);
      const notice = `${status.mode}:${status.message}`;
      if (notice !== lastNotice && ['error', 'conflict'].includes(status.mode)) {
        ctx.ui.notify(`系统代理跟随器：${status.message}`, 'warning');
      }
      lastNotice = notice;
    }, { httpProxy: pi.getSettings().httpProxy, httpIdleTimeoutMs: pi.getSettings().httpIdleTimeoutMs });
    if (ctx.hasUI && manager.implementationVersion !== '0.2.1') {
      ctx.ui.notify('旧版代理管理器仍在后端进程中；请完整退出并重启 Pi Web，以启用 Pi Web 原生网络代理同步。', 'warning');
    }
  });

  pi.on('before_agent_start', () => { manager.checkOwnership(); });
  pi.on('session_shutdown', (event, ctx) => {
    manager.release(token, { handoff: ['reload', 'new', 'resume', 'fork'].includes(event.reason) });
    if (ctx.hasUI) ctx.ui.setStatus('windows-system-proxy', undefined);
  });

  pi.registerCommand('system-proxy', {
    description: 'Windows 系统代理自动跟随：status / retry / on / off（后端进程共享）',
    handler: async (args, ctx) => {
      const action = args.trim().toLowerCase() || 'status';
      if (action === 'off') await manager.setEnabled(false);
      else if (action === 'on' || action === 'retry') { await manager.setEnabled(true); await manager.ready; }
      else if (action !== 'status') {
        ctx.ui.notify('用法：/system-proxy [status|retry|on|off]', 'info');
        return;
      }
      manager.checkOwnership();
      const status = manager.status;
      ctx.ui.notify([
        `Windows 系统代理跟随器 ${manager.implementationVersion ?? '0.1.x (restart required)'}`,
        `状态：${status.mode}`,
        status.message,
        `共享此管理器的会话数：${manager.clients.size}`,
        status.watcherPid ? `原生监听进程：${status.watcherPid}` : '',
        status.childBypassLimited ? '子进程 NO_PROXY 与 Windows 绕过规则不完全等价；主请求调度器使用 Windows 静态规则。' : '',
        status.childEnvironmentMayBeStale ? '受管理的非回环新请求已阻止；子进程环境可能仍是上次成功配置，不保证阻止独立工具。' : '',
        '只影响使用默认调度器的请求和遵循环境变量的新子进程；已有连接/独立网络栈不保证跟随。',
        'on/off/retry 影响共享该后端进程的所有会话，不改变 Windows 设置或 TUN。',
      ].filter(Boolean).join('\n'), ['error', 'conflict'].includes(status.mode) ? 'warning' : 'info');
    },
  });
}
