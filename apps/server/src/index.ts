/**
 * 启动服务进程并连接运行所需的组件。
 * 协调环境、存储恢复、双界面注册和实际监听，恢复后才显式启动执行器；进程信号触发幂等收尾。
 * EN: Starts the service process and connects runtime components. Coordinates environment, recovery, dual-surface registration and listening; execution starts explicitly after recovery and signals trigger idempotent shutdown.
 */
import path from 'node:path';
import { Store, consumeStopRequest, dataDirectory } from '../../../packages/storage/src/index.js';
import { VERSION } from '../../../packages/contracts/src/index.js';
import { createServer } from './server.js';
import { listenLocal } from './listen.js';
import { createSurfaceServer } from './surfaces.js';
import { openStartupStores } from './startup-storage.js';

const directory = dataDirectory();
let release: (() => void) | undefined;
let store: Store | undefined;
let terminalStore: Store | undefined;
let server: ReturnType<typeof createServer> | undefined;
let terminalServer: ReturnType<typeof createServer> | undefined;
let frontend: { close(): Promise<void> } | undefined;
let interval: NodeJS.Timeout | undefined;
let closing: Promise<void> | undefined;
let starting = true;
let stopRequested = false;
/**
 * 合并重复关闭请求，等待服务和存储逐步释放，再报告首个关闭失败。
 * EN: Coalesces shutdown requests, releases server and storage in order, then reports the first shutdown failure.
 */
function close() {
  return (closing ??= (async () => {
    // 先报告主动停止，关闭失败产生非零退出时也不能被桌面当作崩溃重新启动。
    // EN: Announce intentional shutdown before cleanup, even if cleanup later exits unsuccessfully.
    if (process.send && process.connected) {
      try {
        process.send({ type: 'backend-stopping' }, undefined, undefined, () => {});
      } catch {}
    }
    if (interval) clearInterval(interval);
    const stopped = await Promise.allSettled([
      Promise.resolve().then(() => frontend?.close()),
      Promise.resolve().then(() => server?.app.close()),
    ]);
    const released = await Promise.allSettled([
      Promise.resolve().then(() => store?.close()),
      Promise.resolve().then(() => terminalStore?.close()),
      Promise.resolve().then(() => release?.()),
    ]);
    if (process.connected) process.disconnect();
    const failure = [...stopped, ...released].find((result) => result.status === 'rejected');
    if (failure?.status === 'rejected') throw failure.reason;
  })());
}

const stopping = () => stopRequested || (process.send !== undefined && !process.connected);
const stop = () =>
  close().catch((error: Error) => {
    console.error('停止服务失败：' + error.message);
    process.exitCode = 1;
  });

// 启动期间由初始化流程在取得资源后安全退出，避免与尚未完成的准备或恢复并发释放。
// EN: Startup handles stop requests after acquiring resources, avoiding cleanup during preparation or recovery.
function requestClose() {
  stopRequested = true;
  if (!starting && !closing) void stop();
}
process.on('SIGINT', requestClose);
process.on('SIGTERM', requestClose);
process.on('disconnect', requestClose);
process.on('message', (message: any) => {
  if (message?.type === 'shutdown') requestClose();
  // 心跳只证明事件循环可回应；完成启动后才对桌面确认。
  // EN: A heartbeat proves event-loop responsiveness and is answered after startup.
  if (
    !starting &&
    !stopping() &&
    message?.type === 'health-ping' &&
    typeof message.id === 'string' &&
    message.id.length <= 64 &&
    /^\d+:\d+$/.test(message.id) &&
    process.send &&
    process.connected
  ) {
    try {
      process.send({ type: 'health-pong', id: message.id }, undefined, undefined, () => {});
    } catch {}
  }
});

async function start() {
  if (stopping()) return;
  /**
   * 先打开并升级两个入口的存储，恢复未完成操作后再对外监听。
   * EN: Opens and migrates both surface stores and recovers unfinished operations before listening publicly.
   */
  const opened = await openStartupStores(directory);
  const stopToken = opened.release.token;
  release = opened.release;
  store = opened.native;
  terminalStore = opened.terminal;
  if (opened.backup) console.log('升级前备份：' + opened.backup);
  if (stopping()) return;
  const preferredPort = Number(process.env.ELYSIA_PORT ?? 4317);
  const dev = process.env.ELYSIA_DEV === '1';
  const surfaces = await createSurfaceServer(store, terminalStore, { port: preferredPort });
  server = surfaces.native;
  terminalServer = surfaces.terminal;
  if (stopping()) return;
  /**
   * 恢复先核验领域记录，再处理网关和容器副作用；这期间执行器尚未启动，不能抢跑新任务。
   * EN: Recovery validates domain records before gateway/container side effects. Executors have not started yet and cannot race new tasks ahead.
   */
  server.kernel.recover();
  await server.executor.gateway.recoverOperations();
  if (stopping()) return;
  await server.terminal.recover();
  if (stopping()) return;
  terminalServer.kernel.recover();
  await terminalServer.executor.gateway.recoverOperations();
  if (stopping()) return;
  await terminalServer.terminal.recover();
  if (stopping()) return;
  const port = await listenLocal(server.app, preferredPort);
  if (stopping()) return;
  let origin = `http://127.0.0.1:${port}`;
  if (dev) {
    const { createServer: createVite } = await import('vite');
    if (stopping()) return;
    const vite = await createVite({
      configFile: path.resolve('apps/web/vite.config.ts'),
      server: {
        host: '127.0.0.1',
        port: Number(process.env.ELYSIA_WEB_PORT ?? 5173),
        strictPort: false,
        proxy: { '/api': origin, '/preview': origin, '/terminal': origin },
      },
    });
    frontend = vite;
    if (stopping()) return;
    await vite.listen();
    if (stopping()) return;
    const address = vite.httpServer!.address();
    if (!address || typeof address === 'string') throw new Error('无法读取开发端口');
    origin = `http://127.0.0.1:${address.port}`;
    server.allowFrontendOrigin(origin);
  }
  server.executor.start();
  /**
   * 两入口共享 HTTP 监听，但各自启动自己的执行器与数据恢复结果。
   * EN: Both surfaces share HTTP listening but start their own executors after their own recovery results.
   */
  terminalServer.executor.start();
  server.scheduler?.start();
  const bootstrapUrl = `${origin}/#bootstrap=${server.bootstrapToken}`;
  if (process.send)
    process.send(
      { type: 'ready', origin, port, preferredPort, bootstrapUrl, version: VERSION },
      undefined,
      undefined,
      (error) => {
        if (error) requestClose();
      },
    );
  else
    console.log(
      `Elysia v${VERSION} · 本机服务\n数据目录：${directory}\n${preferredPort && port !== preferredPort ? `首选端口 ${preferredPort} 被占用，已切换到 ${port}\n` : ''}工作台引导链接（15 分钟内一次有效）：\n${bootstrapUrl}\n停止：Ctrl+C 或 pnpm stop`,
    );
  let lastStopError: string | undefined;
  interval = setInterval(() => {
    /**
     * 停止文件需匹配当前服务锁随机 token，过期锁或其他实例留下的文件不能停止本次服务。
     * EN: Stop files must match this service lock's random token; stale locks or another instance's files cannot stop this service.
     */
    try {
      if (consumeStopRequest(opened.native.directory, stopToken)) requestClose();
      lastStopError = undefined;
    } catch (error) {
      const message = (error as Error).message;
      if (message !== lastStopError) console.error('停止请求无效：', message);
      lastStopError = message;
    }
  }, 500);
}

try {
  await start();
  starting = false;
  if (stopping()) await stop();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  if (process.send && process.connected)
    process.send({ type: 'startup-error', message }, undefined, undefined, () => {});
  console.error('启动失败：' + message);
  process.exitCode = 1;
  await stop();
}
