/** Docker CLI 进程传输与容器内默认命令。 */
import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { AppError, type AgentTerminalProfile } from '../../contracts/src/index.js';
import { antigravityTerminalCommand, claudeTerminalCommand } from '../../contracts/src/terminal-presets.js';
import { cleanEnv } from '../../tools/src/index.js';

export interface DockerCommandOptions {
  /**
   * Docker CLI 本机工作目录；容器工作目录由 create 参数单独指定。
   * EN: Local working directory for the Docker CLI; container working directory is specified separately in create arguments.
   */
  cwd: string;
  /**
   * 通过标准输入传入 CLI，不拼接到宿主 shell 命令。
   * EN: Passed through standard input to the CLI, never concatenated into a host shell command.
   */
  input?: string;
  timeoutMs?: number;
  outputLimit?: number;
  signal?: AbortSignal;
  onStdout?: (text: string) => void;
}
export interface DockerCommandResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  truncated: boolean;
  timedOut: boolean;
}
/**
 * 可注入的argv传输层，不使用宿主shell或继承的凭据环境。
 * EN: Injectable argv transport. No host shell or inherited credential environment.
 */
export interface DockerTransport {
  run(args: string[], options: DockerCommandOptions): Promise<DockerCommandResult>;
}
/**
 * 通过子进程执行 Docker 命令，传入明确参数和受控环境。
 * EN: Runs Docker commands as child processes using explicit arguments and a controlled environment.
 */
export class DockerCliTransport implements DockerTransport {
  /**
   * 保存Docker可执行程序入口；实际命令到run时才启动，便于宿主注入受控传输。
   * EN: Stores the Docker executable entry; commands start only in run, allowing a controlled transport to be injected.
   */
  constructor(private binary = 'docker') {}
  /**
   * 启动 Docker CLI 并收集有界输出。onStdout 接收完整的 UTF-8 流，返回值 stdout/stderr 共用原始字节预算；取消只终止本次 CLI，容器本身仍由上层按归属标签单独停止。
   * EN: Starts the Docker CLI and captures bounded output. onStdout receives the full UTF-8 stream; returned stdout and stderr share a raw-byte budget. Abort stops only this CLI process; the owning layer separately stops the container after checking ownership labels.
   */
  run(args: string[], options: DockerCommandOptions): Promise<DockerCommandResult> {
    return new Promise((resolve, reject) => {
      options.signal?.throwIfAborted();
      const child = spawn(this.binary, args, {
        cwd: options.cwd,
        env: cleanEnv(),
        shell: false,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const decoder = new StringDecoder('utf8');
      let stdout = '',
        stderr = '',
        bytes = 0,
        truncated = false,
        timedOut = false;
      /**
       * 完整stdout交给流解析器，而返回捕获按stdout/stderr共享字节预算截取；输出超限仍继续消费管道。
       * EN: Forwards full stdout to the stream parser while bounding returned stdout and stderr with one shared byte budget; pipes continue draining after truncation.
       */
      const record = (value: Buffer, target: 'stdout' | 'stderr') => {
        if (target === 'stdout') options.onStdout?.(decoder.write(value));
        const remaining = Math.max(0, (options.outputLimit ?? 20000) - bytes);
        bytes += value.length;
        const text = value.subarray(0, remaining).toString('utf8');
        if (target === 'stdout') stdout += text;
        else stderr += text;
        truncated ||= bytes > (options.outputLimit ?? 20000);
      };
      child.stdout.on('data', (value: Buffer) => record(value, 'stdout'));
      child.stderr.on('data', (value: Buffer) => record(value, 'stderr'));
      /**
       * 中止本次Docker CLI子进程；容器生命周期不能由这个进程退出结果推断。
       * EN: Stops this Docker CLI child process; its exit does not establish the container's lifecycle state.
       */
      const abort = () => child.kill();
      const timer = setTimeout(() => {
        timedOut = true;
        abort();
      }, options.timeoutMs ?? 12000);
      options.signal?.addEventListener('abort', abort, { once: true });
      /**
       * 在启动错误和关闭回调中统一释放超时器及取消监听，避免结束后仍响应旧信号。
       * EN: Releases the timer and abort listener from both startup-error and close paths so finished commands do not react to old signals.
       */
      const cleanup = () => {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', abort);
      };
      child.on('error', () => {
        cleanup();
        reject(
          new AppError('DOCKER_CLI_MISSING', '未找到 Docker CLI，请安装 Docker Desktop 并启动 Linux 引擎'),
        );
      });
      child.on('close', (exitCode) => {
        cleanup();
        const tail = decoder.end();
        if (tail) options.onStdout?.(tail);
        resolve({ exitCode, stdout, stderr, truncated, timedOut });
      });
      /**
       * 容器可能在读完stdin前退出，这不应使服务崩溃。
       * EN: A container that exits before consuming stdin must not crash the service.
       */
      child.stdin.on('error', () => {});
      child.stdin.end(options.input ?? '');
    });
  }
}

/**
 * 生成受支持 CLI 的非交互命令；这些参数只在隔离容器内使用，不代替宿主授权检查。
 * EN: Builds supported non-interactive CLI commands for isolated containers; their flags do not replace host-side authorization checks.
 */
export const defaultAgentCommand = (agent: AgentTerminalProfile['agent']): string[] => {
  if (agent === 'codex')
    return [
      'codex',
      'exec',
      '--json',
      '--skip-git-repo-check',
      '--dangerously-bypass-approvals-and-sandbox',
      '--ignore-user-config',
      '-',
    ];
  if (agent === 'claude') return claudeTerminalCommand();
  if (agent === 'antigravity') return antigravityTerminalCommand();
  if (agent === 'dsh') return ['dsh', '--profile', 'headless', '--json', '-'];
  if (agent === 'gemini')
    return [
      'gemini',
      '-p',
      'Complete the task supplied through standard input.',
      '--output-format',
      'stream-json',
      '--approval-mode',
      'yolo',
    ];
  return [];
};
