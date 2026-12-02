/**
 * 按需加载面板组件并处理加载状态。
 * 为可选面板复用React.lazy、Suspense及错误边界，统一加载和恢复提示；局部模块失败保留外层会话。
 * EN: Loads optional panel components on demand and handles loading state. Shares React.lazy, Suspense, and an error boundary for optional panels with consistent loading/recovery feedback, containing local failures within the conversation UI.
 */
import { observeReadingOverflow } from './useOverflowFocusable';
import { Modal } from './Modal';
import React, { Component, Suspense, useId, type ComponentType, type ReactNode } from 'react';
import './deferred-panel.css';

/**
 * 显示可访问的面板加载或失败状态；失败提供页面重载入口，读取中保持aria-busy。
 * EN: Renders accessible loading or failure feedback for a panel; failure offers a page reload while loading keeps aria-busy set.
 */
type DialogActions = { close: () => void; busy?: boolean };
type FeedbackProps = { label: string; failed?: boolean; dialog?: DialogActions };

function PanelFeedback({ label, failed = false, dialog }: FeedbackProps) {
  const scopeId = useId();
  const feedback = (
    <section
      className="deferred-panel-feedback"
      data-state={failed ? 'failed' : 'loading'}
      role={failed ? 'alert' : 'status'}
      aria-busy={!failed}
    >
      <div className="deferred-panel-message">
        <p className="deferred-panel-state">{failed ? '面板加载失败' : '正在准备面板'}</p>
        {!dialog && (
          <h3 className="deferred-panel-label" ref={observeReadingOverflow}>
            {label}
          </h3>
        )}
        {failed && <p id={scopeId}>重新加载会更新整个界面。</p>}
      </div>
      {failed && (
        <button
          type="button"
          className="secondary"
          aria-describedby={scopeId}
          onClick={() => location.reload()}
        >
          重新加载整个界面
        </button>
      )}
    </section>
  );
  return dialog ? (
    <Modal title={label} {...dialog}>
      {feedback}
    </Modal>
  ) : (
    feedback
  );
}

class PanelBoundary extends Component<FeedbackProps & { children: ReactNode }, { failed: boolean }> {
  /**
   * 将面板加载或渲染失败限制在局部边界，不中断外层会话。
   * EN: Contain panel loading or rendering failures within a local boundary rather than interrupting the surrounding conversation.
   */
  state = { failed: false };
  /**
   * 把子树渲染或懒加载异常转换为边界失败状态，由render显示恢复入口。
   * EN: Converts a child render or lazy-loading exception into boundary failure state so render can show recovery controls.
   */
  static getDerivedStateFromError() {
    return { failed: true };
  }
  /**
   * 按错误边界状态选择局部失败反馈或原始子树，避免可选面板异常扩散到外层。
   * EN: Selects local failure feedback or the original children based on boundary state, containing failures in an optional panel.
   */
  render() {
    if (this.state.failed)
      return <PanelFeedback label={this.props.label} dialog={this.props.dialog} failed />;
    return this.props.children;
  }
}
/**
 * 创建一个共享 React.lazy 包装器，使可选面板只有挂载时才加载代码。
 * Suspense 展示读取状态，错误边界隔离 chunk 或渲染失败；恢复入口明确重载整个页面，
 * 不把局部失败传播为外层会话崩溃。
 * EN: Create one shared React.lazy wrapper so optional panel code loads only when mounted. Suspense presents loading state and an error boundary isolates chunk or render failures. Recovery explicitly reloads the page rather than turning a local failure into a conversation crash.
 */
export function deferredPanel<P extends object>(
  load: () => Promise<ComponentType<P>>,
  label: string,
  dialogActions?: (props: P) => DialogActions,
) {
  /**
   * 缓存 React.lazy 包装器；面板显示前只展示加载状态。
   * EN: Cache the React.lazy wrapper and show loading state until the panel is available.
   */
  const View = React.lazy(async () => ({ default: await load() }));
  return function DeferredPanel(props: P) {
    const dialog = dialogActions?.(props);
    return (
      <PanelBoundary label={label} dialog={dialog}>
        <Suspense fallback={<PanelFeedback label={label} dialog={dialog} />}>
          <View {...props} />
        </Suspense>
      </PanelBoundary>
    );
  };
}

/** 模块就绪前和加载失败时继续由同一入口管理 Esc、焦点和背景隔离。 */
export function deferredModal<P extends DialogActions>(load: () => Promise<ComponentType<P>>, label: string) {
  return deferredPanel(load, label, ({ close, busy }) => ({ close, busy }));
}
