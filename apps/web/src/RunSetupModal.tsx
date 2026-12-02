/**
 * 提供运行设置弹窗。
 * 收集原生或终端运行配置并复用模型、权限、上下文和执行策略校验，形成启动参数；运行创建和错误回执由外层处理。
 * EN: Provides run-creation setup UI. Collects native/terminal run configuration with shared model, permission, context, and execution-policy validation to form launch parameters; outer flows create runs and handle receipts.
 */
import { observeReadingOverflow } from './useOverflowFocusable';
import { Field } from './Field';
import { ActionBar } from './ActionBar';
import { ExecutionPolicySetup, executionPolicyIssue } from './ExecutionPolicySetup';
import type {
  ToolReviewPolicy,
  CommandBackendPolicy,
} from '../../../packages/contracts/src/execution-policy';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  AgentTerminalProfile,
  Budget,
  Permissions,
  minimumContextWindowTokens,
  type ContextPolicy,
  type TerminalConnectionView,
} from '../../../packages/contracts/src/index';
import { ModelPicker, type ModelChoice, type SelectableProvider } from './ModelPicker';
import { ContextPolicyEditor, validContextPolicy } from './ContextPolicyEditor';
import { useSurfaceClient } from './SurfaceClientContext';
import { Modal } from './Modal';
import { Icon } from './Icon';
import { deferredPanel } from './DeferredPanel';
import { terminalPreset } from './TerminalPreset';
import { manageUsage } from './desktop';
import { NativeProjectDefaultsPanel } from './NativeProjectDefaults';
import type { NativeProjectDefaults } from '../../../packages/contracts/src/workflow';
import { RunConfirmation } from './RunConfirmation';
import { ReviewModelPolicy } from './ReviewModelPolicy';
import { PeerReviewSetup, peerReviewSetupIssue } from './PeerReviewSetup';
import type { PeerReviewPolicy } from '../../../packages/contracts/src/peer-review';
import { TaskRequirements, requirementLines, validRequirements } from './TaskRequirements';
import './workflow.css';
import './run-setup.css';
import type { RunSetupDraft } from './RunSetupDraft';
/**
 * 设置草稿由外层持久化；表单在提交前组合模型、权限、预算及可选审核策略。
 * EN: Outer state persists draft; combine model/permissions/budget/optional reviews only before submission.
 */
export type { RunSetupDraft } from './RunSetupDraft';
const TerminalSetup = deferredPanel(() => import('./TerminalSetup').then((m) => m.TerminalSetup), '终端设置');

/**
 * 组合一次任务创建的模型、上下文、权限、预算、交付要求和可选审核策略。
 * initial 只初始化本次草稿，changed 将后续修改交由外层持久化；创建时重新校验全部门禁。
 * 原生、独立聊天和终端分别采用不同校验与提交字段，终端配置在创建时形成独立快照。
 * 恢复草稿不能恢复同模型复核授权，该例外始终要求用户本次重新确认。
 * EN: Compose model/context/permissions/budget/requirements/reviews. initial initializes this form only; changed delegates persistence. Recheck all gates on creation. Native/chat/terminal use different fields and validation; freeze terminal profile at creation. Restored drafts never restore same-model exception authorization: require fresh confirmation.
 */
export function RunModal({
  providers,
  objective,
  kind,
  projectName,
  projectId,
  close,
  busy,
  submit,
  settings,
  initial,
  modelChoice,
  contextPolicy,
  terminalTemplate,
  terminalConnections = [],
  beforeForm,
  changed,
  submitDisabled = false,
  initialRequirements,
}: {
  providers: SelectableProvider[];
  objective: string;
  kind: 'task' | 'chat';
  projectName?: string;
  projectId?: string;
  close: () => void;
  busy: boolean;
  submit: (body: any, draft: RunSetupDraft) => void;
  settings: (draft: RunSetupDraft) => void;
  initial?: RunSetupDraft;
  modelChoice: ModelChoice;
  contextPolicy: ContextPolicy;
  terminalTemplate?: AgentTerminalProfile;
  terminalConnections?: TerminalConnectionView[];
  beforeForm?: ReactNode;
  changed?: (draft: RunSetupDraft) => void;
  submitDisabled?: boolean;
  initialRequirements?: { deliverables: string; acceptanceCriteria: string };
}) {
  const { surface: localSurface } = useSurfaceClient();
  const executionKind = localSurface === 'terminal' ? 'docker-agent' : 'native';
  const edited = useRef(!!initial);
  const [defaultsBusy, setDefaultsBusy] = useState(false);
  const [appliedDefaults, setAppliedDefaults] = useState<NativeProjectDefaults>();
  const [expanded, setExpanded] = useState(false);
  /**
   * 恢复的创建草稿不是已保存合同，必须重新明确确认。
   * EN: A restored creation draft is not a saved contract: require a fresh explicit confirmation.
   */
  const [allowSameModelReview, setAllowSameModelReview] = useState(false);
  const [reviewConfirmationPending, setReviewConfirmationPending] = useState(false);
  const [toolReview, setToolReview] = useState<ToolReviewPolicy | undefined>(initial?.toolReview);
  const [commandBackend, setCommandBackend] = useState<CommandBackendPolicy | undefined>(
    initial?.commandBackend,
  );
  const [peerReview, setPeerReview] = useState<PeerReviewPolicy | undefined>(initial?.peerReview);
  const [deliverables, setDeliverables] = useState(
    initial?.deliverables ?? initialRequirements?.deliverables ?? '',
  );
  const [acceptanceCriteria, setAcceptanceCriteria] = useState(
    initial?.acceptanceCriteria ?? initialRequirements?.acceptanceCriteria ?? '',
  );
  const [choice, setChoice] = useState<ModelChoice>(() => initial?.choice ?? modelChoice),
    [planMode, setPlanMode] = useState(initial?.planMode ?? true),
    [terminalProfile, setTerminalProfile] = useState<AgentTerminalProfile>(() =>
      structuredClone(initial?.terminalProfile ?? terminalTemplate ?? terminalPreset()),
    ),
    [modelReady, setModelReady] = useState(false),
    [context, setContext] = useState<ContextPolicy>(() => initial?.contextPolicy ?? contextPolicy),
    [write, setWrite] = useState(initial?.write ?? true),
    [exec, setExec] = useState(initial?.exec ?? true),
    [urls, setUrls] = useState(initial?.urls ?? ''),
    [inputs, setInputs] = useState(initial?.inputs ?? ''),
    [writePaths, setWritePaths] = useState(initial?.writePaths ?? '.'),
    [maxRequests, setMaxRequests] = useState(initial?.maxRequests ?? 80),
    [maxTokens, setMaxTokens] = useState(initial?.maxTokens ?? 500000),
    [maxCost, setMaxCost] = useState<number | null>(initial?.maxCost ?? null),
    [concurrency, setConcurrency] = useState(initial?.concurrency ?? 8);
  const selected = providers.find((p) => p.id === choice.providerId);
  const contextValid = validContextPolicy(
    context,
    selected ? minimumContextWindowTokens(selected) : 4096,
    selected?.contextLimit || 4096,
  );
  const chat = kind === 'chat';
  const terminal = !chat && executionKind === 'docker-agent';
  const executionPolicyReady =
    chat || terminal || !executionPolicyIssue(toolReview, commandBackend, providers);
  const peerReviewReady =
    chat || terminal || !peerReviewSetupIssue(peerReview, providers, choice.model ?? selected?.model ?? '');
  /**
   * 将多行交付或验收输入拆为去空白、非空条目，生成服务端数组字段。
   * EN: Splits multiline deliverable or acceptance input into trimmed nonempty entries for server array fields.
   */
  const lines = (s: string) =>
    s
      .split('\n')
      .map((v) => v.trim())
      .filter(Boolean);
  const permissionsValid =
    chat ||
    terminal ||
    Permissions.safeParse({
      read: true,
      write,
      exec,
      urls: lines(urls),
      writePaths: lines(writePaths),
    }).success;
  /**
   * “配置有效”与“需求/审核有效”分开计算，提交时必须全部满足，避免折叠区漏掉门禁。
   * EN: Compute configuration and requirement/review validity separately, requiring all even for collapsed regions.
   */
  const setupReady = terminal
    ? AgentTerminalProfile.safeParse(terminalProfile).success
    : modelReady &&
      contextValid &&
      permissionsValid &&
      Budget.safeParse({ maxRequests, maxTokens, maxCost }).success &&
      (chat || (concurrency >= 1 && concurrency <= 128 && Number.isInteger(concurrency)));
  const requirementsReady =
    chat || terminal || validRequirements(deliverables, acceptanceCriteria, !planMode);
  const compact = !chat && !terminal && !!appliedDefaults && setupReady && !expanded;
  /**
   * 向外层报告的完整草稿保留表单原值；转换为权限数组和执行合同只发生在提交时。
   * EN: Report complete raw form draft to parent; convert lines to permissions/contracts only on submit.
   */
  const currentDraft: RunSetupDraft = {
    choice,
    planMode,
    executionKind,
    terminalProfile,
    contextPolicy: context,
    write,
    exec,
    urls,
    inputs,
    writePaths,
    maxRequests,
    maxTokens,
    maxCost,
    concurrency,
    deliverables,
    acceptanceCriteria,
    allowSameModelReview,
    peerReview,
    toolReview,
    commandBackend,
  };
  const changedRef = useRef(changed);
  /**
   * 回调身份变化不应单独触发表单回写，使用 ref 取最新版回调而仅以表单字段作为 effect 依赖。
   * EN: Callback identity alone must not rewrite drafts; ref holds latest callback while effect depends on form fields.
   */
  changedRef.current = changed;
  useEffect(() => {
    changedRef.current?.(currentDraft);
  }, [
    choice,
    planMode,
    terminalProfile,
    context,
    write,
    exec,
    urls,
    inputs,
    writePaths,
    maxRequests,
    maxTokens,
    maxCost,
    concurrency,
    deliverables,
    acceptanceCriteria,
    allowSameModelReview,
    peerReview,
    toolReview,
    commandBackend,
  ]);
  /**
   * 载入项目默认只影响可复用配置；若用户已编辑则展开核对，执行权限仍由本次表单确认。
   * EN: Load reusable defaults only; if user edited, expand review. This form still confirms actual execution permissions.
   */
  const applyDefaults = (defaults: NativeProjectDefaults) => {
    setAppliedDefaults(defaults);
    if (edited.current) setExpanded(true);
    if (defaults.modelChoice) setChoice(defaults.modelChoice);
    if (defaults.contextPolicy) setContext(defaults.contextPolicy);
    setPlanMode(defaults.planMode);
    setMaxRequests(defaults.budget.maxRequests);
    setMaxTokens(defaults.budget.maxTokens);
    setMaxCost(defaults.budget.maxCost);
    setConcurrency(defaults.concurrency);
  };
  return (
    <Modal
      className="run-setup-modal"
      title={chat ? '新建独立对话' : '新建项目任务'}
      subtitle={chat ? '核对会话目标与模型后开始。' : '核对任务目标、执行配置与本次交付要求。'}
      close={close}
      busy={busy || defaultsBusy}
    >
      <form
        onChangeCapture={() => {
          edited.current = true;
        }}
        onSubmit={(e) => {
          e.preventDefault();
          /**
           * 在创建负载之前统一检查各个折叠区域的门禁，不能只依赖按钮 disabled 状态。
           * EN: Recheck every gate before payload construction instead of relying solely on disabled buttons.
           */
          if (
            busy ||
            defaultsBusy ||
            submitDisabled ||
            reviewConfirmationPending ||
            !setupReady ||
            !requirementsReady ||
            !peerReviewReady ||
            !executionPolicyReady ||
            !objective.trim() ||
            (localSurface === 'terminal' && chat)
          )
            return;
          edited.current = true;
          /**
           * 创建负载按入口显式构造：聊天无执行权限，终端冻结模板，原生任务保留本次细分授权。
           * EN: Build payload per surface: no execution permissions for chat, frozen profile for terminal, specific authorization for native tasks.
           */
          submit(
            {
              ...(terminal ? {} : { ...choice, contextPolicy: context }),
              planMode: terminal ? false : planMode,
              execution: terminal ? { kind: 'docker-agent', profile: terminalProfile } : { kind: 'native' },
              inputs: lines(inputs),
              ...(!chat && !terminal
                ? {
                    allowSameModelReview,
                    ...(peerReview ? { peerReview } : {}),
                    ...(toolReview ? { toolReview } : {}),
                    ...(commandBackend ? { commandBackend } : {}),
                    ...(allowSameModelReview ? { sameModelReviewConfirmed: true } : {}),
                    ...(requirementLines(deliverables).length
                      ? { deliverables: requirementLines(deliverables) }
                      : {}),
                    ...(requirementLines(acceptanceCriteria).length
                      ? { acceptanceCriteria: requirementLines(acceptanceCriteria) }
                      : {}),
                  }
                : {}),
              permissionProfile: chat
                ? { read: false, write: false, exec: false, urls: [], writePaths: [] }
                : terminal
                  ? { read: true, write: true, exec: true, urls: [], writePaths: ['.'] }
                  : { read: true, write, exec, urls: lines(urls), writePaths: lines(writePaths) },
              budget: { maxRequests, maxTokens, maxCost },
              /**
               * 此处形成新运行的累计限制；一次继续或重试不会据此自动重置旧运行限制。
               * EN: These are new-run cumulative limits; continuation/retry does not automatically reset an existing run.
               */
              limits: {
                maxDepth: chat ? 0 : 2,
                maxAgents: chat ? 1 : null,
                scheduling: terminal ? 'legacy' : 'async',
                concurrency: chat ? 1 : concurrency,
                toolConcurrency: 4,
                maxSteps: 20,
                maxMinutes: terminal ? Math.ceil(terminalProfile.timeoutMs / 60000) : 30,
              },
            },
            currentDraft,
          );
        }}
      >
        <div className="form-body">
          {beforeForm}
          {!compact && (
            <section className="run-setup-target" aria-label="本次任务目标">
              <h3>{chat ? '会话目标' : '任务目标'}</h3>
              {!chat && projectName && (
                <>
                  <p className="field-help">所属项目</p>
                  <p
                    className="run-setup-reading"
                    role="region"
                    aria-label="所属项目完整名称"
                    ref={observeReadingOverflow}
                  >
                    {projectName}
                  </p>
                </>
              )}
              <p className="field-help">目标全文</p>
              <p
                className="run-setup-reading workflow-prose"
                role="region"
                aria-label="本次执行目标"
                ref={observeReadingOverflow}
              >
                {objective}
              </p>
            </section>
          )}
          {!permissionsValid && (
            <p className="field-error" role="alert">
              网页授权须为有效 URL，最多 40 项；请核对本次执行范围后创建。
            </p>
          )}
          {compact && appliedDefaults && (
            <RunConfirmation
              projectName={projectName}
              objective={objective}
              value={currentDraft}
              defaults={appliedDefaults}
              providerLabel={selected?.label}
              adjust={() => {
                edited.current = true;
                setExpanded(true);
              }}
              disabled={busy}
            />
          )}
          {!chat && !terminal && (
            <ReviewModelPolicy
              allowed={allowSameModelReview}
              disabled={busy || defaultsBusy}
              change={setAllowSameModelReview}
              pendingChanged={setReviewConfirmationPending}
            />
          )}
          {!chat && !terminal && (
            <PeerReviewSetup
              value={peerReview}
              providers={providers}
              executionModel={choice.model ?? selected?.model ?? ''}
              disabled={busy || defaultsBusy}
              change={setPeerReview}
            />
          )}
          {!chat && !terminal && (
            <ExecutionPolicySetup
              review={toolReview}
              backend={commandBackend}
              providers={providers}
              disabled={busy || defaultsBusy}
              onReview={setToolReview}
              onBackend={setCommandBackend}
            />
          )}
          {!chat && !terminal && (
            <TaskRequirements
              deliverables={deliverables}
              criteria={acceptanceCriteria}
              required={!planMode}
              disabled={busy}
              change={(field, value) => {
                edited.current = true;
                if (field === 'deliverables') setDeliverables(value);
                else setAcceptanceCriteria(value);
              }}
            />
          )}
          <div hidden={compact}>
            {!chat && !terminal && projectId && (
              <NativeProjectDefaultsPanel
                projectId={projectId}
                value={{
                  modelChoice: choice,
                  contextPolicy: context,
                  planMode,
                  budget: { maxRequests, maxTokens, maxCost },
                  concurrency,
                }}
                canSave={!busy && setupReady}
                edited={() => edited.current || busy}
                apply={applyDefaults}
                activity={setDefaultsBusy}
              />
            )}
            <p className="field-help">
              {chat
                ? '选择会话模型后开始聊天。独立对话可使用技能说明；处理项目文件和生成附件时，在项目下新建任务。'
                : terminal
                  ? '确认终端配置后，在独立 Docker 任务目录中执行。'
                  : '确认模型、计划模式与授权范围。'}
            </p>
            {!chat && !terminal && (
              <>
                <label className="check-label">
                  <input
                    type="checkbox"
                    role="switch"
                    aria-label="计划模式"
                    checked={planMode}
                    disabled={busy}
                    onChange={(e) => setPlanMode(e.target.checked)}
                  />
                  计划模式
                </label>
                <p className="field-help">
                  {planMode
                    ? '先生成计划，确认具体版本后执行。'
                    : '创建任务即授权在下方权限和预算内执行，仍需提供验收证据。'}
                </p>
              </>
            )}
            {terminal ? (
              <>
                <label>
                  API 连接
                  <select
                    aria-label="任务 API 连接"
                    value={
                      terminalProfile.connectionId === null
                        ? 'environment'
                        : terminalProfile.connectionId || ''
                    }
                    disabled={busy}
                    onChange={(event) => {
                      const { connection: _frozen, connectionId: _old, ...clean } = terminalProfile;
                      setTerminalProfile({
                        ...clean,
                        ...(event.target.value
                          ? { connectionId: event.target.value === 'environment' ? null : event.target.value }
                          : {}),
                      });
                    }}
                  >
                    <option value="">使用默认连接</option>
                    <option value="environment">仅使用模板环境变量</option>
                    {terminalConnections
                      .filter(
                        (connection) =>
                          terminalProfile.agent === 'custom' ||
                          (terminalProfile.agent === 'codex'
                            ? connection.protocol === 'openai-responses'
                            : terminalProfile.agent === 'gemini'
                              ? connection.protocol === 'gemini'
                              : connection.protocol === 'anthropic-messages'),
                      )
                      .map((connection) => (
                        <option key={connection.id} value={connection.id}>
                          {connection.name} · {connection.model}
                        </option>
                      ))}
                  </select>
                </label>
                <p className="field-help">
                  连接在创建任务时固定。CLI 安装、API 连接和项目默认配置可在终端管理中调整。
                </p>
                <details>
                  <summary>终端参数</summary>
                  <TerminalSetup value={terminalProfile} change={setTerminalProfile} disabled={busy} />
                </details>
              </>
            ) : (
              <>
                <ModelPicker
                  providers={providers}
                  value={choice}
                  change={(next) => {
                    edited.current = true;
                    setChoice(next);
                  }}
                  ready={setModelReady}
                  disabled={busy}
                  label={chat ? '会话模型连接' : '总代理连接'}
                  preserveInvalid
                />
                <details className="context-compact-setup">
                  <summary>上下文窗口 · {context.mode === 'manual' ? '手动分配' : '托管'}</summary>
                  <ContextPolicyEditor
                    value={context}
                    change={(next) => {
                      edited.current = true;
                      setContext(next);
                    }}
                    minimumWindowTokens={selected ? minimumContextWindowTokens(selected) : 4096}
                    providerLimit={selected?.contextLimit || 4096}
                    disabled={busy || !selected}
                  />
                </details>
                {['chatgpt', 'codex'].includes(selected?.authMode || '') && (
                  <p className="field-help">
                    正在使用 ChatGPT 订阅 ·{' '}
                    <button type="button" className="text-button" disabled={busy} onClick={manageUsage}>
                      管理用量
                    </button>
                  </p>
                )}
                {(!selected?.keyConfigured || selected.checkedRevision !== selected.revision) && (
                  <div className="inline-warning">
                    请先连接并验证一个可用模型。
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        if (busy) return;
                        settings(currentDraft);
                      }}
                    >
                      前往模型设置
                    </button>
                  </div>
                )}
              </>
            )}
            {!chat && !terminal && (
              <>
                <Field label="补充资料路径（可选，每行一项）">
                  {(field) => (
                    <textarea
                      {...field}
                      value={inputs}
                      disabled={busy}
                      onChange={(e) => setInputs(e.target.value)}
                      placeholder="已可读取整个项目目录；可在此指定重点文件"
                      rows={2}
                    />
                  )}
                </Field>
                <details className="permission-card">
                  <summary>
                    执行范围 · 项目内读取{write ? ' · 任务目录写入' : ''}
                    {exec ? ' · 命令执行' : ''} · {lines(urls).length} 个网页
                  </summary>
                  <label className="check-label">
                    <input type="checkbox" checked readOnly disabled={busy} />
                    项目内读取
                  </label>
                  <label className="check-label">
                    <input
                      type="checkbox"
                      checked={write}
                      disabled={busy}
                      onChange={(e) => setWrite(e.target.checked)}
                    />
                    任务目录写入
                  </label>
                  {write && (
                    <label>
                      允许写入的相对目录
                      <textarea
                        rows={1}
                        value={writePaths}
                        disabled={busy}
                        onChange={(e) => setWritePaths(e.target.value)}
                      />
                    </label>
                  )}
                  <label className="check-label">
                    <input
                      type="checkbox"
                      checked={exec}
                      disabled={busy}
                      onChange={(e) => setExec(e.target.checked)}
                    />
                    命令执行（当前系统用户权限）
                  </label>
                  <label>
                    授权网页 URL（每行一项）
                    <textarea
                      value={urls}
                      disabled={busy}
                      onChange={(e) => setUrls(e.target.value)}
                      rows={2}
                      placeholder="https://…"
                    />
                  </label>
                </details>
              </>
            )}
            {!terminal && (
              <div className="form-columns">
                <Field label="模型请求上限">
                  {(field) => (
                    <input
                      {...field}
                      type="number"
                      min={1}
                      value={maxRequests}
                      disabled={busy}
                      onChange={(e) => setMaxRequests(Number(e.target.value))}
                    />
                  )}
                </Field>
                <Field label="Token 上限">
                  {(field) => (
                    <input
                      {...field}
                      type="number"
                      min={1000}
                      value={maxTokens}
                      disabled={busy}
                      onChange={(e) => setMaxTokens(Number(e.target.value))}
                    />
                  )}
                </Field>
                {maxCost !== null && (
                  <label>
                    费用预算
                    <input
                      aria-label="费用预算"
                      type="number"
                      min={0.000001}
                      step="any"
                      value={maxCost}
                      disabled={busy}
                      onChange={(event) => setMaxCost(event.target.value ? Number(event.target.value) : null)}
                    />
                    <span className="field-help">
                      价格未知时仍受请求与 Token 上限限制；清空可移除金额上限。
                    </span>
                  </label>
                )}
                {!chat && (
                  <label>
                    同时驻留代理
                    <input
                      type="number"
                      min={1}
                      max={128}
                      value={concurrency}
                      disabled={busy}
                      onChange={(e) => setConcurrency(Number(e.target.value))}
                    />
                  </label>
                )}
              </div>
            )}
            <p className="field-help">
              {chat
                ? '普通回复后等待你继续。调用与 Token 按会话预算累计。'
                : terminal
                  ? '只映射独立任务目录；不会修改项目主目录或自动发布。'
                  : `${planMode ? '接受计划后' : '创建后'}执行。代理总数不设固定上限，按额度排队。递归深度 2，最长 30 分钟。`}
            </p>
          </div>
          {appliedDefaults && expanded && setupReady && (
            <button type="button" className="text-button" disabled={busy} onClick={() => setExpanded(false)}>
              返回配置确认
            </button>
          )}
        </div>
        <ActionBar className="modal-footer">
          <button type="button" className="secondary" disabled={busy || defaultsBusy} onClick={close}>
            返回
          </button>
          <button
            className="primary"
            disabled={
              busy ||
              defaultsBusy ||
              submitDisabled ||
              reviewConfirmationPending ||
              !setupReady ||
              !requirementsReady ||
              !peerReviewReady ||
              !executionPolicyReady ||
              !objective.trim()
            }
          >
            {busy
              ? '正在创建…'
              : chat
                ? '开始对话'
                : terminal
                  ? '创建 Docker 任务'
                  : planMode
                    ? '生成约定与计划'
                    : '开始执行'}
            <Icon name="arrow" size={15} />
          </button>
        </ActionBar>
      </form>
    </Modal>
  );
}
