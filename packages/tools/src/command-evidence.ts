import type { Operation } from '../../contracts/src/index.js';
import type { BackgroundResult } from '../../contracts/src/background-jobs.js';

export function isTaskCommandEvidence(operation: Operation, runId: string, taskId: string) {
  const result = operation.result as Partial<BackgroundResult> | undefined;
  return (
    operation.runId === runId &&
    operation.taskId === taskId &&
    (operation.name === 'exec' || operation.name === 'job_execution') &&
    operation.status === 'DONE' &&
    result?.exitCode === 0 &&
    !result.timedOut
  );
}
