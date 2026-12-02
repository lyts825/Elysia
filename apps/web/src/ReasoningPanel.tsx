/**
 * 展示模型返回的推理内容。
 * 将实时与已读推理内容组织为可展开阅读面板，保持流式状态和错误可见；推理正文来自请求记录，面板不生成额外推断。
 * EN: Displays public reasoning returned by a model. Organizes live and loaded reasoning into an expandable reader with streaming/error feedback; text comes from request records rather than additional inference by the panel.
 */
import { Notice } from './Notice';
import { ErrorBlock } from './ErrorBlock';
import { observeReadingOverflow } from './useOverflowFocusable';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Icon } from './Icon';
import './reasoning.css';

export type ReasoningPanelProps = {
  /**
   * 公开推理记录的稳定身份，包括所属运行。
   * EN: Stable identity of this public reasoning record, including its run.
   */
  identity: string;
  /**
   * undefined 表示历史内容尚未读取。
   * EN: Undefined means the historical content has not been read yet.
   */
  text?: string;
  kind: 'reasoning_content' | 'summary';
  status: 'streaming' | 'complete' | 'interrupted' | 'failed';
  loading?: boolean;
  error?: string;
  hasMore?: boolean;
  truncated?: boolean;
  onLoad?: () => void;
  onRetry?: () => void;
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  /**
   * 本记录首次有可见文本时恢复一次。
   * EN: Restored once, when this record first has visible text.
   */
  initialScrollTop?: number;
  onScrollTopChange?: (top: number) => void;
};

/**
 * 仅渲染调用方提供的公开文字，不读取供应商私有载荷。
 * EN: Only renders public text supplied by the caller; never reads provider-native payloads.
 */
export function ReasoningPanel(props: ReasoningPanelProps) {
  /**
   * 使用公开推理记录的稳定身份重建内部展开和滚动状态。
   * EN: Rebuild disclosure/scroll state under stable public reasoning identity.
   */
  return <ReasoningRecord key={props.identity} {...props} />;
}

/**
 * 单条公开推理的展示状态：支持受控或本地展开、按需首次读取、复制和阅读位置恢复。
 * 展示只消费传入 text，不触碰供应商私有载荷；同一 identity 的增量尽量复用 Text 节点。
 * EN: Manage one public reasoning record: controlled/local disclosure, initial lazy read, copying, and position restoration. Consume supplied text only, never private provider payloads; reuse Text nodes for identity-stable increments.
 */
function ReasoningRecord({
  identity,
  text,
  kind,
  status,
  loading = false,
  error,
  hasMore = false,
  truncated = false,
  onLoad,
  onRetry,
  expanded,
  onExpandedChange,
  initialScrollTop = 0,
  onScrollTopChange,
}: ReasoningPanelProps) {
  const [localExpanded, setLocalExpanded] = useState(false);
  const open = expanded ?? localExpanded;
  const contentId = useId(),
    toggleId = useId();
  const content = useRef<HTMLPreElement>(null),
    viewport = useRef<HTMLDivElement>(null);
  const requested = useRef(false),
    alive = useRef(true),
    copying = useRef(false);
  const readingPosition = useRef({
    top: Number.isFinite(initialScrollTop) ? Math.max(0, initialScrollTop) : 0,
    left: 0,
  });
  const wasReadable = useRef(false);
  const [copy, setCopy] = useState<{ state: 'idle' | 'pending' | 'copied' | 'failed'; text?: string }>({
    state: 'idle',
  });
  const label = kind === 'summary' ? '思考摘要' : '思考记录';
  const stateLabel = { streaming: '正在思考', complete: '已结束', interrupted: '已中断', failed: '生成失败' }[
    status
  ];
  const preview = (text || '')
    .slice(0, 180)
    .replace(/[\uD800-\uDBFF]$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  const retry = onRetry || onLoad;
  const partial = hasMore || truncated;

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    /**
     * 自动读取每条记录最多发起一次；显式重试与读取更多由按钮回调决定，避免错误后无限请求。
     * EN: Auto-read at most once per record; explicit retry/more buttons control subsequent reads, preventing infinite retries.
     */
    if (!open || text !== undefined || loading || error || !onLoad || requested.current) return;
    requested.current = true;
    onLoad();
  }, [open, text, loading, error, onLoad]);

  useLayoutEffect(() => {
    /**
     * React 不直接替换 pre 的正文节点：追加保持浏览器选区，非前缀替换也尽量恢复原选区边界。
     * EN: Keep React from replacing pre text nodes: append preserves browser selection, while non-prefix replacement tries to restore its boundaries.
     */
    const element = content.current,
      scroller = viewport.current;
    if (!element || !scroller) return;
    const value = text || '';
    let node = element.firstChild;
    if (!node) {
      node = document.createTextNode('');
      element.appendChild(node);
    }
    const leaf = node as Text;
    const position =
      open && wasReadable.current
        ? { top: scroller.scrollTop, left: scroller.scrollLeft }
        : readingPosition.current;
    if (leaf.data === value) {
      /**
       * 仅展开状态变化时保持同一节点。
       * EN: Keep the same node when only the disclosure state changes.
       */
    } else if (value.startsWith(leaf.data)) {
      /**
       * 向同一 Text 节点追加可保留现有浏览器选区。
       * EN: Appending to the same Text node preserves an existing browser selection.
       */
      leaf.appendData(value.slice(leaf.length));
    } else {
      const selection = window.getSelection();
      const selected =
        selection && (selection.anchorNode === leaf || selection.focusNode === leaf)
          ? {
              anchor: selection.anchorNode,
              anchorOffset: selection.anchorOffset,
              focus: selection.focusNode,
              focusOffset: selection.focusOffset,
            }
          : null;
      leaf.data = value;
      if (selection && selected?.anchor?.isConnected && selected.focus?.isConnected) {
        selection.setBaseAndExtent(
          selected.anchor,
          selected.anchor === leaf ? Math.min(selected.anchorOffset, value.length) : selected.anchorOffset,
          selected.focus,
          selected.focus === leaf ? Math.min(selected.focusOffset, value.length) : selected.focusOffset,
        );
      }
    }
    /**
     * 隐藏滚动区会报告零，保留最后可读位置直至重开。
     * EN: A hidden scroller reports zero: retain its last readable position until reopened.
     */
    wasReadable.current = open && !!text;
    if (wasReadable.current) {
      scroller.scrollTop = position.top;
      scroller.scrollLeft = position.left;
      readingPosition.current = { top: scroller.scrollTop, left: scroller.scrollLeft };
    }
  }, [text, open]);

  return (
    <section
      className="reasoning-panel"
      data-testid="reasoning-panel"
      data-reasoning-identity={identity}
      data-reasoning-state={status}
    >
      <button
        type="button"
        id={toggleId}
        className="reasoning-toggle"
        data-testid="reasoning-toggle"
        aria-expanded={open}
        aria-controls={contentId}
        onClick={() => {
          const next = !open;
          if (expanded === undefined) setLocalExpanded(next);
          onExpandedChange?.(next);
        }}
      >
        <span className="reasoning-mark" aria-hidden="true">
          <Icon name="history" size={15} />
        </span>
        <span className="reasoning-title">{label}</span>
        {text !== undefined && !open && <small>已显示 {text.length.toLocaleString()} 字符</small>}
        <span
          className="reasoning-state"
          data-testid="reasoning-status"
          aria-live="polite"
          aria-atomic="true"
        >
          {stateLabel}
        </span>
        <span className="reasoning-chevron" aria-hidden="true">
          <Icon name="chevron" size={14} />
        </span>
      </button>
      {!open && status === 'streaming' && (
        <p className="reasoning-preview" aria-hidden="true">
          {error
            ? '思考记录暂时无法读取，展开后重试。'
            : preview || (hasMore ? '思考内容已保存，展开后读取。' : '等待可展示的思考文本…')}
        </p>
      )}
      <div
        id={contentId}
        className="reasoning-content"
        data-testid="reasoning-content"
        role="region"
        aria-labelledby={toggleId}
        aria-busy={loading}
        hidden={!open}
      >
        {text && (
          <div className="reasoning-tools">
            <span className="reasoning-read-count">已显示 {text.length.toLocaleString()} 字符</span>
            <button
              type="button"
              data-testid="reasoning-copy"
              className="reasoning-copy"
              disabled={copy.state === 'pending'}
              aria-label={partial ? '复制已显示内容' : `复制${label}`}
              onClick={async () => {
                if (copying.current) return;
                /**
                 * 复制固定点击时的内容；流继续增长后提示已复制的是旧片段，不能声称新内容也已复制。
                 * EN: Copy the click-time text. If the stream grows afterward, explain that the copied fragment is older, not newly received text.
                 */
                const value = text;
                copying.current = true;
                setCopy({ state: 'pending' });
                try {
                  await navigator.clipboard.writeText(value);
                  if (alive.current) setCopy({ state: 'copied', text: value });
                } catch {
                  if (alive.current) setCopy({ state: 'failed' });
                } finally {
                  copying.current = false;
                }
              }}
            >
              <Icon name="copy" size={13} />
              {copy.state === 'pending' ? '正在复制…' : partial ? '复制已显示内容' : '复制'}
            </button>
          </div>
        )}
        <div
          ref={viewport}
          className="reasoning-viewport"
          role="region"
          tabIndex={text ? 0 : undefined}
          aria-label={`${label}正文`}
          data-testid="reasoning-viewport"
          hidden={!text}
          onScroll={(event) => {
            if (!open || !text) return;
            const scroller = event.currentTarget;
            readingPosition.current = { top: scroller.scrollTop, left: scroller.scrollLeft };
            onScrollTopChange?.(scroller.scrollTop);
          }}
        >
          <pre ref={content} />
        </div>
        {copy.state === 'copied' && (
          <Notice
            title={
              <>{copy.text === text ? '已复制显示的内容。' : '已复制点击时显示的内容；新内容尚未复制。'}</>
            }
            role="status"
          />
        )}
        {copy.state === 'failed' && (
          <p className="reasoning-error" role="alert">
            复制失败，请重试或选中文字手动复制。
          </p>
        )}
        {loading && (
          <Notice title={<>{text === undefined ? '正在读取思考内容…' : '正在读取更多内容…'}</>} role="none" />
        )}
        {error && (
          <ErrorBlock
            structured
            title="读取问题"
            detail={
              <>
                <p
                  className="reasoning-error-reading"
                  role="region"
                  aria-label={`${label}读取问题全文`}
                  ref={observeReadingOverflow}
                >
                  {error}
                </p>
              </>
            }
            actions={
              <>
                {retry && (
                  <button type="button" data-testid="reasoning-retry" disabled={loading} onClick={retry}>
                    重试读取
                  </button>
                )}
              </>
            }
            announcement="alert"
          />
        )}
        {!loading && !error && text === undefined && (
          <div className="reasoning-notice reasoning-unread">
            <p>尚未读取思考内容。</p>
            {onLoad && (
              <button type="button" onClick={onLoad}>
                读取内容
              </button>
            )}
          </div>
        )}
        {!loading && !error && text === '' && (
          <Notice
            title={<>{status === 'streaming' ? '等待可展示的思考文本…' : '未返回可展示的思考文本。'}</>}
            role="none"
          />
        )}
        {truncated && <Notice title={<>内容超过展示上限，仅显示可读取部分。</>} role="none" />}
        {hasMore && onLoad && (
          <button
            type="button"
            className="reasoning-more"
            data-testid="reasoning-load-more"
            disabled={loading}
            onClick={onLoad}
          >
            读取更多
          </button>
        )}
      </div>
    </section>
  );
}
