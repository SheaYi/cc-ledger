/**
 * 进程级兜底（docs/17 P2-4）。
 * Node 22 默认 `--unhandled-rejections=throw`：任一漏网的 async rejection 会直接终止进程，
 * 容器虽会重启，但用户看到连接中断且没有定位日志。核心路由/定时器都有 try/catch，
 * 这里只补最后一道网：`void asyncFn()`、事件回调里的 await、未来新增的异步分支。
 *
 * 策略：结构化日志 + 交给容器重启策略；不静默吞掉异常。
 *  - unhandledRejection：记录后继续运行（多数为可恢复的旁路任务，避免误杀整个服务）。
 *  - uncaughtException：进程状态已不可信，记录后 exit(1)，由 restart 策略拉起。
 */
export function registerProcessGuards(): void {
  const log = (msg: string, extra: Record<string, unknown>): void => {
    console.error(JSON.stringify({ level: 'error', time: new Date().toISOString(), msg, ...extra }));
  };

  process.on('unhandledRejection', (reason: unknown) => {
    log('unhandledRejection', {
      error: reason instanceof Error ? reason.message : String(reason),
      ...(reason instanceof Error && reason.stack ? { stack: reason.stack } : {}),
    });
  });

  process.on('uncaughtException', (err: Error) => {
    log('uncaughtException', { error: err?.message ?? String(err), ...(err?.stack ? { stack: err.stack } : {}) });
    process.exit(1);
  });
}
