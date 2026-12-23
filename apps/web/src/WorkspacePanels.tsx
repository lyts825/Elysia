import React from 'react';
import { deferredModal, deferredPanel } from './DeferredPanel';

export const UsagePanel = deferredPanel(
  () => import('./UsagePanel').then((module) => module.UsagePanel),
  '调用与预算',
);

export const ProjectModal = deferredModal(
  () => import('./ProjectModal').then((module) => module.ProjectModal),
  '新建项目',
);

export const DecisionModal = deferredModal(
  () => import('./DecisionModal').then((module) => module.DecisionModal),
  '核验副作用结果',
);

export const RunModal = deferredPanel(
  () => import('./PersistentRunSetup').then((m) => m.PersistentRunSetup),
  '任务设置',
);

export const RunHandoff = deferredPanel(() => import('./RunHandoff').then((m) => m.RunHandoff), '任务交接');

export const SourceSummary = deferredPanel(
  () => import('./RunHandoff').then((m) => m.SourceSummary),
  '来源摘要',
);

export const RunRevisionLinks = deferredPanel(
  () => import('./RunRevisionLinks').then((m) => m.RunRevisionLinks),
  '修订关系',
);

export const DeliveryReview = deferredPanel(
  () => import('./DeliveryReview').then((m) => m.DeliveryReview),
  '交付验收',
);

export const DeliveryStatusCard = deferredPanel(
  () => import('./DeliveryStatusCard').then((m) => m.DeliveryStatusCard),
  '复核状态',
);

export const PreviewPanel = deferredPanel(() => import('./PreviewPanel').then((m) => m.PreviewPanel), '预览');

export const PreviewDock = deferredPanel(
  () => import('./PreviewDock').then((m) => m.PreviewDock),
  '预览分屏',
);

export const ProjectFiles = deferredPanel(
  () => import('./ProjectFiles').then((m) => m.ProjectFiles),
  '项目文件',
);

export const MarkdownDocument = deferredPanel(
  () => import('./MarkdownDocument').then((m) => m.MarkdownDocument),
  '正文',
);

export const TerminalRecovery = deferredPanel(
  () => import('./TerminalRecovery').then((m) => m.TerminalRecovery),
  '终端恢复',
);

export const TerminalContinuation = deferredPanel(
  () => import('./TerminalContinuation').then((m) => m.TerminalContinuation),
  '终端续接',
);

export const TerminalCommunication = deferredPanel(
  () => import('./TerminalCommunication').then((m) => m.TerminalCommunication),
  '终端通信',
);

export const NativeInboxReceipts = deferredPanel(
  () => import('./NativeInboxReceipts').then((m) => m.NativeInboxReceipts),
  '补充消息状态',
);

export const BackgroundJobs = deferredPanel(
  () => import('./BackgroundJobs').then((m) => m.BackgroundJobs),
  '后台作业',
);

export const RunArtifactsPanel = deferredPanel(
  () => import('./RunArtifactsPanel').then((module) => module.RunArtifactsPanel),
  '产物与核验',
);

export const TerminalRuntimePanel = deferredPanel(
  () => import('./TerminalRuntimePanel').then((m) => m.TerminalRuntimePanel),
  '运行状态',
);

export const ProviderSettings = React.lazy(() =>
  import('./ProviderSettings').then((module) => ({ default: module.ProviderSettings })),
);

export const TerminalControlCenter = React.lazy(() =>
  import('./TerminalControlCenter').then((module) => ({ default: module.TerminalControlCenter })),
);

export const StartupSettings = React.lazy(() =>
  import('./StartupSettings').then((module) => ({ default: module.StartupSettings })),
);

export const LocalAgentSettings = deferredPanel(
  () => import('./LocalAgentSettings').then((module) => module.LocalAgentSettings),
  '本机能力',
);

export const ProjectWorkbench = deferredPanel(
  () => import('./ProjectWorkbench').then((m) => m.ProjectWorkbench),
  '项目交付工作台',
);

export const ProjectItemSetup = deferredPanel(
  () => import('./ProjectItemSetup').then((m) => m.ProjectItemSetup),
  '交付项任务设置',
);

export const WorkspaceManager = deferredPanel(
  () => import('./WorkspaceManager').then((m) => m.WorkspaceManager),
  '工作区管理',
);

export const ConversationSearch = React.lazy(() =>
  import('./ConversationSearch').then((module) => ({ default: module.ConversationSearch })),
);

export const TaskCenter = React.lazy(() =>
  import('./TaskCenter').then((module) => ({ default: module.TaskCenter })),
);

export const ModelSwitchModal = deferredPanel(
  () => import('./ModelSwitchModal').then((m) => m.ModelSwitchModal),
  '模型选择',
);

export const ContextWindowModal = deferredPanel(
  () => import('./ContextWindow').then((m) => m.ContextWindowModal),
  '上下文设置',
);

export const NewContextWindowModal = deferredPanel(
  () => import('./ContextWindow').then((m) => m.NewContextWindowModal),
  '上下文设置',
);

export const ReadinessPanel = deferredPanel(
  () => import('./ReadinessPanel').then((m) => m.ReadinessPanel),
  '首次使用检查',
);

export const RunParticipants = deferredPanel(
  () => import('./RunParticipants').then((m) => m.RunParticipants),
  '任务与代理',
);

export const ContractModal = deferredModal(
  () => import('./ContractModal').then((m) => m.ContractModal),
  '任务约定',
);
