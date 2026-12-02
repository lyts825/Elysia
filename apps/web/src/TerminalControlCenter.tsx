/**
 * 组织终端任务控制与相关操作。
 *
 * EN: Coordinates terminal control and related actions.
 *
 * 本模块组织应用、连接、项目偏好、模板及数据维护区域，分别跟踪读取状态、版本基线和脏草稿；操作门闩统一忙碌反馈，配置与安装等实际变更通过 API 完成。
 * EN: Coordinates apps, connections, project preferences, templates, and maintenance with separate read states, revision baselines, and dirty drafts. A submission latch centralizes busy feedback while APIs perform configuration/installation changes.
 */
import { ErrorBlock } from './ErrorBlock';
import { Notice } from './Notice';
import { EmptyState } from './EmptyState';
import { ActionBar } from './ActionBar';
import { Activity, useEffect, useId, useRef, useState } from 'react';
import {
  SurfaceTerminalSettings,
  TerminalConnectionWrite,
  type Project,
  type TerminalAppId,
  type TerminalConnectionProtocol,
  type TerminalConnectionView,
  type TerminalControlOverview,
  type TerminalControlApps,
  type TerminalProjectPreferences,
  type TerminalCliInstallationJob,
} from '../../../packages/contracts/src/index';
import { useSurfaceClient } from './SurfaceClientContext';
import { Modal } from './Modal';
import { Icon } from './Icon';
import { TerminalSettings } from './TerminalSettings';
import { TerminalConnectionChecks } from './TerminalConnectionChecks';
import { TerminalDiagnostics, type TerminalDiagnosticRepair } from './TerminalDiagnostics';
import { TerminalInstallHistory, installationPhase, InstallationElapsed } from './TerminalInstallHistory';
import { TerminalDataMaintenance } from './TerminalDataMaintenance';
import type { TerminalCliCapability } from '../../../packages/contracts/src/terminal-runtime';
import type { TerminalCliInstallRepair } from '../../../packages/contracts/src/cli-installation';
import { TerminalInstallFailure } from './TerminalInstallFailure';
import './terminal-control.css';

type CliStatus = { available: boolean; installed: boolean | null; version?: string; message: string };
const readRegions = ['control', 'installations', 'preferences', 'settings', 'capabilities'] as const;
type ReadRegion = (typeof readRegions)[number];
type ReadState = { loading: boolean; loaded: boolean; error: string };
const readLabels: Record<ReadRegion, string> = {
  control: '应用与 API 连接',
  installations: '安装任务',
  preferences: '项目默认',
  settings: '终端模板',
  capabilities: 'CLI 能力',
};
type ConnectionDraft = {
  id: string;
  revision: number;
  name: string;
  protocol: TerminalConnectionProtocol;
  baseUrl: string;
  model: string;
  credentialMode: 'environment' | 'vault';
  apiKeyEnv: string;
  apiKey: string;
};
const presets = [
  {
    name: 'OpenAI',
    protocol: 'openai-responses',
    baseUrl: 'https://api.openai.com/v1',
    model: '',
    apiKeyEnv: 'OPENAI_API_KEY',
  },
  {
    name: 'DeepSeek · DSH',
    protocol: 'anthropic-messages',
    baseUrl: 'https://api.deepseek.com/anthropic',
    model: 'deepseek-flash',
    apiKeyEnv: 'DEEPSEEK_API_KEY',
  },
  {
    name: 'Anthropic',
    protocol: 'anthropic-messages',
    baseUrl: 'https://api.anthropic.com',
    model: '',
    apiKeyEnv: 'ANTHROPIC_API_KEY',
  },
  {
    name: 'Gemini',
    protocol: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com',
    model: '',
    apiKeyEnv: 'GEMINI_API_KEY',
  },
  {
    name: '自定义',
    protocol: 'openai-responses',
    baseUrl: '',
    model: '',
    apiKeyEnv: 'ELYSIA_TERMINAL_API_KEY',
  },
] as const;
const protocolLabels: Record<TerminalConnectionProtocol, string> = {
  'openai-responses': 'OpenAI Responses',
  'openai-chat': 'OpenAI Chat Completions',
  'anthropic-messages': 'Anthropic Messages',
  gemini: 'Gemini API',
};
/**
 * 从未知失败生成界面提示，保留 Error 的原始说明；不把异常转换成成功或修改操作状态。
 * EN: Produces UI feedback from unknown failures, preserving Error messages without converting failures to success or changing operation state.
 */
const message = (error: unknown) => (error instanceof Error ? error.message : '操作未完成，请重试。');
/**
 * 新建连接只有本地身份和空密钥，应用预设不代表已建立或验证远端连接。
 *
 * EN: New connections contain a local ID and empty secret only; applying a preset does not establish or verify a remote connection.
 */
const newConnection = (index = 0): ConnectionDraft => ({
  id: crypto.randomUUID(),
  revision: 0,
  ...presets[index],
  credentialMode: 'vault',
  apiKey: '',
});
/**
 * 从安全视图生成表单草稿；服务端不会返回原始密钥，因此 apiKey 始终从空值开始。
 *
 * EN: Builds a form draft from the safe view; the server never returns raw secrets, so apiKey starts empty.
 */
const connectionDraft = (item: TerminalConnectionView): ConnectionDraft => ({
  id: item.id,
  revision: item.revision,
  name: item.name,
  protocol: item.protocol,
  baseUrl: item.baseUrl,
  model: item.model,
  credentialMode: item.auth.kind,
  apiKeyEnv: item.auth.kind === 'environment' ? item.auth.env : 'ELYSIA_TERMINAL_API_KEY',
  apiKey: '',
});
/**
 * 规范化可编辑字段用于脏检查；本机存储模式忽略环境变量名，密钥输入去除首尾空白。
 *
 * EN: Normalizes editable fields for dirty checking; vault mode ignores env names and secret inputs are trimmed.
 */
const connectionValues = (draft: ConnectionDraft | null) =>
  draft &&
  JSON.stringify({
    name: draft.name,
    protocol: draft.protocol,
    baseUrl: draft.baseUrl,
    model: draft.model,
    credentialMode: draft.credentialMode,
    apiKeyEnv: draft.credentialMode === 'environment' ? draft.apiKeyEnv : '',
    apiKey: draft.apiKey.trim(),
  });
/**
 * 只比较项目可编辑选择，排除 revision 等服务端元数据，避免误报未保存修改。
 *
 * EN: Compares editable project choices only, excluding revision/server metadata to avoid false dirty state.
 */
const preferenceValues = (value: TerminalProjectPreferences | null) =>
  value && JSON.stringify({ defaultProfileId: value.defaultProfileId, connectionId: value.connectionId });
/**
 * 优先取该应用当前默认模板，否则回退同应用的首个模板，不跨应用借用配置。
 *
 * EN: Prefers the app default template, then the first template for that app; never borrows another app configuration.
 */
const appProfile = (settings: SurfaceTerminalSettings, appId: TerminalAppId) =>
  settings.profiles.find((profile) => profile.id === settings.defaultProfileId && profile.agent === appId) ||
  settings.profiles.find((profile) => profile.agent === appId);

/**
 * 组织终端应用、连接、项目偏好、模板及维护页面。
 * 各区域独立读取；连接、项目和模板草稿分别跟踪未保存状态。
 *
 * EN: Coordinates apps, connections, project preferences, templates, and maintenance. Regions read independently and each form separately tracks unsaved state.
 */
export function TerminalControlCenter({
  initial,
  initialTab = 'apps',
  initialConnectionId,
  initialProfileId,
  project,
  close,
  updated,
  activity,
  controlUpdated,
}: {
  initial: SurfaceTerminalSettings;
  initialTab?: 'apps' | 'connections' | 'project' | 'templates';
  initialConnectionId?: string;
  initialProfileId?: string;
  project?: Project;
  close: () => void;
  updated: (settings: SurfaceTerminalSettings) => void;
  activity: (busy: boolean) => void;
  controlUpdated: (overview: TerminalControlOverview, preferences?: TerminalProjectPreferences) => void;
}) {
  const { api, mutation } = useSurfaceClient();
  const [tab, setTab] = useState<'apps' | 'connections' | 'project' | 'templates' | 'maintenance'>(
    initialConnectionId ? 'connections' : initialProfileId ? 'templates' : initialTab,
  );
  const [initialFocus, setInitialFocus] = useState(() =>
    initialConnectionId
      ? { kind: 'connection' as const, id: initialConnectionId }
      : initialProfileId
        ? { kind: 'template' as const, id: initialProfileId }
        : undefined,
  );
  const [settingsRead, setSettingsRead] = useState(false);
  const [overview, setOverview] = useState<TerminalControlOverview | null>(null);
  const [settings, setSettings] = useState(initial);
  const [preferences, setPreferences] = useState<TerminalProjectPreferences | null>(null);
  const [projectDraft, setProjectDraft] = useState<TerminalProjectPreferences | null>(null);
  const [projectBaseline, setProjectBaseline] = useState<TerminalProjectPreferences | null>(null);
  const [draft, setDraft] = useState<ConnectionDraft | null>(null);
  const [connectionBaseline, setConnectionBaseline] = useState<ConnectionDraft | null>(null);
  const [templateVisited, setTemplateVisited] = useState(false);
  const [templateDirty, setTemplateDirty] = useState(false);
  const [pending, setPending] = useState<
    { kind: 'close' } | { kind: 'connection'; next: ConnectionDraft } | null
  >(null);
  const [applyTargets, setApplyTargets] = useState<Record<string, string>>({});
  const [jobs, setJobs] = useState<TerminalCliInstallationJob[]>([]);
  const [capabilities, setCapabilities] = useState<TerminalCliCapability[]>([]);
  const [statuses, setStatuses] = useState<
    Partial<Record<TerminalAppId, { key: string; result: CliStatus }>>
  >({});
  const [checking, setChecking] = useState<TerminalAppId | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  const [deleting, setDeleting] = useState<string | null>(null);
  const [versions, setVersions] = useState<Partial<Record<TerminalAppId, string>>>({});
  const [repairTarget, setRepairTarget] = useState<{
    target: TerminalDiagnosticRepair;
    origin: 'apps' | 'project';
    request: number;
  } | null>(null);
  const [recheck, setRecheck] = useState<{
    profileId: string;
    origin: 'apps' | 'project';
    request: number;
  } | null>(null);
  const content = useRef<HTMLDivElement>(null);
  const connectionName = useRef<HTMLInputElement>(null);
  const modelField = useRef<HTMLInputElement>(null);
  const continueEditing = useRef<HTMLButtonElement>(null);
  const operationError = useRef<HTMLParagraphElement>(null);
  const confirmationOrigin = useRef<HTMLElement | null>(null);
  const editorFocus = useRef(false);
  const submitting = useRef(false);
  const drafts = useRef({ projectDraft, projectBaseline });
  /**
   * 读取完成时使用最新草稿比较，不能靠请求发起时捕获的旧闭包判断用户是否有修改。
   *
   * EN: Read completion compares the latest draft ref, not a stale request-start closure, to avoid overwriting later edits.
   */
  drafts.current = { projectDraft, projectBaseline };
  const profileKeys = useRef<Partial<Record<TerminalAppId, string>>>({});
  const [reads, setReads] = useState<Record<ReadRegion, ReadState>>(
    () =>
      Object.fromEntries(
        readRegions.map((region) => [region, { loading: false, loaded: region === 'settings', error: '' }]),
      ) as Record<ReadRegion, ReadState>,
  );
  const readControllers = useRef<Partial<Record<ReadRegion, AbortController>>>({});
  const latestData = useRef({ overview, preferences });
  latestData.current = { overview, preferences };
  /**
   * 指纹同时含模板、应用绑定和连接 revision，配置来源变化后诊断结果必须重新检查。
   *
   * EN: The fingerprint includes template, app binding, and connection revision so source changes invalidate old diagnostics.
   */
  profileKeys.current = Object.fromEntries(
    (overview?.catalog || []).map((item) => {
      const binding = overview?.apps.entries.find((entry) => entry.id === item.id)?.connectionId;
      return [
        item.id,
        JSON.stringify([
          appProfile(settings, item.id) || item.preset,
          binding,
          overview?.connections.find((connection) => connection.id === binding)?.revision,
        ]),
      ];
    }),
  );
  const panelId = useId(),
    tabPrefix = useId();
  /**
   * 读取一个独立区域并维护其加载和错误状态；同一区域的新请求会取消旧请求。
   * 更新项目偏好时保留已修改的本地草稿，避免刷新覆盖用户输入。
   *
   * EN: Reads an independent region with loading/error state, cancelling older reads of that region. Project refreshes preserve dirty local drafts.
   */
  async function readRegion(region: ReadRegion, signal?: AbortSignal) {
    readControllers.current[region]?.abort();
    const controller = new AbortController();
    readControllers.current[region] = controller;
    /**
     * 将调用方取消信号转发给本区域读取；监听器在 finally 移除，以免旧请求继续关联后续操作。
     * EN: Forwards caller cancellation to this region's read; finally removes the listener to avoid retaining an old request association.
     */
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) controller.abort();
    setReads((current) => ({ ...current, [region]: { ...current[region], loading: true, error: '' } }));
    try {
      let value: unknown;
      if (region === 'preferences' && !project) value = null;
      else {
        const path =
          region === 'control'
            ? '/terminal/control'
            : region === 'installations'
              ? '/terminal/control/installations?latest=true'
              : region === 'preferences'
                ? `/terminal/control/projects/${project!.id}/preferences`
                : region === 'settings'
                  ? '/terminal/settings'
                  : '/terminal/capabilities';
        value = await api(path, undefined, undefined, controller.signal);
      }
      if (controller.signal.aborted || readControllers.current[region] !== controller) return;
      if (region === 'control') {
        const control = value as TerminalControlOverview;
        latestData.current.overview = control;
        setOverview(control);
        controlUpdated(control, latestData.current.preferences ?? undefined);
      } else if (region === 'installations') setJobs(value as TerminalCliInstallationJob[]);
      else if (region === 'settings') {
        savedSettings(value as SurfaceTerminalSettings);
        setSettingsRead(true);
      } else if (region === 'capabilities') setCapabilities(value as TerminalCliCapability[]);
      else {
        const prefs = value as TerminalProjectPreferences | null;
        latestData.current.preferences = prefs;
        setPreferences(prefs);
        if (
          !drafts.current.projectDraft ||
          preferenceValues(drafts.current.projectDraft) === preferenceValues(drafts.current.projectBaseline)
        ) {
          setProjectDraft(prefs);
          setProjectBaseline(prefs);
        }
        if (latestData.current.overview) controlUpdated(latestData.current.overview, prefs ?? undefined);
      }
      setReads((current) => ({ ...current, [region]: { loading: false, loaded: true, error: '' } }));
      return value;
    } catch (issue) {
      if (!controller.signal.aborted && readControllers.current[region] === controller)
        setReads((current) => ({
          ...current,
          [region]: { ...current[region], loading: false, error: message(issue) },
        }));
    } finally {
      signal?.removeEventListener('abort', abort);
      if (readControllers.current[region] === controller) delete readControllers.current[region];
    }
  }
  /**
   * 并发读取各区域；单个区域失败不阻止其他区域显示。
   *
   * EN: Reads regions concurrently; one failure does not prevent other regions from displaying.
   */
  async function load(signal?: AbortSignal) {
    const values = await Promise.allSettled(readRegions.map((region) => readRegion(region, signal)));
    const prefs = values[2];
    return prefs.status === 'fulfilled'
      ? (prefs.value as TerminalProjectPreferences | null | undefined)
      : undefined;
  }
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => {
      controller.abort();
      for (const reader of Object.values(readControllers.current)) reader?.abort();
    };
  }, [project?.id]);
  const running = jobs.some((job) => job.status === 'running');
  /**
   * 只在安装进行中轮询；一次读取结束后再安排下一次，避免慢请求重叠。
   *
   * EN: Polls only during installation and schedules after the prior read finishes to prevent overlap.
   */
  useEffect(() => {
    if (!running) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    /**
     * 读取安装任务并在结束后延迟安排下一轮；失败更新区域错误，已取消时不再安排定时器。
     * EN: Reads installation jobs and schedules the next round after completion; failures update the region error and cancellation prevents rescheduling.
     */
    const poll = async () => {
      try {
        await readRegion('installations', controller.signal);
      } catch (issue) {
        if (!controller.signal.aborted)
          setReads((current) => ({
            ...current,
            installations: { ...current.installations, loading: false, error: message(issue) },
          }));
      }
      if (!controller.signal.aborted) timer = setTimeout(poll, 1800);
    };
    timer = setTimeout(poll, 1000);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [running, api]);
  /**
   * 防止重复提交，并统一向上报告操作中的忙碌状态和错误。
   *
   * EN: Blocks duplicate submissions and reports busy/error state consistently to the parent.
   */
  async function perform(action: () => Promise<unknown>) {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    activity(true);
    setError('');
    setNotice('');
    try {
      await action();
    } catch (issue) {
      setError(message(issue));
    } finally {
      submitting.current = false;
      setBusy(false);
      activity(false);
    }
  }
  /**
   * 按应用设置修订保存默认应用和连接绑定，再重读由服务端同步生成的终端模板。
   *
   * EN: Saves app defaults/bindings against their revision, then rereads templates synchronized by the server.
   */
  async function saveApps(next: TerminalControlApps) {
    if (!overview) return;
    const apps = await mutation<TerminalControlApps>(
      '/terminal/control/apps',
      {
        expectedRevision: overview.apps.revision,
        defaultAppId: next.defaultAppId,
        entries: next.entries,
      },
      'PUT',
    );
    const control = { ...overview, apps };
    setOverview(control);
    savedSettings(await api<SurfaceTerminalSettings>('/terminal/settings'));
    controlUpdated(control);
  }
  /**
   * 所有模板保存都通过此入口同步本面板和外层任务创建器的配置。
   *
   * EN: Synchronizes every template save into this panel and the outer task creator.
   */
  function savedSettings(next: SurfaceTerminalSettings) {
    setSettings(next);
    updated(next);
  }
  const selectedConnection = overview?.connections.find((item) => item.id === draft?.id);
  const connectionDirty = connectionValues(draft) !== connectionValues(connectionBaseline);
  const projectDirty = preferenceValues(projectDraft) !== preferenceValues(projectBaseline);
  useEffect(() => {
    if (pending?.kind === 'close' && !connectionDirty && !projectDirty && !templateDirty) setPending(null);
  }, [pending, connectionDirty, projectDirty, templateDirty]);
  /**
   * 建立新编辑基线；只有明确切换或已确认保存时调用，刷新不得覆盖脏草稿。
   *
   * EN: Creates a new edit baseline only after explicit switching or confirmed save; refreshes must not overwrite dirty drafts.
   */
  function replaceConnection(next: ConnectionDraft) {
    setDraft(next);
    setConnectionBaseline(next);
    setDeleting(null);
    setPending(null);
  }
  /**
   * 切换连接时先检查未保存的连接草稿；有修改则等待用户处理。
   *
   * EN: Connection switches first protect unsaved changes and wait for user handling when dirty.
   */
  function selectConnection(next: ConnectionDraft, focusEditor = false) {
    if (busy) return;
    setInitialFocus(undefined);
    if (next.id === draft?.id) return;
    if (connectionDirty) {
      confirmationOrigin.current = document.activeElement as HTMLElement;
      setPending({ kind: 'connection', next });
    } else {
      editorFocus.current = focusEditor;
      replaceConnection(next);
    }
  }
  /**
   * 汇总连接、项目和模板三处脏状态，任意未保存内容都需要离开确认。
   *
   * EN: Combines dirty state from connection/project/template editors; any unsaved form requires leave confirmation.
   */
  function requestClose() {
    if (busy) return;
    if (connectionDirty || projectDirty || templateDirty) {
      confirmationOrigin.current = document.activeElement as HTMLElement;
      setPending({ kind: 'close' });
    } else close();
  }
  useEffect(() => {
    if (pending) continueEditing.current?.focus();
    else if (editorFocus.current && tab === 'connections' && draft) {
      editorFocus.current = false;
      connectionName.current?.focus();
    }
  }, [pending, draft?.id, tab]);
  useEffect(() => {
    if (error && !busy) operationError.current?.focus();
  }, [error, busy]);
  /**
   * 分类切换仅清除操作反馈，保留各表单草稿；模板首次访问后保持挂载以保留编辑状态。
   *
   * EN: Tab changes clear operation feedback but preserve form drafts; visited templates remain mounted to retain edits.
   */
  function selectTab(next: typeof tab) {
    setInitialFocus(undefined);
    if (next === 'templates') setTemplateVisited(true);
    setTab(next);
    setError('');
    setNotice('');
  }
  /**
   * 把安装失败的可修复原因映射到版本字段、检查按钮或模板，不自动重新安装。
   *
   * EN: Maps install repair guidance to version/check/template controls without automatically reinstalling.
   */
  function repairInstallation(job: TerminalCliInstallationJob, action: TerminalCliInstallRepair) {
    if (busy || running) return;
    if (action === 'template') {
      const profile =
        settings.profiles.find((value) => value.id === job.profileId && value.agent === job.appId) ||
        appProfile(settings, job.appId);
      if (profile) repairDiagnostic({ kind: 'template', profileId: profile.id, appId: job.appId }, 'apps');
      else selectTab('templates');
      return;
    }
    const row = content.current?.querySelector<HTMLElement>(`[data-app="${job.appId}"]`);
    if (action === 'version') {
      const options = content.current?.querySelector<HTMLDetailsElement>('.cli-install-options');
      if (options) options.open = true;
      const field = options?.querySelector<HTMLInputElement>(`[data-cli-version="${job.appId}"]`);
      field?.scrollIntoView({ block: 'center' });
      field?.focus();
    } else if (action === 'check') {
      const check = row?.querySelector<HTMLButtonElement>('[data-cli-check]');
      if (check && !check.disabled) check.click();
    } else {
      const install = row?.querySelector<HTMLButtonElement>('[data-cli-install]');
      row?.scrollIntoView({ block: 'center' });
      install?.focus();
      setNotice('请检查网络和 Docker 后，点击该应用的安装或更新按钮重试。');
    }
  }
  /**
   * 保存诊断来源与修复目标，切换到对应编辑页；修复完成后可回到原模板重新核对。
   *
   * EN: Retains diagnosis origin/repair target and opens the editor; completing repair can return and recheck the original template.
   */
  function repairDiagnostic(target: TerminalDiagnosticRepair, origin: 'apps' | 'project') {
    setRepairTarget({ target, origin, request: Date.now() });
    if (target.kind === 'connection') {
      const connection = overview?.connections.find((entry) => entry.id === target.connectionId);
      if (connection) selectConnection(connectionDraft(connection));
      selectTab('connections');
    } else
      selectTab(target.kind === 'template' ? 'templates' : target.kind === 'project' ? 'project' : 'apps');
  }
  /**
   * 目标修复完成后返回来源页面，触发该模板的重新检查。
   *
   * EN: Returns to the diagnosis origin and requests a new check after the matching target is repaired.
   */
  function finishRepair(kind: TerminalDiagnosticRepair['kind'], connectionId?: string) {
    if (
      !repairTarget ||
      repairTarget.target.kind !== kind ||
      (kind === 'connection' && repairTarget.target.connectionId !== connectionId)
    )
      return;
    setRecheck({
      profileId: repairTarget.target.profileId,
      origin: repairTarget.origin,
      request: Date.now(),
    });
    setTab(repairTarget.origin);
    setRepairTarget(null);
  }
  useEffect(() => {
    if (tab === 'apps' && repairTarget?.target.kind === 'install') {
      const row = content.current?.querySelector<HTMLElement>(`[data-app="${repairTarget.target.appId}"]`);
      row?.scrollIntoView({ block: 'center' });
      row?.querySelector<HTMLButtonElement>('.cli-app-actions button')?.focus();
    }
  }, [tab, repairTarget]);
  useEffect(() => {
    if (selectedConnection && !connectionDirty && draft?.revision !== selectedConnection.revision)
      replaceConnection(connectionDraft(selectedConnection));
  }, [selectedConnection, connectionDirty, draft?.revision]);
  /**
   * 外部诊断定位等待目录读取成功后执行，不用尚未加载的空列表判定连接已删除。
   *
   * EN: External diagnosis navigation waits for a successful catalog read rather than treating an unloaded empty list as deletion.
   */
  useEffect(() => {
    if (
      initialFocus?.kind !== 'connection' ||
      busy ||
      !reads.control.loaded ||
      reads.control.loading ||
      reads.control.error
    )
      return;
    const target = overview?.connections.find((connection) => connection.id === initialFocus.id);
    if (target) selectConnection(connectionDraft(target));
  }, [initialFocus, overview, reads.control, busy]);
  /**
   * 提交体带连接修订；仅在本机存储模式且新输入非空时附上原始 API Key。
   *
   * EN: Payloads bind connection revision and include a raw key only when a new nonempty key is entered in vault mode.
   */
  const draftBody = draft
    ? {
        expectedRevision: draft.revision,
        connection: {
          name: draft.name,
          protocol: draft.protocol,
          baseUrl: draft.baseUrl,
          model: draft.model,
          credentialMode: draft.credentialMode,
          apiKeyEnv: draft.apiKeyEnv,
        },
        ...(draft.credentialMode === 'vault' && draft.apiKey.trim() ? { apiKey: draft.apiKey.trim() } : {}),
      }
    : null;
  /**
   * Schema 有效仍不代表已验证连接；本机存储模式还必须有新密钥或已有安全凭据。
   *
   * EN: Schema validity does not prove connectivity; vault mode also needs a new secret or an existing secure credential.
   */
  const validConnection =
    !!draftBody &&
    TerminalConnectionWrite.safeParse({ ...draftBody, commandId: crypto.randomUUID() }).success &&
    (draft?.credentialMode !== 'vault' || !!draft.apiKey.trim() || selectedConnection?.auth.kind === 'vault');
  const projectProfile =
    settings.profiles.find((entry) => entry.id === projectDraft?.defaultProfileId) ||
    settings.profiles.find((entry) => entry.id === settings.defaultProfileId) ||
    settings.profiles.find((entry) => entry.agent === overview?.apps.defaultAppId);
  const projectProtocols =
    overview?.catalog.find((entry) => entry.id === projectProfile?.agent)?.protocols || [];
  /**
   * 只显示当前分类依赖区域的读取错误，其他区域的独立失败不会阻塞当前表单。
   *
   * EN: Shows read errors only for regions needed by the current tab; unrelated region failures do not block the form.
   */
  const visibleRegions: ReadRegion[] =
    tab === 'apps'
      ? ['control', 'settings', 'installations', 'capabilities']
      : tab === 'connections'
        ? ['control']
        : tab === 'project'
          ? ['control', 'preferences', 'settings']
          : tab === 'templates'
            ? ['settings', 'control']
            : [];
  return (
    <Modal
      title="终端管理"
      subtitle="应用、API 连接与项目默认配置"
      close={requestClose}
      busy={busy}
      wide
      className="terminal-control-center"
    >
      <div className="terminal-control-tabs" role="tablist" aria-label="终端管理分类">
        {(
          [
            ['apps', '应用'],
            ['connections', 'API 连接'],
            ['project', '项目默认'],
            ['templates', '终端模板'],
            ['maintenance', '数据维护'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            id={`${tabPrefix}-${id}`}
            type="button"
            role="tab"
            aria-selected={tab === id}
            aria-controls={panelId}
            tabIndex={tab === id ? 0 : -1}
            disabled={busy}
            onClick={() => {
              selectTab(id);
            }}
            onKeyDown={(event) => {
              const tabs = ['apps', 'connections', 'project', 'templates', 'maintenance'] as const;
              const index = tabs.indexOf(tab);
              const target =
                event.key === 'ArrowRight'
                  ? tabs[(index + 1) % tabs.length]
                  : event.key === 'ArrowLeft'
                    ? tabs[(index + tabs.length - 1) % tabs.length]
                    : event.key === 'Home'
                      ? tabs[0]
                      : event.key === 'End'
                        ? tabs[tabs.length - 1]
                        : undefined;
              if (target) {
                event.preventDefault();
                selectTab(target);
                document.getElementById(`${tabPrefix}-${target}`)?.focus();
              }
            }}
          >
            {label}
          </button>
        ))}
      </div>
      {initialFocus?.kind === 'connection' &&
        reads.control.loaded &&
        !reads.control.loading &&
        !reads.control.error &&
        !overview?.connections.some((connection) => connection.id === initialFocus.id) && (
          <ErrorBlock
            structured
            title="终端连接定位提示"
            detail={
              <>
                <p className="inline-warning">
                  当前列表中未找到检查项对应的 API 连接，可能已删除。可重新读取连接记录，或手动选择其他连接。
                </p>
              </>
            }
            actions={
              <>
                <button className="secondary" disabled={busy} onClick={() => void readRegion('control')}>
                  重新读取连接记录
                </button>
              </>
            }
          />
        )}
      <div
        id={panelId}
        role="tabpanel"
        aria-labelledby={`${tabPrefix}-${tab}`}
        className={`terminal-control-content ${tab === 'templates' ? 'with-templates' : ''}`}
        ref={content}
      >
        {pending && (
          <div className="terminal-control-confirm" role="group" aria-label="未保存修改确认">
            <span>有未保存的修改。</span>
            <button
              ref={continueEditing}
              className="secondary"
              disabled={busy}
              onClick={() => {
                editorFocus.current = tab === 'connections';
                setPending(null);
                if (tab !== 'connections' && confirmationOrigin.current?.isConnected)
                  confirmationOrigin.current.focus();
              }}
            >
              继续编辑
            </button>
            <button
              className="secondary danger"
              disabled={busy}
              onClick={() => {
                if (pending.kind === 'close') close();
                else {
                  editorFocus.current = true;
                  replaceConnection(pending.next);
                }
              }}
            >
              {pending.kind === 'close' ? '放弃并关闭' : '放弃并切换'}
            </button>
          </div>
        )}
        {repairTarget && (
          <div className="terminal-diagnostic-return">
            <span>保存修复后将返回原诊断并重新检查本地配置；已有任务保持原配置。</span>
            <button
              type="button"
              className="text-button"
              disabled={busy}
              onClick={() => {
                setTab(repairTarget.origin);
                setRepairTarget(null);
              }}
            >
              返回诊断
            </button>
          </div>
        )}
        {error && (
          <ErrorBlock
            structured
            title="读取问题"
            detail={
              <>
                <p className="inline-warning" role="alert" ref={operationError} tabIndex={-1}>
                  {error}
                </p>
              </>
            }
            actions={
              <>
                <button className="secondary" disabled={busy} onClick={() => void perform(() => load())}>
                  刷新配置
                </button>
              </>
            }
          />
        )}
        {visibleRegions
          .filter((region) => reads[region].loading || reads[region].error)
          .map((region) => (
            <div className="terminal-control-read-error" key={region} data-terminal-read-region={region}>
              <p
                className={reads[region].error ? 'inline-warning' : 'field-help'}
                role={reads[region].error ? 'alert' : 'status'}
              >
                {readLabels[region]}
                {reads[region].loading ? '正在读取…' : `读取失败：${reads[region].error}`}
              </p>
              {reads[region].error && (
                <button
                  type="button"
                  className="secondary"
                  disabled={busy || reads[region].loading}
                  onClick={() => void readRegion(region)}
                >
                  重试{readLabels[region]}
                </button>
              )}
            </div>
          ))}
        {notice && (
          <Notice
            title={
              <>
                <Icon name="check" size={16} /> {notice}
              </>
            }
            role="status"
          />
        )}
        {!overview && ['apps', 'connections', 'project'].includes(tab) ? (
          <div className="terminal-control-loading">
            {reads.control.error ? '应用与 API 连接暂不可用，请重试此区域。' : '正在读取应用与 API 连接…'}
          </div>
        ) : tab === 'apps' && overview ? (
          <>
            <div className="terminal-control-heading">
              <div>
                <h3>终端应用</h3>
                <p>Codex CLI 和 DSH 已预设。在项目 Docker 环境中安装与运行。</p>
              </div>
              <span className="terminal-control-tag">独立工作台</span>
            </div>
            <div className="cli-app-list">
              {overview.catalog.map((item) => {
                const entry = overview.apps.entries.find((value) => value.id === item.id)!;
                const profile = appProfile(settings, item.id);
                const statusKey = profileKeys.current[item.id]!;
                const status = statuses[item.id]?.key === statusKey ? statuses[item.id]!.result : undefined;
                const job = jobs.find((value) => value.appId === item.id);
                const target = job?.profileId
                  ? settings.profiles.find((value) => value.id === job.profileId && value.agent === item.id)
                  : settings.profiles.find(
                      (value) => value.id === applyTargets[job?.id || ''] && value.agent === item.id,
                    ) || profile;
                const defaultApp =
                  settings.profiles.find((value) => value.id === settings.defaultProfileId)?.agent ===
                  item.id;
                const applied = !!job?.result && target?.image === job.result.image;
                const capability = capabilities.find((value) => value.appId === item.id);
                return (
                  <article key={item.id} className="cli-app-row" data-app={item.id}>
                    <span className={`cli-app-glyph ${item.id}`} aria-hidden="true">
                      {item.id === 'codex'
                        ? '⌘'
                        : item.id === 'dsh'
                          ? 'D'
                          : item.id === 'claude'
                            ? '✳'
                            : item.id === 'antigravity'
                              ? 'A'
                              : item.id === 'gemini'
                                ? '✦'
                                : '>_'}
                    </span>
                    <div className="cli-app-info">
                      <div className="cli-app-title">
                        <h4>{item.label}</h4>
                        {defaultApp && <span className="terminal-control-tag">默认</span>}
                      </div>
                      <p>{item.description}</p>
                      {capability && (
                        <details className="terminal-capabilities">
                          <summary>能力与验证状态</summary>
                          {(
                            [
                              ['execution', '执行'],
                              ['planning', '计划'],
                              ['resume', '原会话续接'],
                              ['usage', '用量'],
                            ] as const
                          ).map(([key, label]) => (
                            <p key={key}>
                              <strong>
                                {label} ·{' '}
                                {capability[key].status === 'unsupported'
                                  ? '未支持'
                                  : capability[key].status === 'unknown'
                                    ? '未知'
                                    : capability[key].status === 'conditional'
                                      ? '有条件支持'
                                      : '已支持'}
                              </strong>
                              <span>{capability[key].reason}</span>
                              <small>
                                {capability[key].realVerified ? '实际镜像已验证' : '实际镜像尚未验收'}
                              </small>
                            </p>
                          ))}
                        </details>
                      )}
                      <label className="cli-api-binding">
                        <span>API 连接</span>
                        <select
                          aria-label={`${item.label} API 连接`}
                          value={entry.connectionId || ''}
                          disabled={busy}
                          onChange={(event) =>
                            void perform(() =>
                              saveApps({
                                ...overview.apps,
                                entries: overview.apps.entries.map((value) =>
                                  value.id === item.id
                                    ? { ...value, connectionId: event.target.value || null }
                                    : value,
                                ),
                              }),
                            )
                          }
                        >
                          <option value="">模板环境变量</option>
                          {overview.connections
                            .filter((connection) => item.protocols.includes(connection.protocol))
                            .map((connection) => (
                              <option key={connection.id} value={connection.id}>
                                {connection.name}
                              </option>
                            ))}
                        </select>
                      </label>
                      {profile && (
                        <TerminalDiagnostics
                          profileId={profile.id}
                          repair={(target) => repairDiagnostic(target, 'apps')}
                          recheckRequest={
                            recheck?.origin === 'apps' && recheck.profileId === profile.id
                              ? recheck.request
                              : undefined
                          }
                          rechecked={() => setRecheck(null)}
                          configKey={JSON.stringify([
                            settings.revision,
                            overview.apps.revision,
                            overview.connections,
                          ])}
                          disabled={busy}
                        />
                      )}
                      <TerminalInstallHistory
                        appId={item.id}
                        settings={settings}
                        refreshKey={job ? `${job.id}:${job.revision}` : ''}
                        disabled={busy || running}
                        perform={perform}
                        saved={(next) => {
                          savedSettings(next);
                          finishRepair('install');
                          setNotice('历史镜像已恢复，供新任务使用。');
                        }}
                        repair={repairInstallation}
                      />
                    </div>
                    <div className="cli-app-version">
                      <span className={status?.available ? 'connected' : ''}>
                        {job?.status === 'running'
                          ? installationPhase(job)
                          : status?.version ||
                            (job?.status === 'completed' && job.result
                              ? `已构建 ${job.result.version}`
                              : '尚未检查')}
                      </span>
                      {status && <small>{status.message}</small>}
                      {job?.status === 'running' && <InstallationElapsed job={job} />}
                      {job?.status === 'cancelled' && <small>安装已取消</small>}
                      {job?.status === 'failed' && (
                        <TerminalInstallFailure
                          job={job}
                          disabled={busy || running}
                          repair={repairInstallation}
                        />
                      )}
                      {job?.status === 'completed' && !applied && (
                        <>
                          {!job.profileId && (
                            <select
                              aria-label={`${item.label} 镜像目标模板`}
                              value={target?.id || ''}
                              disabled={busy}
                              onChange={(event) =>
                                setApplyTargets((current) => ({ ...current, [job.id]: event.target.value }))
                              }
                            >
                              <option value="">先启用应用并选择模板</option>
                              {settings.profiles
                                .filter((value) => value.agent === item.id)
                                .map((value) => (
                                  <option key={value.id} value={value.id}>
                                    {value.label}
                                  </option>
                                ))}
                            </select>
                          )}
                          {job.profileId && !target && <small>原模板已删除，请重新安装。</small>}
                          <button
                            className="text-button"
                            disabled={busy || !target}
                            onClick={() =>
                              void perform(async () => {
                                const next = await mutation<SurfaceTerminalSettings>(
                                  `/terminal/control/installations/${job.id}/apply`,
                                  {
                                    profileId: target!.id,
                                    expectedRevision: settings.revision,
                                  },
                                );
                                /**
                                 * 安装成功与采用镜像分开；只有用户点击应用后才更新未来任务的模板。
                                 *
                                 * EN: Installation and adoption are separate; only explicit apply updates templates used by future tasks.
                                 */
                                savedSettings(next);
                                finishRepair('install');
                                setNotice('镜像已保存，供新任务使用。');
                              })
                            }
                          >
                            应用已安装镜像
                          </button>
                        </>
                      )}
                    </div>
                    <div className="cli-app-actions">
                      <button
                        className="secondary"
                        data-cli-check={item.id}
                        disabled={busy || !!checking || job?.status === 'running'}
                        onClick={async () => {
                          /**
                           * 只把结果关联到检查发起时的配置指纹，期间修改绑定后迟到结果作废。
                           *
                           * EN: Associates probe results with the original configuration fingerprint; late results are discarded after binding changes.
                           */
                          setChecking(item.id);
                          setError('');
                          try {
                            const result = await api<CliStatus>(
                              `/terminal/control/apps/${item.id}/check`,
                              profile ? { profileId: profile.id } : {},
                            );
                            if (profileKeys.current[item.id] === statusKey)
                              setStatuses((current) => ({
                                ...current,
                                [item.id]: { key: statusKey, result },
                              }));
                          } catch (issue) {
                            if (profileKeys.current[item.id] === statusKey) setError(message(issue));
                          } finally {
                            setChecking(null);
                          }
                        }}
                      >
                        {checking === item.id ? '检查中…' : '检查'}
                      </button>
                      {item.id !== 'custom' && (
                        <button
                          className="secondary"
                          data-cli-install={item.id}
                          disabled={busy || running || !reads.installations.loaded}
                          onClick={() =>
                            void perform(async () => {
                              const installed = await mutation<TerminalCliInstallationJob>(
                                `/terminal/control/apps/${item.id}/install`,
                                {
                                  ...(profile ? { profileId: profile.id } : {}),
                                  ...(versions[item.id]?.trim()
                                    ? { version: versions[item.id]!.trim() }
                                    : {}),
                                },
                              );
                              /**
                               * 这里只确认后台安装任务已建立，最终成功/失败由独立轮询与历史读取给出。
                               *
                               * EN: Only confirms that the background installation job was created; polling/history determine final success or failure.
                               */
                              setJobs((current) => [
                                installed,
                                ...current.filter((value) => value.id !== installed.id),
                              ]);
                              setNotice('安装已开始，可继续使用工作台。完成后应用新镜像。');
                            })
                          }
                        >
                          {job?.status === 'running'
                            ? '安装中…'
                            : status?.installed || applied
                              ? '更新'
                              : '安装'}
                        </button>
                      )}
                      {job?.status === 'running' && (
                        <button
                          className="secondary"
                          disabled={busy}
                          onClick={() =>
                            void perform(async () => {
                              const cancelled = await mutation<TerminalCliInstallationJob>(
                                `/terminal/control/installations/${job.id}/cancel`,
                                { expectedRevision: job.revision },
                              );
                              setJobs((current) =>
                                current.map((value) => (value.id === job.id ? cancelled : value)),
                              );
                              setNotice('安装已取消。');
                            })
                          }
                        >
                          取消安装
                        </button>
                      )}
                      <button
                        className="text-button"
                        disabled={busy || defaultApp}
                        onClick={() =>
                          void perform(async () => {
                            await saveApps({
                              ...overview.apps,
                              defaultAppId: item.id,
                              entries: overview.apps.entries.map((value) =>
                                value.id === item.id ? { ...value, visible: true } : value,
                              ),
                            });
                          })
                        }
                      >
                        {defaultApp ? '默认应用' : '设为默认'}
                      </button>
                    </div>
                    <label className="cli-visibility">
                      <span>显示</span>
                      <input
                        type="checkbox"
                        role="switch"
                        aria-label={`显示 ${item.label}`}
                        checked={entry.visible}
                        disabled={busy || defaultApp}
                        onChange={(event) => {
                          const visible = event.target.checked;
                          void perform(async () => {
                            await saveApps({
                              ...overview.apps,
                              entries: overview.apps.entries.map((value) =>
                                value.id === item.id ? { ...value, visible } : value,
                              ),
                            });
                          });
                        }}
                      />
                    </label>
                  </article>
                );
              })}
            </div>
            <details className="cli-install-options">
              <summary>安装选项</summary>
              <p className="field-help">留空使用内置固定版本；更新也创建新镜像。</p>
              <div className="form-columns">
                {overview.catalog
                  .filter((item) => item.id !== 'custom')
                  .map((item) => (
                    <label key={item.id}>
                      {item.label} 版本
                      <input
                        placeholder="内置版本"
                        data-cli-version={item.id}
                        value={versions[item.id] || ''}
                        disabled={busy || running}
                        onChange={(event) =>
                          setVersions((current) => ({ ...current, [item.id]: event.target.value }))
                        }
                      />
                    </label>
                  ))}
              </div>
            </details>
          </>
        ) : tab === 'connections' && overview ? (
          <div className="terminal-connection-layout">
            <aside className="terminal-connection-list">
              <div className="terminal-control-heading">
                <h3>API 连接</h3>
                <button
                  className="icon-button"
                  aria-label="新增 API 连接"
                  disabled={busy}
                  onClick={() => {
                    selectConnection(newConnection(), true);
                  }}
                >
                  <Icon name="plus" />
                </button>
              </div>
              <div className="terminal-connection-options" aria-label="已保存的 API 连接">
                {overview.connections.map((connection) => (
                  <button
                    type="button"
                    key={connection.id}
                    aria-current={draft?.id === connection.id ? 'true' : undefined}
                    data-connection-id={connection.id}
                    disabled={busy}
                    onClick={() => {
                      selectConnection(connectionDraft(connection), true);
                    }}
                  >
                    <strong>{connection.name}</strong>
                    <small>
                      {connection.keyConfigured ? '凭据已配置' : '待配置凭据'} ·{' '}
                      {protocolLabels[connection.protocol]}
                    </small>
                  </button>
                ))}
                {!overview.connections.length && (
                  <p className="field-help">添加连接后，可为各 CLI 单独选择。</p>
                )}
              </div>
            </aside>
            {!draft ? (
              <EmptyState
                title={<>连接你的模型服务</>}
                description={<>端点、模型和凭据集中管理。</>}
                action={
                  <>
                    <button className="primary" onClick={() => selectConnection(newConnection(), true)}>
                      添加 API 连接
                    </button>
                  </>
                }
              />
            ) : (
              <form
                className="terminal-connection-editor"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!validConnection) return;
                  void perform(async () => {
                    /**
                     * draftBody 绑定原连接 revision；成功后从安全返回值重建草稿，立即清除密钥输入。
                     *
                     * EN: draftBody binds the original revision; success rebuilds the draft from a safe view and clears the secret input.
                     */
                    const saved = await mutation<TerminalConnectionView>(
                      `/terminal/control/connections/${draft.id}`,
                      draftBody!,
                      'PUT',
                    );
                    const next = {
                      ...overview,
                      connections: [...overview.connections.filter((item) => item.id !== saved.id), saved],
                    };
                    setOverview(next);
                    replaceConnection(connectionDraft(saved));
                    controlUpdated(next);
                    finishRepair('connection', saved.id);
                    setNotice('API 连接已保存。');
                  });
                }}
              >
                <h3 className="terminal-connection-title">{draft.name || '未命名连接'}</h3>
                {selectedConnection && draft.revision !== selectedConnection.revision && (
                  <div className="terminal-control-conflict" role="status">
                    <span>连接已更新，当前修改已保留。</span>
                    <button
                      type="button"
                      className="secondary"
                      disabled={busy}
                      onClick={() => replaceConnection(connectionDraft(selectedConnection))}
                    >
                      载入最新连接
                    </button>
                  </div>
                )}
                <label>
                  快速预设
                  <select
                    aria-label="API 快速预设"
                    defaultValue=""
                    disabled={busy}
                    onChange={(event) => {
                      if (event.target.value !== '')
                        setDraft((current) => ({
                          ...current!,
                          ...presets[Number(event.target.value)],
                          apiKey: '',
                        }));
                    }}
                  >
                    <option value="">选择服务…</option>
                    {presets.map((preset, index) => (
                      <option key={preset.name} value={index}>
                        {preset.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  连接名称
                  <input
                    ref={connectionName}
                    value={draft.name}
                    disabled={busy}
                    onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                    maxLength={80}
                  />
                </label>
                <div className="form-columns">
                  <label>
                    协议
                    <select
                      value={draft.protocol}
                      disabled={busy}
                      onChange={(event) =>
                        setDraft({ ...draft, protocol: event.target.value as TerminalConnectionProtocol })
                      }
                    >
                      {Object.entries(protocolLabels).map(([protocol, label]) => (
                        <option key={protocol} value={protocol}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    模型 ID
                    <input
                      ref={modelField}
                      value={draft.model}
                      placeholder="服务商的模型 ID"
                      disabled={busy}
                      onChange={(event) => setDraft({ ...draft, model: event.target.value })}
                      maxLength={200}
                    />
                  </label>
                </div>
                <label>
                  API 地址
                  <input
                    value={draft.baseUrl}
                    placeholder="https://api.example.com/v1"
                    disabled={busy}
                    onChange={(event) => setDraft({ ...draft, baseUrl: event.target.value })}
                  />
                </label>
                <label>
                  凭据方式
                  <select
                    value={draft.credentialMode}
                    disabled={busy}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        credentialMode: event.target.value as 'vault' | 'environment',
                        apiKey: '',
                      })
                    }
                  >
                    <option value="vault">加密保存 API Key</option>
                    <option value="environment">读取环境变量</option>
                  </select>
                </label>
                {draft.credentialMode === 'vault' ? (
                  <label>
                    API Key
                    <input
                      type="password"
                      autoComplete="new-password"
                      value={draft.apiKey}
                      placeholder={
                        selectedConnection?.auth.kind === 'vault' ? '已保存，留空保留原密钥' : '输入 API Key'
                      }
                      disabled={busy}
                      onChange={(event) => setDraft({ ...draft, apiKey: event.target.value })}
                    />
                  </label>
                ) : (
                  <label>
                    环境变量名称
                    <input
                      value={draft.apiKeyEnv}
                      placeholder="OPENAI_API_KEY"
                      disabled={busy}
                      onChange={(event) => setDraft({ ...draft, apiKeyEnv: event.target.value })}
                    />
                  </label>
                )}
                <p className="field-help">
                  Codex 使用 Responses，DSH 与 Claude 使用 Messages，Antigravity 与 Gemini 使用 Gemini
                  API。现有任务保留创建时的连接。
                </p>
                {selectedConnection && (
                  <TerminalConnectionChecks
                    key={selectedConnection.id}
                    connection={selectedConnection}
                    enabled={!busy && !connectionDirty && draft.revision === selectedConnection.revision}
                    chooseModel={(model) => {
                      setDraft({ ...draft, model });
                      modelField.current?.focus();
                    }}
                  />
                )}
                <div className="terminal-control-form-actions">
                  <button className="primary" disabled={busy || !validConnection}>
                    {busy ? '保存中…' : '保存连接'}
                  </button>
                  {selectedConnection && (
                    <button
                      type="button"
                      className="text-button danger"
                      disabled={busy}
                      onClick={() => setDeleting(draft.id)}
                    >
                      删除连接
                    </button>
                  )}
                </div>
                {deleting === draft.id && (
                  <div className="terminal-delete-confirm" role="group" aria-label="删除连接确认">
                    <span>删除“{draft.name}”？已有任务保留原连接。</span>
                    <button
                      type="button"
                      className="secondary"
                      disabled={busy}
                      onClick={() => setDeleting(null)}
                    >
                      返回
                    </button>
                    <button
                      type="button"
                      className="secondary danger"
                      disabled={busy}
                      onClick={() =>
                        void perform(async () => {
                          await mutation(
                            `/terminal/control/connections/${draft.id}`,
                            { expectedRevision: draft.revision },
                            'DELETE',
                          );
                          /**
                           * 删除可能改变项目默认关联，先保留未保存项目草稿，再以新服务端基线重建有效选择。
                           *
                           * EN: Deleting may alter project defaults; preserves dirty project choices before rebuilding valid selection against a fresh server baseline.
                           */
                          const editedProject = projectDirty ? projectDraft : null;
                          setDraft(null);
                          setConnectionBaseline(null);
                          setDeleting(null);
                          if (!projectDirty) {
                            setProjectDraft(null);
                            setProjectBaseline(null);
                          }
                          const prefs = await load();
                          if (editedProject && prefs) {
                            setProjectDraft({
                              ...editedProject,
                              revision: prefs.revision,
                              connectionId:
                                editedProject.connectionId === draft.id ? null : editedProject.connectionId,
                            });
                            setProjectBaseline(prefs);
                          }
                          setNotice('连接已删除。');
                        })
                      }
                    >
                      确认删除
                    </button>
                  </div>
                )}
              </form>
            )}
          </div>
        ) : tab === 'project' && overview ? (
          project && projectDraft ? (
            <form
              className="terminal-project-defaults"
              onSubmit={(event) => {
                event.preventDefault();
                void perform(async () => {
                  /**
                   * 项目偏好独立使用自己的 revision，只保存模板和连接选择，不改已有任务的冻结配置。
                   *
                   * EN: Project defaults use their own revision, saving template/connection choices without changing existing frozen tasks.
                   */
                  const saved = await mutation<TerminalProjectPreferences>(
                    `/terminal/control/projects/${project.id}/preferences`,
                    {
                      expectedRevision: projectDraft.revision,
                      defaultProfileId: projectDraft.defaultProfileId,
                      connectionId: projectDraft.connectionId,
                    },
                    'PUT',
                  );
                  setPreferences(saved);
                  setProjectDraft(saved);
                  setProjectBaseline(saved);
                  setPending(null);
                  controlUpdated(overview, saved);
                  setNotice('项目默认配置已保存。');
                  finishRepair('project');
                });
              }}
            >
              {preferences && projectDraft.revision !== preferences.revision && (
                <div className="terminal-control-conflict" role="status">
                  <span>项目默认已更新，当前修改已保留。</span>
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={() => {
                      setProjectDraft(preferences);
                      setProjectBaseline(preferences);
                    }}
                  >
                    载入最新项目默认
                  </button>
                </div>
              )}
              <div className="terminal-control-heading">
                <div>
                  <h3>{project.name}</h3>
                  <p>仅作用于此项目的新任务。</p>
                </div>
              </div>
              <label>
                默认 CLI 模板
                <select
                  value={projectDraft.defaultProfileId || ''}
                  disabled={busy}
                  onChange={(event) =>
                    setProjectDraft({
                      ...projectDraft,
                      defaultProfileId: event.target.value || null,
                      connectionId: null,
                    })
                  }
                >
                  <option value="">跟随默认应用</option>
                  {settings.profiles
                    .filter((profile) =>
                      overview.apps.entries.some((entry) => entry.id === profile.agent && entry.visible),
                    )
                    .map((profile) => (
                      <option key={profile.id} value={profile.id}>
                        {profile.label}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                默认 API 连接
                <select
                  value={projectDraft.connectionId || ''}
                  disabled={busy}
                  onChange={(event) =>
                    setProjectDraft({ ...projectDraft, connectionId: event.target.value || null })
                  }
                >
                  <option value="">跟随应用连接</option>
                  {overview.connections
                    .filter((connection) => projectProtocols.includes(connection.protocol))
                    .map((connection) => (
                      <option key={connection.id} value={connection.id}>
                        {connection.name}
                      </option>
                    ))}
                </select>
              </label>
              <button className="primary" disabled={busy || !projectDirty}>
                保存项目默认
              </button>
              {projectProfile && (
                <TerminalDiagnostics
                  profileId={projectProfile.id}
                  projectId={project.id}
                  configKey={JSON.stringify([
                    settings.revision,
                    overview.apps.revision,
                    overview.connections,
                    preferences,
                  ])}
                  disabled={busy || projectDirty}
                  repair={(target) => repairDiagnostic(target, 'project')}
                  recheckRequest={
                    recheck?.origin === 'project' && recheck.profileId === projectProfile.id
                      ? recheck.request
                      : undefined
                  }
                  rechecked={() => setRecheck(null)}
                />
              )}
            </form>
          ) : (
            <EmptyState
              title={<>{project ? '项目配置尚未就绪' : '先选择一个项目'}</>}
              description={
                <>
                  {project
                    ? '项目默认配置读取完成后即可编辑。'
                    : '在工作台打开项目后，可在此设置独立的 CLI 与 API 连接。'}
                </>
              }
            />
          )
        ) : tab === 'maintenance' ? (
          <TerminalDataMaintenance disabled={busy} perform={perform} />
        ) : null}
        {initialFocus?.kind === 'template' && !settingsRead && tab === 'templates' && (
          <p>正在等待读取检查项对应的模板；读取失败或取消后可重试。</p>
        )}
        {(templateVisited || tab === 'templates') &&
          !(initialFocus?.kind === 'template' && !settingsRead) && (
            <Activity mode={tab === 'templates' ? 'visible' : 'hidden'}>
              <TerminalSettings
                initial={settings}
                embedded
                close={() => {
                  if (repairTarget?.target.kind === 'template') {
                    setTab(repairTarget.origin);
                    setRepairTarget(null);
                  } else setTab('apps');
                }}
                dirtyChanged={setTemplateDirty}
                focusProfileId={
                  repairTarget?.target.kind === 'template'
                    ? repairTarget.target.profileId
                    : initialFocus?.kind === 'template'
                      ? initialFocus.id
                      : undefined
                }
                focusRequest={repairTarget?.request}
                focusHandled={() => {
                  if (initialFocus?.kind === 'template') setInitialFocus(undefined);
                }}
                reload={() => void readRegion('settings')}
                reloading={reads.settings.loading}
                connectionOptions={
                  overview
                    ? Object.fromEntries(
                        overview.catalog.map((app) => [
                          app.id,
                          overview.connections.filter((connection) =>
                            app.protocols.includes(connection.protocol),
                          ),
                        ]),
                      )
                    : undefined
                }
                updated={async (next) => {
                  savedSettings(next);
                  try {
                    await load();
                  } catch (issue) {
                    setError(message(issue));
                  }
                  setNotice('模板已保存。');
                  finishRepair('template');
                }}
                activity={(value) => {
                  setBusy(value);
                  activity(value);
                }}
              />
            </Activity>
          )}
      </div>
      {tab !== 'templates' && (
        <ActionBar className="modal-footer">
          <span className="field-help">CLI 在 Docker 中运行</span>
          <button className="secondary" disabled={busy} onClick={requestClose}>
            完成
          </button>
        </ActionBar>
      )}
    </Modal>
  );
}
