/**
 * 项目交付质量按有界任务样本汇总，人工历史、执行和账本各自保留证据覆盖情况。
 * EN: Project delivery quality summarizes a bounded run sample with separate review, execution, and ledger coverage.
 */
import type { Status } from './index.js';

export type ProjectQualityReviewDecision = 'accepted' | 'changes_requested';
export type ProjectQualityAgentGroup = '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9+' | 'unknown';
export type ProjectQualityReviewGroup = 'enabled' | 'disabled' | 'unknown';
export type ProjectQualityEvidence = 'complete' | 'partial' | 'unavailable';

export interface ProjectQualityCost {
  estimated: { currency: 'USD' | 'CNY'; amount: number; requestCount: number }[];
  requestCount: number;
  unknownRequests: number;
  unreadableRequests: number;
  incompleteRuns: number;
}

export interface ProjectQualityIntervention {
  reviewChangeRequests: number;
  userMessages: number;
  reconciliations: number;
  revisionFollowups: number;
  replanRequests: number;
}

export interface ProjectQualityRun {
  runId: string;
  title: string | null;
  status: Status | null;
  createdAt: string | null;
  archived: boolean | null;
  surface: 'native' | 'terminal' | 'unknown';
  execution: {
    startedAt: string | null;
    completedAt: string | null;
    elapsedMs: number | null;
    startedAgents: number | null;
    startedReviewers: number | null;
    agentEvidence: ProjectQualityEvidence;
    independentReview: ProjectQualityReviewGroup;
    reviewRounds: number | null;
  };
  review: {
    coverage: ProjectQualityEvidence;
    firstDecision: ProjectQualityReviewDecision | 'unreviewed' | 'unknown';
    firstReviewId: string | null;
    acceptedObserved: boolean;
    firstAcceptedAt: string | null;
    firstAcceptanceMs: number | null;
  };
  cost: ProjectQualityCost;
  intervention: ProjectQualityIntervention & { coverage: ProjectQualityEvidence };
  tools: {
    observedCalls: number;
    repeatedToolNameCalls: number;
    coverage: ProjectQualityEvidence;
  };
}

export interface ProjectQualityMetrics {
  runs: number;
  executionCompleted: number;
  executionTimeSamples: number;
  medianExecutionMs: number | null;
  independentReviewRuns: number;
  reviewRounds: number;
  reviewRoundSamples: number;
  review: {
    acceptedFirst: number;
    otherFirst: number;
    unreviewed: number;
    unknown: number;
    reviewed: number;
    firstAcceptanceRate: number | null;
    accepted: number;
    acceptanceTimeSamples: number;
    medianAcceptanceMs: number | null;
  };
  cost: ProjectQualityCost;
  intervention: ProjectQualityIntervention & {
    runs: number;
    actions: number;
    reworkRuns: number;
    unknownRuns: number;
  };
  tools: {
    observedCalls: number;
    repeatedToolNameCalls: number;
    incompleteRuns: number;
  };
}

export interface ProjectQualityReport {
  projectId: string;
  generatedAt: string;
  page: { limit: number; before: string | null; hasMore: boolean; nextBefore: string | null };
  coverage: {
    historyIncomplete: number;
    unreadableRuns: number;
    agentCountUnknown: number;
    independentReviewUnknown: number;
    /** 全局归属缺口超过读取上限时为 null。EN: Null when global ownership gaps exceed the read cap. */
    unassignedRuns: number | null;
    minimumRateSamples: number;
  };
  overall: ProjectQualityMetrics;
  byAgentCount: { key: ProjectQualityAgentGroup; metrics: ProjectQualityMetrics }[];
  byIndependentReview: { key: ProjectQualityReviewGroup; metrics: ProjectQualityMetrics }[];
  runs: ProjectQualityRun[];
}
