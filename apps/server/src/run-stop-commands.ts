import { AppError, type Run, type Task } from '../../../packages/contracts/src/index.js';
import type { RunStopCurrentResult } from '../../../packages/contracts/src/run-reads.js';
import type { Kernel } from '../../../packages/kernel/src/index.js';
import type { NativeExecutor } from '../../../packages/runtime/src/index.js';
import type { Store } from '../../../packages/storage/src/index.js';
import type { RunAction, RunApplicationService } from './run-application.js';

type StopBody = RunAction & { commandId: string };
type StopResponse = Run | RunStopCurrentResult;
type StopReceipt = { state: 'pending' | 'settled' | 'failed'; result: string | null };

/**
 * 命令只停止首次请求的执行；重启后保留待确认结果，旧命令不能向新宿主发出停止。
 * EN: Only the originating host call may settle a stop. Replay never signals a later execution.
 */
export class RunStopCommands {
  private readonly active = new Map<
    string,
    { runId: string; taskId?: string; completion: Promise<StopResponse> }
  >();

  constructor(
    private readonly kernel: Kernel<Store>,
    private readonly executor: NativeExecutor,
    private readonly service: RunApplicationService,
    private readonly assertReadable: (runId: string) => void,
  ) {
    kernel.store.db.exec(`CREATE TABLE IF NOT EXISTS run_stop_commands_v1(
      command_id TEXT PRIMARY KEY REFERENCES commands(id) ON DELETE CASCADE,
      state TEXT NOT NULL CHECK(state IN ('pending','settled','failed')), result TEXT)`);
  }

  assertCanContinue(runId: string, taskId?: string) {
    const parents = (id: string) =>
      this.kernel.ancestors(this.kernel.store.require<Task>('tasks', id)).map((task) => task.id);
    for (const stop of this.active.values()) {
      if (stop.runId !== runId) continue;
      if (
        !taskId ||
        !stop.taskId ||
        parents(taskId).includes(stop.taskId) ||
        parents(stop.taskId).includes(taskId)
      )
        throw new AppError('STOP_IN_PROGRESS', '停止尚未完成，请稍后再显式恢复', true, null, 409);
    }
  }

  execute(runId: string, body: StopBody, route: string): Promise<StopResponse> | StopResponse {
    let command = this.register(runId, body, route, body.action === 'stop_current');
    if (!command) {
      // 修复/隔离记录可独立提交。重新取得写锁后，以届时的命令和宿主回执决定是否派发。
      this.assertReadable(runId);
      command = this.register(runId, body, route, true)!;
    }
    const { domain } = command;
    if (command.replayed) {
      const running = this.active.get(body.commandId);
      if (running) return running.completion;
      const { receipt } = command;
      if (receipt?.state === 'pending')
        throw new AppError(
          'STOP_OUTCOME_UNKNOWN',
          '原停止命令没有宿主确认，请核验当前执行；如需再次停止，请发起新的停止操作',
          false,
          null,
          409,
        );
      if (receipt?.state === 'failed') throw this.failure();
      // 旧库只有领域回执，沿用其返回格式；重放不向当前执行发送信号。
      if (body.action !== 'stop_current') return domain;
      const result: RunStopCurrentResult = receipt
        ? JSON.parse(receipt.result!)
        : (domain as RunStopCurrentResult);
      const localExecutionStopped = this.executor.isLocallyStopped(runId);
      const outcome = result.interrupted ? '原命令已确认宿主停止。' : '原命令未能确认全部宿主执行停止。';
      return {
        ...result,
        replayed: true,
        localExecutionStopped,
        message:
          outcome +
          (localExecutionStopped
            ? '当前仍存在执行抑制。本次重放未重复停止。'
            : '当前没有执行抑制。本次重放未再次停止执行，如需停止请发起新的停止操作。'),
      };
    }
    const completion = this.stop(runId, body, domain).finally(() => this.active.delete(body.commandId));
    this.active.set(body.commandId, { runId, taskId: body.taskId, completion });
    return completion;
  }

  private register(runId: string, body: StopBody, route: string, mayCreate: boolean) {
    const store = this.kernel.store;
    return store.tx(() => {
      if (store.db.prepare('SELECT 1 FROM commands WHERE id=?').get(body.commandId)) {
        // 在同一写事务核对指纹并取得宿主回执，兼容只有领域结果的旧命令。
        const domain = store.command<StopResponse>(body.commandId, { route, body }, () => {
          throw new AppError('COMMAND_MISSING', '命令结果不存在');
        });
        const receipt = store.db
          .prepare('SELECT state,result FROM run_stop_commands_v1 WHERE command_id=?')
          .get(body.commandId) as StopReceipt | undefined;
        return { replayed: true as const, domain, receipt };
      }
      if (!mayCreate) return;
      const domain = store.command(body.commandId, { route, body }, () => {
        if (body.action === 'stop_current') {
          this.service.prepareCurrentStop(runId, body);
          return {
            runId,
            interrupted: false,
            schedulingPaused: true,
            persistentPauseRecorded: true,
            localExecutionStopped: true,
            replayed: false,
            message: '持久停止已保存，宿主停止结果待确认。',
          } satisfies RunStopCurrentResult;
        }
        return this.service.apply(runId, body).result;
      });
      store.db
        .prepare("INSERT INTO run_stop_commands_v1(command_id,state) VALUES(?,'pending')")
        .run(body.commandId);
      return { replayed: false as const, domain };
    });
  }

  private failure() {
    return new AppError(
      'STOP_UNCONFIRMED',
      '已提交停止意图，但宿主未能确认停止。请核验当前执行；如需再次停止，请发起新的停止操作',
      false,
      null,
      409,
    );
  }

  private async stop(runId: string, body: StopBody, domain: StopResponse): Promise<StopResponse> {
    const db = this.kernel.store.db;
    let local: RunStopCurrentResult | undefined;
    try {
      if (body.action === 'stop_current') local = await this.executor.stopCurrent(runId);
      else await this.service.afterAction(runId, body, false);
    } catch {
      db.prepare("UPDATE run_stop_commands_v1 SET state='failed' WHERE command_id=?").run(body.commandId);
      throw this.failure();
    }
    db.prepare("UPDATE run_stop_commands_v1 SET state='settled',result=? WHERE command_id=?").run(
      local ? JSON.stringify(local) : null,
      body.commandId,
    );
    return local ?? domain;
  }
}
