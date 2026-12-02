/**
 * 管理模型供应商连接与配置。
 * 管理模型连接的编辑、目录探测和配置版本，保留未保存输入并区分读取与验证结果；密钥存储和真实供应商请求由服务端执行。
 * EN: Manages model-provider connections and configuration. Manages connection edits, catalog probes, and configuration revision while preserving unsaved input and distinguishing reads from verification; the server stores secrets and contacts providers.
 */
import { observeReadingOverflow, useOverflowFocusable, useReadingRef } from './useOverflowFocusable';
import { StatusBadge } from './StatusBadge';
import { Field } from './Field';
import { ActionBar } from './ActionBar';
import { useEffect, useId, useRef, useState } from 'react';
import type { ProviderConfig } from '../../../packages/contracts/src/index';
import { useSurfaceClient } from './SurfaceClientContext';
import { CodexSettings } from './CodexSettings';
import { SubscriptionSettings } from './SubscriptionSettings';
import { Modal } from './Modal';
import { Icon } from './Icon';
import { MotionContent } from './Motion';
import { contextWindowSizeLabel } from './ContextLabel';
import './providers.css';
import {
  officialDeepSeek,
  deepSeekModelReplacement,
  retiredDeepSeekModelIssue,
  supportsText,
  type CatalogModel,
} from './ModelCatalog';

type Provider = ProviderConfig & { keyConfigured: boolean };
/**
 * 有持久凭据或尚未配置密钥时显示存储凭据模式；否则说明使用环境变量。
 * EN: Show stored-credential mode when stored credentials exist or no key is configured; otherwise indicate environment credentials.
 */
const credentialMode = (provider?: Provider) =>
  provider?.credentialId || !provider?.keyConfigured ? 'stored' : 'env';
const presets = [
  ['codex', 'ChatGPT 订阅', '复用 Codex 登录'],
  ['openai', 'OpenAI API', 'Responses API'],
  ['deepseek', 'DeepSeek', 'Chat Completions'],
  ['custom', '自定义服务', '兼容 API 端点'],
];
/**
 * 创建尚未保存的连接草稿；预设只提供协议默认值，不代表密钥已配置或实际调用已验证。
 * EN: Create an unsaved connection draft; presets supply protocol defaults, not configured credentials or verified real calls.
 */
function preset(name: string): Provider {
  return {
    id: crypto.randomUUID(),
    label: presets.find((p) => p[0] === name)?.[1] || '新配置',
    kind: name === 'deepseek' ? 'deepseek' : 'openai',
    authMode: name === 'codex' ? 'codex' : 'apiKey',
    model: name === 'deepseek' ? 'deepseek-flash' : '',
    reasoningEffort: name === 'deepseek' ? 'high' : null,
    baseUrl: name === 'deepseek' ? 'https://api.deepseek.com' : 'https://api.openai.com/v1',
    apiKeyEnv: name === 'deepseek' ? 'DEEPSEEK_API_KEY' : 'OPENAI_API_KEY',
    account: name === 'deepseek' ? 'deepseek-default' : 'openai-default',
    contextLimit: name === 'deepseek' ? 1048576 : name === 'codex' ? 128000 : 32000,
    outputLimit: name === 'deepseek' ? 8192 : 4096,
    concurrency: 2,
    rpm: 60,
    tpm: 200000,
    cache: {
      mode: name === 'deepseek' ? 'automatic' : 'unknown',
      minTokens: null,
      ttl: null,
      parameters: {},
    },
    prices: null,
    revision: 0,
    checkedRevision: null,
    keyConfigured: false,
  };
}
/**
 * 排除服务端校验状态并稳定排序嵌套对象，用于判断当前表单是否有需要保存的修改。
 * EN: Exclude server check state and stably sort nested values for dirty comparison.
 */
const editable = (p?: Provider) =>
  p &&
  JSON.stringify(
    Object.fromEntries(
      Object.entries(p).filter(
        ([k]) => !['revision', 'checkedRevision', 'checkedAt', 'keyConfigured'].includes(k),
      ),
    ),
    (_key, value) =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
        : value,
  );
/**
 * 管理供应商连接草稿、凭据来源、目录和实际调用验证。config 与父级 providers 分开，
 * 用户编辑不会立即覆盖已保存配置；切换或关闭脏表单需要明确选择舍弃。
 * 保存和检查均携带当前修订，串行操作结束后让父级重新读取权威列表。
 * EN: Keep provider drafts, credential source, catalog, and real-call checks distinct from saved parent data. Dirty switch/close requires explicit discard. Save/check with current revision and reread authoritative providers after serial actions.
 */
export function ProviderSettings({
  providers,
  initialProviderId,
  close,
  updated,
}: {
  providers: Provider[];
  initialProviderId?: string;
  close: () => void;
  updated: () => Promise<unknown>;
}) {
  const { api, mutation } = useSurfaceClient();
  const credentialHelpId = useId(),
    storedHelpId = useId();
  const [config, setConfig] = useState<Provider | undefined>(
    initialProviderId
      ? providers.find((p) => p.id === initialProviderId && !p.archived)
      : providers.find((p) => p.authMode === 'codex') || providers[0],
  );
  const [requestedProviderId, setRequestedProviderId] = useState(initialProviderId);
  const [adding, setAdding] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  const [apiKey, setApiKey] = useState(''),
    [keyMode, setKeyMode] = useState(credentialMode(config)),
    [savedKeyMode, setSavedKeyMode] = useState(credentialMode(config));
  const [catalog, setCatalog] = useState<CatalogModel[]>([]),
    [subscriptionReady, setSubscriptionReady] = useState(false),
    [deleting, setDeleting] = useState(false),
    [advanced, setAdvanced] = useState<string | null>(null);
  const advancedToggle = useRef<HTMLButtonElement>(null);
  const [pendingChoice, setPendingChoice] = useState<Provider>();
  const [confirmClose, setConfirmClose] = useState(false);
  const actionPending = useRef(false);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const errorRefReader = useReadingRef(errorRef);
  const choiceRef = useRef<HTMLDivElement>(null);
  const closePromptRef = useRef<HTMLDivElement>(null);
  const editorTitleRef = useRef<HTMLHeadingElement>(null);
  useOverflowFocusable(editorTitleRef, adding ? undefined : config?.id);
  const providerListRef = useRef<HTMLElement>(null);
  const editingRequested = useRef(false);
  useEffect(() => {
    if (!error) return;
    errorRef.current?.focus({ preventScroll: true });
    errorRef.current?.scrollIntoView({ block: 'nearest' });
  }, [error]);
  useEffect(() => {
    const prompt = confirmClose ? closePromptRef.current : pendingChoice ? choiceRef.current : null;
    prompt?.focus({ preventScroll: true });
    prompt?.scrollIntoView({ block: 'nearest' });
  }, [confirmClose, pendingChoice]);
  useEffect(() => {
    if (!editingRequested.current) return;
    editingRequested.current = false;
    editorTitleRef.current?.focus({ preventScroll: true });
    editorTitleRef.current?.scrollIntoView({ block: 'nearest' });
  }, [config?.id]);
  useEffect(() => {
    const list = providerListRef.current;
    if (!list) return;
    /**
     * 测量已选连接卡片与列表边界，仅在卡片不可完整见到时调整列表滚动，避免每次布局变化都跳动。
     * EN: Measures the selected connection card against its list and scrolls only when it is not fully visible, avoiding jumps on every layout change.
     */
    const revealSelection = () => {
      const selected = list.querySelector<HTMLElement>('.provider-card.selected');
      if (!selected) return;
      const listBounds = list.getBoundingClientRect();
      const heading = list.querySelector<HTMLElement>('.section-heading');
      const visibleTop = heading?.getBoundingClientRect().bottom ?? listBounds.top;
      const selectedBounds = selected.getBoundingClientRect();
      if (selectedBounds.top < visibleTop || selectedBounds.bottom > listBounds.bottom) {
        list.scrollTop += selectedBounds.top - visibleTop;
      }
    };
    revealSelection();
    const observer = new ResizeObserver(revealSelection);
    observer.observe(list);
    return () => observer.disconnect();
  }, [config?.id]);
  useEffect(() => {
    if (!requestedProviderId && !adding && !config && providers.length) {
      const initial = providers.find((p) => p.authMode === 'codex') || providers[0];
      setConfig(initial);
      setKeyMode(credentialMode(initial));
      setSavedKeyMode(credentialMode(initial));
    }
  }, [providers, config, requestedProviderId, adding]);
  const subscription = !!config && ['codex', 'chatgpt'].includes(config.authMode || '');
  const advancedSource = config
    ? JSON.stringify({ cache: config.cache, prices: config.prices }, null, 2)
    : '';
  const advancedDirty = advanced !== null && advanced !== advancedSource;
  const saved = providers.find((p) => p.id === config?.id),
    dirty =
      !!config &&
      (advancedDirty ||
        editable(config) !== editable(saved) ||
        !!apiKey ||
        (!subscription && keyMode !== savedKeyMode));
  useEffect(() => {
    if (!dirty) setConfirmClose(false);
  }, [dirty]);
  /**
   * 已保存密钥必须与当前选择的凭据来源一致；有环境密钥不等于本机存储密钥已就绪。
   * EN: Saved credentials must match the chosen source; an environment key does not establish vault readiness.
   */
  const credentialReady =
    !!saved?.keyConfigured && (keyMode === 'stored' ? !!saved.credentialId : !saved.credentialId);
  const credentialHelp =
    !subscription && config
      ? keyMode === 'stored'
        ? apiKey.trim()
          ? 'API Key 尚未保存，请先保存配置，再读取目录或验证。'
          : !config.credentialId
            ? '请输入 API Key 并保存配置，再读取目录或验证。'
            : !config.keyConfigured
              ? '已保存的密钥不可用，请重新输入 API Key 并保存配置。'
              : ''
        : !saved || saved.credentialId || saved.apiKeyEnv !== config.apiKeyEnv
          ? '请先保存环境变量来源，再读取目录或验证。'
          : !saved.keyConfigured
            ? `当前服务未检测到环境变量「${config.apiKeyEnv}」。请设置后重启应用，或改用本机加密保存 API Key。`
            : ''
      : '';
  const deepSeek = !!config && !subscription && officialDeepSeek(config);
  const retiredModelIssue = config ? retiredDeepSeekModelIssue(config) : '';
  const modelReplacement = config ? deepSeekModelReplacement(config) : undefined;
  const selectedModel = catalog.find((model) => model.id === config?.model);
  const deepSeekEfforts = selectedModel?.efforts?.filter((effort) =>
    ['low', 'high', 'max'].includes(effort),
  ) || ['low', 'high', 'max'];
  const unsupportedApiModel =
    !subscription && !!catalog.find((model) => model.id === config?.model && !supportsText(model));
  /**
   * 仅修改产生回调时的本地草稿，并取消外部初始定位意图，避免旧连接回调覆盖新选择。
   * EN: Edit only the draft that created the callback and clear external initial-location intent so an old connection cannot overwrite a new selection.
   */
  const change = (patch: Partial<Provider>) => {
    setRequestedProviderId(undefined);
    setConfig((p) => (p && p.id === config?.id ? { ...p, ...patch } : p));
  };
  /**
   * 切换编辑目标，同时清除只属于旧连接的密钥输入、目录和订阅就绪状态。
   * 脏表单先存 pendingChoice；completedAction 仅供已完成的串行操作内部切换。
   * EN: Switch target while clearing old key input/catalog/subscription readiness. Dirty state stores pendingChoice; completedAction is for switching inside completed serial actions only.
   */
  const choose = (next: Provider, force = false, completedAction = false) => {
    if (actionPending.current && !completedAction) return;
    setRequestedProviderId(undefined);
    setConfirmClose(false);
    if (dirty && !force) {
      setPendingChoice(next);
      return;
    }
    editingRequested.current = true;
    setConfig(next);
    setKeyMode(credentialMode(next));
    setSavedKeyMode(credentialMode(next));
    setApiKey('');
    setCatalog([]);
    setSubscriptionReady(false);
    setError('');
    setNotice('');
    setAdding(false);
    setDeleting(false);
    setPendingChoice(undefined);
    setAdvanced(null);
  };
  useEffect(() => {
    if (!requestedProviderId || busy) return;
    const target = providers.find((provider) => provider.id === requestedProviderId && !provider.archived);
    if (!target) return;
    if (config?.id === target.id) setRequestedProviderId(undefined);
    else choose(target);
  }, [requestedProviderId, providers, busy]);
  /**
   * 同一时刻只允许一个保存/验证/删除动作，集中维护忙碌状态并保留表单供失败后修改。
   * EN: Permit one save/check/delete action at a time, sharing busy state and preserving the form on failure.
   */
  const perform = async (fn: () => Promise<void>) => {
    if (actionPending.current) return;
    actionPending.current = true;
    setPendingChoice(undefined);
    setConfirmClose(false);
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      actionPending.current = false;
      setBusy(false);
    }
  };
  /**
   * 校验型号和凭据来源后提交配置；原始密钥仅随本次保存发送，成功后从输入状态清除。
   * EN: Validate model/credential source before save; send raw key only for this save and clear it after success.
   */
  const save = () =>
    perform(async () => {
      if (!config) return;
      if (unsupportedApiModel) throw new Error('所选型号不支持文字对话，请选择文字型号后再保存。');
      if (subscription && !subscriptionReady) throw new Error('请选择当前目录中支持文字对话的型号后再保存。');
      if (
        !subscription &&
        keyMode === 'stored' &&
        (!config.credentialId || !config.keyConfigured) &&
        !apiKey.trim()
      )
        throw new Error(credentialHelp || '请输入 API Key，或改用环境变量');
      const value = await mutation<Provider>(
        '/providers/' + config.id,
        { ...config, ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}), expectedRevision: config.revision },
        'PUT',
      );
      setConfig(value);
      setSavedKeyMode(keyMode);
      setApiKey('');
      await updated();
      setNotice('配置已保存。请验证实际调用。');
    });
  /**
   * 仅验证已保存且凭据就绪的配置，检查结果的修订身份由服务端维护。
   * EN: Check saved credential-ready configuration only; server owns the result revision identity.
   */
  const verify = () =>
    perform(async () => {
      if (!config) return;
      if (!subscription && (!credentialReady || dirty))
        throw new Error(credentialHelp || '请先保存当前凭据来源，再验证实际调用。');
      if (unsupportedApiModel) throw new Error('所选型号不支持文字对话，请选择文字型号后再验证。');
      if (subscription && !subscriptionReady) throw new Error('请选择当前目录中支持文字对话的型号后再验证。');
      const result = await mutation('/providers/' + config.id + '/check', {
        expectedRevision: config.revision,
      });
      setConfig({ ...result.provider, keyConfigured: true });
      await updated();
      setNotice(
        `实际调用成功：${result.response || '已收到完整响应'}${result.usage?.inputTotal != null ? ` · 输入 ${result.usage.inputTotal} / 输出 ${result.usage.outputTotal ?? '未知'} Token` : ''}`,
      );
    });
  const verifyUnavailable =
    dirty ||
    !saved ||
    (!subscription && !credentialReady) ||
    !!retiredModelIssue ||
    (subscription && !saved.keyConfigured) ||
    (subscription && !subscriptionReady) ||
    unsupportedApiModel;
  function requestClose() {
    if (actionPending.current) return;
    setPendingChoice(undefined);
    if (dirty) setConfirmClose(true);
    else close();
  }
  return (
    <Modal
      title="模型与连接"
      subtitle="为你的代理配置模型与账号"
      className="provider-center"
      busy={busy}
      close={requestClose}
    >
      {confirmClose && (
        <div className="dialog-notice" role="alert" ref={closePromptRef} tabIndex={-1}>
          <span>更改尚未保存。可继续编辑，也可舍弃并关闭。</span>
          <button
            className="secondary"
            onClick={() => {
              setConfirmClose(false);
              editorTitleRef.current?.focus();
            }}
          >
            继续编辑
          </button>
          <button className="text-button" onClick={close}>
            舍弃并关闭
          </button>
        </div>
      )}
      {requestedProviderId &&
        !providers.some((provider) => provider.id === requestedProviderId && !provider.archived) && (
          <div className="dialog-notice" role="status" aria-label="模型配置定位提示">
            <span>
              当前列表中未找到检查项对应的模型配置，可能已删除或归档。可重新读取，或手动选择其他配置。
            </span>
            <button
              className="secondary"
              disabled={busy}
              onClick={() =>
                void perform(async () => {
                  await updated();
                })
              }
            >
              重新读取配置列表
            </button>
          </div>
        )}
      <div className="provider-workspace">
        <nav className="provider-list" aria-label="提供商配置" ref={providerListRef}>
          <div className="section-heading">
            <strong>提供商</strong>
            <button
              className="text-button"
              disabled={busy}
              onClick={() => {
                setRequestedProviderId(undefined);
                setAdding(!adding);
              }}
            >
              ＋ 新增
            </button>
          </div>
          {providers.map((p) => (
            <button
              className={'provider-card ' + (config?.id === p.id ? 'selected' : '')}
              aria-pressed={config?.id === p.id}
              data-provider-id={p.id}
              key={p.id}
              disabled={busy}
              onClick={() => choose(p)}
            >
              <span className="provider-card-title">
                <span className="provider-symbol">
                  <Icon
                    name={p.authMode === 'codex' || p.authMode === 'chatgpt' ? 'spark' : 'globe'}
                    size={16}
                  />
                </span>
                <span>{p.label}</span>
              </span>
              <span className="provider-card-model">{p.model}</span>
              <small>
                {p.authMode === 'codex'
                  ? 'ChatGPT · Codex'
                  : p.authMode === 'chatgpt'
                    ? 'ChatGPT · 直接授权'
                    : p.kind === 'openai'
                      ? 'Responses API'
                      : 'Chat Completions'}
              </small>
              <StatusBadge
                tone={!p.keyConfigured ? 'neutral' : p.checkedRevision === p.revision ? 'success' : 'warning'}
                label={!p.keyConfigured ? '待连接' : p.checkedRevision === p.revision ? '已验证' : '待验证'}
              />
            </button>
          ))}
          {!providers.length && <p className="field-help">从预设添加第一个连接。</p>}
          {!providers.some((p) => p.authMode === 'codex') && (
            <button className="secondary" disabled={busy} onClick={() => choose(preset('codex'))}>
              连接 ChatGPT 订阅
            </button>
          )}
          {config && !saved && (
            <div className="provider-card selected">
              <strong>{config.label}</strong>
              <small>新配置 · 尚未保存</small>
            </div>
          )}
        </nav>
        <MotionContent className="provider-editor" motionKey={adding ? 'presets' : config?.id || 'empty'}>
          {pendingChoice && (
            <div className="draft-prompt" role="alert" ref={choiceRef} tabIndex={-1}>
              <p>当前配置有未保存的更改。</p>
              <button
                className="secondary"
                onClick={() => {
                  setPendingChoice(undefined);
                  editorTitleRef.current?.focus();
                }}
              >
                继续编辑
              </button>
              <button className="secondary" onClick={() => choose(pendingChoice, true)}>
                舍弃更改并切换
              </button>
            </div>
          )}
          {(adding || !config) && (
            <section className="preset-picker">
              <h3>从预设开始</h3>
              <div>
                {presets.map(([id, label, detail]) => (
                  <button className="preset-card" key={id} disabled={busy} onClick={() => choose(preset(id))}>
                    <strong>{label}</strong>
                    <small>{detail}</small>
                  </button>
                ))}
              </div>
            </section>
          )}
          {config && (
            <fieldset className="provider-fields" disabled={busy}>
              <div className="section-heading">
                <div>
                  <h3
                    ref={editorTitleRef}
                    className="provider-heading-reading"
                    aria-label="当前模型配置完整名称"
                  >
                    {config.label || '新配置'}
                  </h3>
                  <p className="field-help">
                    {!saved
                      ? '新建配置'
                      : dirty
                        ? '有未保存的更改'
                        : saved.checkedRevision === saved.revision && saved.keyConfigured
                          ? '当前配置已通过实际调用验证'
                          : '保存配置后验证连接'}
                  </p>
                </div>
                <div className="provider-tools">
                  <button
                    className="secondary"
                    disabled={busy}
                    onClick={() =>
                      choose({
                        ...config,
                        id: crypto.randomUUID(),
                        label: config.label + ' 副本',
                        revision: 0,
                        checkedRevision: null,
                        checkedAt: undefined,
                      })
                    }
                  >
                    复制
                  </button>
                  {saved && (
                    <button className="text-button" disabled={busy} onClick={() => setDeleting(!deleting)}>
                      删除
                    </button>
                  )}
                </div>
              </div>
              {deleting && (
                <div className="draft-prompt">
                  <p>删除“{config.label}”配置？已有任务保留其模型和密钥引用。</p>
                  <button className="secondary" onClick={() => setDeleting(false)}>
                    保留
                  </button>
                  <button
                    className="secondary danger"
                    disabled={busy}
                    onClick={() =>
                      void perform(async () => {
                        await mutation(
                          '/providers/' + config.id,
                          { expectedRevision: config.revision },
                          'DELETE',
                        );
                        await updated();
                        choose(providers.find((p) => p.id !== config.id) || preset('codex'), true, true);
                      })
                    }
                  >
                    删除配置
                  </button>
                </div>
              )}
              <h4 className="provider-field-heading">基本配置</h4>
              <div className="form-columns">
                <Field label="显示名称">
                  {(field) => (
                    <input
                      {...field}
                      value={config.label}
                      onChange={(e) => change({ label: e.target.value })}
                    />
                  )}
                </Field>
                <label>
                  连接方式
                  <select
                    value={config.authMode || 'apiKey'}
                    onChange={(e) => {
                      const mode = e.target.value as ProviderConfig['authMode'];
                      setCatalog([]);
                      setSubscriptionReady(false);
                      setApiKey('');
                      change({
                        authMode: mode,
                        model: '',
                        subscriptionAccountId: null,
                        reasoningEffort: null,
                        credentialId: null,
                        ...(mode !== 'apiKey'
                          ? {
                              kind: 'openai',
                              baseUrl: 'https://api.openai.com/v1',
                              prices: null,
                              contextLimit: 128000,
                            }
                          : {}),
                      });
                      setKeyMode('stored');
                    }}
                  >
                    <option value="codex">ChatGPT 订阅（推荐）</option>
                    <option value="apiKey">API Key</option>
                    <option value="chatgpt">ChatGPT 直接授权（兼容旧配置）</option>
                  </select>
                </label>
              </div>
              {config.authMode === 'codex' && (
                <CodexSettings
                  key={config.id + '-codex'}
                  config={config}
                  change={change}
                  ready={setSubscriptionReady}
                />
              )}
              {config.authMode === 'chatgpt' && (
                <>
                  <p className="inline-warning">
                    旧版直接授权依赖 OpenAI SIWC 服务。若登录接口返回 403，可将连接方式改为“ChatGPT 订阅”。
                  </p>
                  <SubscriptionSettings
                    key={config.id}
                    accountId={config.subscriptionAccountId}
                    model={config.model}
                    change={change}
                    ready={setSubscriptionReady}
                  />
                </>
              )}
              {!subscription && (
                <section className="connection-panel">
                  <h4 className="provider-field-heading">连接与凭据</h4>
                  {deepSeek && (
                    <div className="deepseek-guide">
                      <div>
                        <span className="provider-badge">DeepSeek API</span>
                        <h4>选择型号，保存并验证连接</h4>
                        <p>使用 DeepSeek 平台的 API Key，可选快速或更强的模型。</p>
                      </div>
                      <div className="deepseek-model-presets">
                        {[
                          ['deepseek-flash', 'Flash', '日常对话与快速任务'],
                          ['deepseek-v4-pro', 'Pro', '复杂推理与项目任务'],
                        ].map(([id, name, hint]) => (
                          <button
                            type="button"
                            key={id}
                            aria-pressed={config.model === id}
                            onClick={() => {
                              setCatalog([]);
                              change({ model: id, reasoningEffort: 'high' });
                            }}
                          >
                            <strong>{name}</strong>
                            <small>{hint}</small>
                            <code>{id}</code>
                          </button>
                        ))}
                      </div>
                      {retiredModelIssue && modelReplacement && (
                        <p className="inline-warning" role="alert">
                          {retiredModelIssue}
                          <button
                            type="button"
                            className="text-button"
                            onClick={() => {
                              setCatalog([]);
                              change(modelReplacement);
                              setError('');
                              setNotice(
                                '已切换表单型号并保留原思考模式，请保存配置后重新验证。已有任务保留原绑定。',
                              );
                            }}
                          >
                            切换到 Flash 并保留思考设置
                          </button>
                        </p>
                      )}
                    </div>
                  )}
                  <div className="form-columns">
                    <label>
                      API 协议
                      <select
                        value={config.kind}
                        onChange={(e) => {
                          setCatalog([]);
                          change({ kind: e.target.value as ProviderConfig['kind'], reasoningEffort: null });
                        }}
                      >
                        <option value="openai">OpenAI Responses</option>
                        <option value="deepseek">Chat Completions（DeepSeek 兼容）</option>
                      </select>
                    </label>
                    <label>
                      Base URL
                      <input
                        value={config.baseUrl}
                        onChange={(e) => {
                          setCatalog([]);
                          change({ baseUrl: e.target.value.trim() });
                        }}
                        placeholder="https://api.example.com/v1"
                      />
                    </label>
                  </div>
                  <label>
                    凭据来源
                    <select
                      value={keyMode}
                      onChange={(e) => {
                        setKeyMode(e.target.value);
                        setApiKey('');
                        if (e.target.value === 'env') change({ credentialId: null });
                        else if (saved?.credentialId)
                          change({ credentialId: saved.credentialId, keyConfigured: saved.keyConfigured });
                      }}
                    >
                      <option value="stored">在本机加密保存 API Key</option>
                      <option value="env">读取环境变量</option>
                    </select>
                  </label>
                  {keyMode === 'stored' ? (
                    <label>
                      API Key
                      <input
                        type="password"
                        autoComplete="new-password"
                        aria-describedby={`${storedHelpId}${credentialHelp ? ' ' + credentialHelpId : ''}`}
                        value={apiKey}
                        onChange={(e) => setApiKey(e.target.value)}
                        placeholder={
                          config.credentialId ? '已保存；填写新值替换' : '输入服务商提供的 API Key'
                        }
                      />
                      <span className="field-help" id={storedHelpId}>
                        系统加密保存，页面只保留凭据引用。更换密钥后需重新验证。
                      </span>
                    </label>
                  ) : (
                    <label>
                      环境变量名称
                      <input
                        aria-describedby={credentialHelp ? credentialHelpId : undefined}
                        value={config.apiKeyEnv}
                        onChange={(e) => change({ apiKeyEnv: e.target.value.trim() })}
                      />
                    </label>
                  )}
                  {credentialHelp && (
                    <p className="inline-warning" id={credentialHelpId}>
                      {credentialHelp}
                    </p>
                  )}
                  <div className="model-selection">
                    <label>
                      模型 ID
                      <input
                        list={'models-' + config.id}
                        value={config.model}
                        onChange={(e) => change({ model: e.target.value.trim() })}
                        placeholder="填写模型 ID 或从目录选择"
                      />
                      <datalist id={'models-' + config.id}>
                        {catalog.map((m) => (
                          <option key={m.id} value={m.id} disabled={!supportsText(m)}>
                            {m.name || m.id}
                            {!supportsText(m) ? '（不支持文字对话）' : ''}
                          </option>
                        ))}
                      </datalist>
                    </label>
                    <button
                      className="secondary"
                      disabled={busy || !saved || dirty || !credentialReady}
                      onClick={() =>
                        void perform(async () => {
                          if (!credentialReady || dirty)
                            throw new Error(credentialHelp || '请先保存当前凭据来源，再读取模型目录。');
                          const values = await api<CatalogModel[]>('/providers/' + config.id + '/models');
                          setCatalog(values);
                          setNotice(
                            `已读取 ${values.length} 个模型，其中 ${values.filter(supportsText).length} 个支持文字对话，可在模型输入框中选择。`,
                          );
                        })
                      }
                    >
                      读取模型目录
                    </button>
                  </div>
                  {config.model && (
                    <div
                      className="provider-model-reading"
                      role="region"
                      ref={observeReadingOverflow}
                      aria-label="当前 API 型号完整名称与标识"
                    >
                      <strong>{selectedModel?.name || config.model}</strong>
                      {selectedModel?.name && selectedModel.name !== config.model && (
                        <code>{config.model}</code>
                      )}
                      <small>{selectedModel ? '来自已读模型目录' : '手动填写，尚未匹配目录条目'}</small>
                    </div>
                  )}
                  {deepSeek && (
                    <div className="form-columns deepseek-thinking">
                      <label>
                        思考模式
                        <select
                          value={config.reasoningEffort === 'none' ? 'disabled' : 'enabled'}
                          onChange={(e) =>
                            change({
                              reasoningEffort:
                                e.target.value === 'disabled'
                                  ? 'none'
                                  : (selectedModel?.defaultEffort as ProviderConfig['reasoningEffort']) ||
                                    'high',
                            })
                          }
                        >
                          <option value="enabled">开启思考</option>
                          <option value="disabled">关闭思考 · 更快回复</option>
                        </select>
                      </label>
                      {config.reasoningEffort !== 'none' && (
                        <label>
                          推理强度
                          <select
                            value={config.reasoningEffort || 'high'}
                            onChange={(e) =>
                              change({ reasoningEffort: e.target.value as ProviderConfig['reasoningEffort'] })
                            }
                          >
                            {config.reasoningEffort && !deepSeekEfforts.includes(config.reasoningEffort) && (
                              <option value={config.reasoningEffort}>
                                {config.reasoningEffort}（兼容旧设置）
                              </option>
                            )}
                            {deepSeekEfforts.map((effort) => (
                              <option key={effort} value={effort}>
                                {effort === 'low'
                                  ? '低 · 优先速度'
                                  : effort === 'high'
                                    ? '高 · 平衡速度与质量'
                                    : '最高 · 适合复杂任务'}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}
                      <p className="field-help">连接验证使用短文本检查。正式任务使用这里选择的思考模式。</p>
                    </div>
                  )}
                  {selectedModel && (
                    <p className="model-capacity">
                      {selectedModel.contextWindow
                        ? `模型上下文 ${contextWindowSizeLabel(selectedModel.contextWindow)}`
                        : ''}
                      {selectedModel.maxOutputTokens
                        ? ` · 单次输出能力 ${contextWindowSizeLabel(selectedModel.maxOutputTokens)}`
                        : ''}
                      {selectedModel.contextWindow || selectedModel.maxOutputTokens
                        ? ' · 实际请求仍受下方预算限制'
                        : ''}
                    </p>
                  )}
                  <p className="field-help">
                    先填写模型 ID 并保存连接，再读取服务商目录。目录接口不可用时可继续手动填写。
                  </p>
                  {unsupportedApiModel && (
                    <p className="inline-warning" role="alert">
                      所选型号不支持文字对话，请选择文字型号。
                    </p>
                  )}
                </section>
              )}
              <details className="provider-advanced">
                <summary>预算、速率与高级配置</summary>
                <div className="form-columns">
                  <label>
                    上下文预算
                    <input
                      type="number"
                      min={4096}
                      value={config.contextLimit}
                      onChange={(e) => change({ contextLimit: Number(e.target.value) })}
                    />
                  </label>
                  <label>
                    {subscription ? '输出预算预估' : '输出上限'}
                    <input
                      type="number"
                      min={256}
                      value={config.outputLimit}
                      onChange={(e) => change({ outputLimit: Number(e.target.value) })}
                    />
                  </label>
                  <label>
                    账号并发
                    <input
                      type="number"
                      min={1}
                      max={128}
                      value={config.concurrency}
                      onChange={(e) => change({ concurrency: Number(e.target.value) })}
                    />
                  </label>
                </div>
                <div className="form-columns">
                  <label>
                    每分钟请求数
                    <input
                      type="number"
                      min={1}
                      value={config.rpm}
                      onChange={(e) => change({ rpm: Number(e.target.value) })}
                    />
                  </label>
                  <label>
                    每分钟 Token
                    <input
                      type="number"
                      min={1}
                      value={config.tpm}
                      onChange={(e) => change({ tpm: Number(e.target.value) })}
                    />
                  </label>
                  {!subscription && (
                    <label>
                      账号额度分组
                      <input value={config.account} onChange={(e) => change({ account: e.target.value })} />
                    </label>
                  )}
                </div>
                {subscription && (
                  <p className="field-help">
                    订阅输出预算用于请求前预留，完成后按实际 Token
                    结算。模型步骤完成后显示文本，工具和文件预览仍由 Elysia 更新。
                  </p>
                )}
                <button
                  ref={advancedToggle}
                  className="text-button"
                  aria-expanded={advanced !== null}
                  onClick={() => setAdvanced(advanced === null ? advancedSource : null)}
                >
                  {advanced === null
                    ? '编辑缓存和价格 JSON'
                    : advancedDirty
                      ? '舍弃未应用的 JSON'
                      : '收起 JSON 编辑'}
                </button>
                {advanced !== null && (
                  <>
                    <textarea
                      className="code-input"
                      aria-label="缓存和价格 JSON"
                      rows={10}
                      value={advanced}
                      onChange={(e) => setAdvanced(e.target.value)}
                    />
                    <button
                      className="secondary"
                      onClick={() => {
                        try {
                          const value = JSON.parse(advanced);
                          change({ cache: value.cache, prices: subscription ? null : value.prices });
                          setAdvanced(null);
                          advancedToggle.current?.focus();
                          setError('');
                        } catch {
                          setError('高级配置不是有效 JSON');
                        }
                      }}
                    >
                      应用到表单
                    </button>
                  </>
                )}
              </details>
              <p className="field-help">
                新任务选择已验证的配置。保存、复制和删除不会改变已启动任务的模型绑定。连接检查会发起一次短请求。
              </p>
              {error && (
                <p
                  className="provider-error provider-feedback-reading"
                  role="alert"
                  ref={errorRefReader}
                  aria-label="模型连接操作失败全文"
                >
                  {error}
                </p>
              )}
              {notice && (
                <p
                  className="connection-notice provider-feedback-reading"
                  role="status"
                  ref={observeReadingOverflow}
                  aria-label="模型连接操作反馈全文"
                >
                  {notice}
                </p>
              )}
              <ActionBar className="provider-footer">
                <span>
                  {busy
                    ? '正在处理…'
                    : advancedDirty
                      ? '请先应用或舍弃高级 JSON 修改'
                      : dirty
                        ? '未保存'
                        : '已保存'}
                </span>
                <button
                  className={verifyUnavailable ? 'primary' : 'secondary'}
                  disabled={
                    busy ||
                    advancedDirty ||
                    !config.label.trim() ||
                    !config.model.trim() ||
                    (subscription && !config.subscriptionAccountId) ||
                    (subscription && !subscriptionReady) ||
                    !!retiredModelIssue ||
                    unsupportedApiModel
                  }
                  onClick={() => void save()}
                >
                  保存配置
                </button>
                <button
                  className={verifyUnavailable ? 'secondary' : 'primary'}
                  disabled={busy || verifyUnavailable}
                  onClick={() => void verify()}
                >
                  验证实际调用
                </button>
                <button className="text-button" type="button" disabled={busy} onClick={requestClose}>
                  关闭设置
                </button>
              </ActionBar>
            </fieldset>
          )}
        </MotionContent>
      </div>
    </Modal>
  );
}
