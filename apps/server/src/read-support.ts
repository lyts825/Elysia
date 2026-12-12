/**
 * 列表和统计读取共用预编译语句和请求取消处理。
 * EN: Shared statement preparation and cancellation for paged reads and reports.
 */
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Store } from '../../../packages/storage/src/index.js';
import { StatementCache } from '../../../packages/storage/src/statement-cache.js';

const statementCaches = new WeakMap<Store['db'], StatementCache>();

// 只复用同一连接的语句。每批在自己的事务内读取最新数据。
// EN: Reuse only statements from the same connection. Each batch reads a fresh transactional snapshot.
export function statements(store: Store) {
  let cache = statementCaches.get(store.db);
  if (!cache) {
    cache = new StatementCache(store.db);
    statementCaches.set(store.db, cache);
  }
  return cache;
}

/** 请求中断或响应提前断开时，通知批量读取停止。
 * EN: Abort a batched read when the request is aborted or the response closes prematurely.
 */
export function readSignal(request: FastifyRequest, reply: FastifyReply) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const close = () => {
    if (!reply.raw.writableEnded) abort();
  };
  request.raw.once('aborted', abort);
  reply.raw.once('close', close);
  return {
    signal: controller.signal,
    detach: () => {
      request.raw.off('aborted', abort);
      reply.raw.off('close', close);
    },
  };
}
