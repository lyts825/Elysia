import { ApiError, canRetryConnection } from './api';
import type { Artifact, ProviderConfig } from '../../../packages/contracts/src/index';
import { WorkbenchCache } from './WorkbenchCache';
import { ConversationHistoryState } from './ConversationHistoryState';

export type WorkspaceProps = {
  changeSurface: (surface: 'native' | 'terminal') => void;
  registerCache: (
    surface: 'native' | 'terminal',
    cache: WorkbenchCache,
    reading: ConversationHistoryState,
  ) => void;
  registerSession: (surface: 'native' | 'terminal') => void;
  notificationTarget?: { taskId: string; sequence: number };
};

export type Provider = ProviderConfig & { keyConfigured: boolean };
export const emptyProviders: Provider[] = [];
export type HistoryPosition = { runId: string; before: string; trail: string[]; around?: string };
export type ArtifactView = Artifact;
export type ReadSource = 'session' | 'lists' | 'detail' | 'configuration';
export type ReadIssue = {
  message: string;
  retryable: boolean;
  reopen: boolean;
  request: number;
  runId?: string;
};
/**
 * 将读取错误转换为界面可消费的状态。request 用于防止旧错误清除新请求的失败，runId
 * 将详情错误绑定到所属运行；认证和来源校验错误额外提示重新打开应用。
 * EN: Convert read failures to UI state. request prevents an older error/success clearing newer failure; runId binds detail errors to their run. Authentication/origin failures additionally ask the user to reopen the app.
 */
export function readIssueFor(error: unknown, request: number, runId?: string): ReadIssue {
  return {
    message: error instanceof Error ? error.message : '无法读取本机服务，请重试。',
    retryable: canRetryConnection(error),
    reopen:
      error instanceof ApiError &&
      (error.status === 401 ||
        error.status === 403 ||
        ['SESSION_REQUIRED', 'BOOTSTRAP_EXPIRED', 'HOST_DENIED', 'ORIGIN_DENIED', 'ORIGIN_REQUIRED'].includes(
          error.code || '',
        )),
    request,
    runId,
  };
}
