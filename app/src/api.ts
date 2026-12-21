import i18next from "i18next";
import { tauri } from "@/lib/tauri";

// Tipos gerados dos tipos Rust do core pelo ts-rs (`app/src/bindings/core.ts`). Depois de mudar um deles,
// rode `cargo bindings`; o CI confere se o arquivo gerado está em dia.
import type {
  Attachment,
  Delivery,
  DeliveryReason,
  DeliveryItem,
  JournalEntry,
  JournalLevel,
  JournalTarget,
  OverviewData,
  OverviewFormat,
  Summary,
  SummaryItem,
  QueuedMessage,
  TaskPartial,
  BusMessage as CoreBusMessage,
  UsageHistory,
  UsagePurged,
  UsageRecalculated,
  PlannedWorkFields as CorePlannedWorkFields,
  PlannedWorkItem,
  PlannedWorkKind,
  PlannedWorkLink,
  PlannedWorkOverview,
  PlannedWorkStatus,
  PlannedWorkAction,
  PlannedWorkPolicy,
  PlannedWorkExternalLink as CorePlannedWorkExternalLink,
  PlannedWorkSyncDirection as CorePlannedWorkSyncDirection,
  AccountInfo,
  ActiveLine,
  ActiveLineKind,
  ActiveSession,
  AgentInfo,
  AgentKind,
  AgentLimits,
  AgentLink,
  AgentMessage,
  Autonomy,
  AzureSettings,
  BacklogLevel,
  CiState,
  ClaudeAccount,
  ClaudeAccounts,
  ClaudeAccountsSetting,
  ClaudeFolder,
  CliStatus,
  CliLink,
  Connection,
  ConnectionCandidate,
  ConnectionInput,
  ConnectionToolUsage,
  ConnectionTransport,
  Credential,
  CredentialSource,
  CredentialTarget,
  CandidateStatus,
  Skill,
  SkillCandidate,
  SkillFlags,
  SkillPlace,
  SkillSource,
  Upstream,
  CommsConfidence,
  CommsContent,
  CommsTree,
  CommsTreeNode,
  CommsView,
  ConnectionTest,
  ConversationEvent,
  ConversationKind,
  EstimateBasis,
  EventKind,
  FailureKind,
  FileChange,
  FileDiff,
  FormatSource,
  FormatStats,
  GitCommit,
  GitInfo,
  GithubSettings,
  HourActivity,
  ImportReport,
  BuiltinProvider,
  IntegrationInfo,
  IntegrationProvider,
  IntegrationSettings,
  LocalHubSettings,
  LocalHubStatus,
  ResourceLimits,
  ResourceLimitsStatus,
  LabelCount,
  BlockedModels,
  LabelRule,
  LimitStatus,
  LinkKind,
  LocalSession,
  McpServerRef,
  MessageStatus,
  ModelInfo,
  LevelTarget,
  ModelLevel,
  ModelLevels,
  WorkflowProposal,
  ModelPrice,
  ModelUsage,
  NodeRef,
  OpenWorktree,
  Preset,
  PresetInput,
  PresetUsage,
  Project,
  ProjectCommit,
  ProjectDefaults,
  Workspace,
  WorkspaceChatInput,
  ProjectRepoStatus,
  PruneReport,
  RepoStatus,
  SearchHit,
  SearchResult,
  ProfileInfo,
  ServiceConfig,
  ServiceInput,
  ServicePrepare,
  ServiceSuggestion,
  StackFramePattern,
  SuggestionWarning,
  SessionList,
  SessionRef,
  SessionSearchHit,
  SessionStats,
  StatuslineState,
  Task,
  TaskSummary,
  TaskChange,
  TaskChangeKind,
  TaskChanges,
  TaskActivity,
  TaskCounts,
  TaskEstimate,
  TaskEvent,
  TaskPreview,
  TaskReview,
  TaskSpec,
  TaskStatus,
  TaskTemplate,
  TaskPull,
  TaskWorktree,
  TemplateInput,
  TokenUsage,
  ToolCheck,
  ToolUsage,
  UnknownType,
  UsageLimit,
  UsageRow,
  UsageRowSource,
  WaitReason,
  WorkItem,
  WorkItemAttachment,
  WorkItemComment,
  WorkItemRef,
  WorkItemRelative,
  WorkItemState,
  WorktreeCheck,
  WorktreeReport,
  WorktreeState,
} from "@/bindings/core";
import type { WorkflowAppUse } from "@/bindings/core";
export type { WorkflowAppUse };
import type { DayForecast, ForecastMethod, ForecastMetric, ForecastPeriod, Quantiles, UsageForecast } from "@/bindings/core";
export type { DayForecast, ForecastMethod, ForecastMetric, ForecastPeriod, Quantiles, UsageForecast };
import type { NeededBy, ProgramNeed, ProgramStatus, RequirementsReport } from "@/bindings/core";
export type { NeededBy, ProgramNeed, ProgramStatus, RequirementsReport };
import type { BenchmarkCache, BenchmarkTier, ModelBenchmark } from "@/bindings/core";
export type { BenchmarkCache, BenchmarkTier, ModelBenchmark, UsageRecalculated };
import type { BackgroundTask, ChatKind, PlanItem, PlanStatus, StopReason, ToolImage } from "@/bindings/core";
export type { BackgroundTask, ChatKind, PlanItem, PlanStatus, StopReason, ToolImage };
import type { Job, JobProgress, JobStatus, UsageAttempt } from "@/bindings/core";
import type { HealthGroup, HealthNumbers, ProjectHealth } from "@/bindings/core";
export type { HealthGroup, HealthNumbers, ProjectHealth };
import type { ServiceDraft } from "@/bindings/core";
export type { ServiceDraft };
import type { Approval, ApprovalKind, ApprovalPolicy, ApprovalScope, ApprovalState, ApprovalStep, ApprovalSummary } from "@/bindings/core";
export type { Approval, ApprovalKind, ApprovalPolicy, ApprovalScope, ApprovalState, ApprovalStep, ApprovalSummary };
import type {
  AppItem, AppManifest, AppPlan, AppSource, CatalogApp, ConfigField, CreatedItem, CreatedKind, IndexVersion, InstalledApp,
  Permissions, PlannedApp, PlannedItem, PlannedSecret, RemoveReport, SourceAuth, SourceInput, StoreInfo, TrustLevel,
} from "@/bindings/core";
export type {
  AppItem, AppManifest, AppPlan, AppSource, CatalogApp, ConfigField, CreatedItem, CreatedKind, IndexVersion, InstalledApp,
  Permissions, PlannedApp, PlannedItem, PlannedSecret, RemoveReport, SourceAuth, SourceInput, StoreInfo, TrustLevel,
};
import type { KvRow, PackageInput, PackageWorkflow, ScreenDoc, ScreenNode, ScreenStep, ScreenTab, TableColumn, Tone } from "@/bindings/core";
export type { KvRow, PackageInput, PackageWorkflow, ScreenDoc, ScreenNode, ScreenStep, ScreenTab, TableColumn, Tone };
import type { PermissionBy, PermissionSuggestion, RuleBehavior, SuggestedMode, ToolRule } from "@/bindings/core";
export type { PermissionBy, PermissionSuggestion, RuleBehavior, SuggestedMode, ToolRule };
import type { CacheTtl, WarmOutcome } from "@/bindings/core";
export type { CacheTtl, WarmOutcome };
import type { Isolation } from "@/bindings/core";
export type { Isolation };
import type { AccountLogin, AgentLogin, LoginMethod, LoginState, SessionFolder } from "@/bindings/core";
export type { AccountLogin, AgentLogin, LoginMethod, LoginState, SessionFolder };
import type { WorkItemChange, WorkItemChangeKind, WorkItemMention, WorkWatchBoard, WorkWatchStatus } from "@/bindings/core";
export type { WorkItemChange, WorkItemChangeKind, WorkItemMention, WorkWatchBoard, WorkWatchStatus };
import type {
  Analysis,
  AnalysisStatus,
  BotEvent,
  BotEventKind,
  BotPending,
  Citation,
  CoverageState,
  CoveredFinding,
  DocRequest,
  Fact,
  Gap,
  GapFinding,
  GapState,
  LinkEdit,
  PublishedPull,
  PublishedState,
  PublishWhen,
  PullRef,
  RejectedCitation,
  Report,
  RequestDetail,
  RequestState,
  TargetCoverage,
  Verdict,
} from "@/bindings/core";
export type {
  Analysis,
  AnalysisStatus,
  BotEvent,
  BotEventKind,
  BotPending,
  Citation,
  CoverageState,
  CoveredFinding,
  DocRequest,
  Fact,
  Gap,
  GapFinding,
  GapState,
  LinkEdit,
  PublishedPull,
  PublishedState,
  PublishWhen,
  PullRef,
  RejectedCitation,
  Report,
  RequestDetail,
  RequestState,
  TargetCoverage,
  Verdict,
};
// Chamados por etapas (ADR 0048).
import type { Builds, CaseService, Connector, DetectedEnvironments, EnvironmentSettings, EnvironmentVersions, LogPage, LogQuery, PostmanFiles } from "@/bindings/core";
export type { Builds, CaseService, Connector, Environment, EnvironmentSettings, EnvironmentVersions, LogPage, LogQuery, LogSource, PipelineRun, PostmanFiles, PostmanReport, RunningApp } from "@/bindings/core";
import type { ImageSuggestions, RemoteBranches, RepoSuggestion } from "@/bindings/core";
export type { ImageSuggestion, ImageSuggestions, ProposedService, RemoteBranches, RepoOrigin, RepoSuggestion, ServiceProposal } from "@/bindings/core";
/** Um conector dos ambientes: sem `path`, a CLI não foi achada; sem `binary`, ele é só um endereço. */
export interface ConnectorStatus {
  connector: Connector;
  binary: string | null;
  path: string | null;
  /** O plugin oficial que liga o conector (ponte, ADR 0055) e se ele está ligado; ausentes num daemon antigo. */
  plugin?: string;
  enabled?: boolean;
}
export interface EnvironmentsView { settings: EnvironmentSettings; connectors: ConnectorStatus[] }
import type { CaseBoard, CaseCandidate, CaseChatInput, CaseEdit, CaseImport, CaseInput, CaseRunInput, CaseSettings, CaseView } from "@/bindings/core";
export type {
  CaseBoard, CaseCandidate, CaseChatInput, CaseDetail, CaseEdit, CaseField, CaseForm, CaseImport, CaseInput, CaseKind, CaseLink, CaseRun, CaseRunInput, CaseSettings, CaseStage, CaseStageState, CaseStep, CaseView, CaseWaiting,
} from "@/bindings/core";
// Bots genéricos, vínculos e agendamentos (ADR 0034).
import type {
  Avatar,
  Bot,
  BotInput,
  BotKind,
  BotLink,
  BotLinkInput,
  BotRef,
  BotRunInput,
  BotSummary,
  BotTrigger,
  BotTriggerInput,
  LinkSummary,
  RecentRun,
  AgendaEntry,
  Recurrence,
  RunSource,
  Schedule,
  ScheduleInput,
  ScheduleTarget,
  TriggerAction,
  TriggerWorkflow,
  TriggerEvent,
} from "@/bindings/core";
export type {
  Pending,
  PendingAnswer,
  PendingAnswerForm,
  PendingAnswerInput,
  PendingAttachment,
  PendingCount,
  PendingDelivery,
  PendingFollowItem,
  PendingFollowOutcome,
  PendingFollowResult,
  PendingGroup,
  PendingKind,
  PendingOption,
  PendingState,
} from "@/bindings/core";
import type { Pending, PendingAnswerInput, PendingCount, PendingFollowItem, PendingFollowResult, PendingKind, PendingState } from "@/bindings/core";

/** Filtros de `GET /pending` (só os que a tela usa; os outros ficam no daemon). */
export type PendingQuery = { state?: PendingState; kind?: PendingKind; project?: string; group?: string };

// Workflows (`routes/workflows.rs`). Os tipos da lista, dos rascunhos e da validação são do daemon (à mão); a execução e
// os passos são gerados.
import type {
  ScheduleWorkflowCheck,
  WorkflowHistoryEvent,
  WorkflowHistoryKind,
  WorkflowProgress,
  WorkflowRun,
  WorkflowRunItem,
  WorkflowRunOrigin,
  WorkflowRunStatus,
  WorkflowStepRun,
  WorkflowStepStatus,
} from "@/bindings/core";
export type {
  ScheduleWorkflowCheck,
  WorkflowHistoryEvent,
  WorkflowHistoryKind,
  WorkflowProgress,
  WorkflowRun,
  WorkflowRunItem,
  WorkflowRunOrigin,
  WorkflowRunStatus,
  WorkflowStepRun,
  WorkflowStepStatus,
};

export type WorkflowScope = "project" | "global";
export type WorkflowInputKind = "string" | "text" | "path" | "choice" | "bool";
export type WorkflowInput = { id: string; prompt?: string; type: WorkflowInputKind; required: boolean; default?: string; choices?: string[] };
export type WorkflowDiagnostic = {
  code: string;
  severity: "error" | "warning" | "hint";
  message: string;
  fix: string;
  path: string;
  line: number;
  col: number;
};
export type WorkflowApprovalState = "approved" | "pending" | "needs_approval" | "refused";
export type WorkflowApproval = { state: WorkflowApprovalState; approval?: string; hash: string };
type WorkflowInfo = {
  name: string;
  scope: WorkflowScope;
  title?: string;
  description?: string;
  inputs: WorkflowInput[];
  steps: number;
  errors: WorkflowDiagnostic[];
  /** Os programas que o workflow declara em `requires` (ADR 0053). */
  requires?: ProgramNeed[];
  /** As skills que os passos mandam carregar. */
  skills?: string[];
};
/** `project`: de qual projeto é o arquivo; ausente no global. */
export type WorkflowEntry = WorkflowInfo & { approval: WorkflowApproval; project?: string };
export type WorkflowDraft = WorkflowInfo & { exists: boolean; project?: string };
/** O YAML de um workflow (`GET`/`PUT /api/workflows/{name}/yaml`), com os problemas e a aprovação do conteúdo. */
export type WorkflowYaml = {
  name: string;
  scope: WorkflowScope;
  subject: string;
  source: string;
  diagnostics: WorkflowDiagnostic[];
  approval: WorkflowApproval;
};
export type WorkflowValidation = { ok: boolean; diagnostics: WorkflowDiagnostic[] };
/** Um modelo do «Novo workflow» (`GET /api/workflow-templates`): `kinds` são os tipos de passo; `agents`, as CLIs. */
export type WorkflowTemplate = {
  id: string;
  title?: string;
  description?: string;
  steps: number;
  kinds: string[];
  agents: string[];
  /** Níveis de modelo fixos dos passos. */
  levels?: string[];
  source: string;
  /** A etapa dos chamados em que o modelo é oferecido, e os tipos de trabalho (vazio: todos). */
  case_stage?: string;
  case_kinds?: string[];
};
/** O pedido de criar: um modelo (`template`) ou um texto (`source`, ao duplicar); nunca substitui um que existe. */
export type WorkflowCreate = { name: string; scope: WorkflowScope; project: string | null; template?: string; source?: string };
export type WorkflowRunDetail = { run: WorkflowRun; steps: WorkflowStepRun[] };
export type WorkflowRunQuery = { project?: string; status?: WorkflowRunStatus; limit?: number; schedule?: string; bot?: string };
/** O histórico dos workflows (`GET /api/workflow-history`). */
export type WorkflowHistoryQuery = { project?: string; since?: string; limit?: number };
/** O que o portão respondeu: começou, ou precisa de aprovação (nada rodou). */
export type WorkflowStart =
  | { status: "started"; run: WorkflowRun }
  | { status: "needs_approval"; approval: string; summary: ApprovalSummary };

/** `POST` que pode voltar `409` `needs_approval` com o pedido: isso não é erro, é a resposta do portão. */
async function startWorkflow(path: string, body?: unknown): Promise<WorkflowStart> {
  const resp = await fetch(`${base()}${path}`, {
    method: "POST",
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(await authHeaders()) },
  });
  const raw = await resp.text().catch(() => "");
  if (resp.status === 409) {
    try {
      const parsed = JSON.parse(raw) as { code?: string };
      if (parsed.code === "needs_approval") return parsed as WorkflowStart;
    } catch {
      // Cai no erro comum abaixo.
    }
  }
  if (!resp.ok) throw apiError(raw, resp.status);
  return JSON.parse(raw) as WorkflowStart;
}

const projectQuery = (project?: string | null) => (project ? `?project=${encodeURIComponent(project)}` : "");

export type {
  Avatar,
  Bot,
  BotInput,
  BotKind,
  BotLink,
  BotLinkInput,
  BotRef,
  BotRunInput,
  BotSummary,
  BotTrigger,
  BotTriggerInput,
  LinkSummary,
  RecentRun,
  AgendaEntry,
  Recurrence,
  RunSource,
  Schedule,
  ScheduleInput,
  ScheduleTarget,
  TriggerAction,
  TriggerWorkflow,
  TriggerEvent,
};
/** `POST /bots/{id}/requests`: o pedido aberto (ou o que já existia) e o job da análise, se começou um. */
export type DocAnalysisStarted = { request: DocRequest; job: Job | null };
export type { Job, JobProgress, JobStatus, UsageAttempt };

export type {
  AccountInfo,
  JournalEntry,
  JournalLevel,
  JournalTarget,
  OverviewData,
  OverviewFormat,
  Summary,
  SummaryItem,
  Attachment,
  Delivery,
  DeliveryReason,
  DeliveryItem,
  QueuedMessage,
  TaskPartial,
  ActiveLine,
  ActiveLineKind,
  ActiveSession,
  AgentInfo,
  AgentKind,
  AgentLimits,
  AgentLink,
  AgentMessage,
  Autonomy,
  AzureSettings,
  BacklogLevel,
  CiState,
  ClaudeAccount,
  ClaudeAccounts,
  ClaudeAccountsSetting,
  ClaudeFolder,
  CliStatus,
  CliLink,
  Connection,
  ConnectionCandidate,
  ConnectionInput,
  ConnectionToolUsage,
  ConnectionTransport,
  Credential,
  CredentialSource,
  CredentialTarget,
  CandidateStatus,
  Skill,
  SkillCandidate,
  SkillFlags,
  SkillPlace,
  SkillSource,
  Upstream,
  CommsConfidence,
  CommsContent,
  CommsTree,
  CommsTreeNode,
  CommsView,
  ConnectionTest,
  ConversationEvent,
  ConversationKind,
  EstimateBasis,
  EventKind,
  FailureKind,
  FileChange,
  FileDiff,
  FormatSource,
  FormatStats,
  GitCommit,
  GitInfo,
  GithubSettings,
  HourActivity,
  ImportReport,
  BuiltinProvider,
  IntegrationInfo,
  IntegrationProvider,
  IntegrationSettings,
  LocalHubSettings,
  LocalHubStatus,
  ResourceLimits,
  ResourceLimitsStatus,
  LabelCount,
  BlockedModels,
  LabelRule,
  LimitStatus,
  LinkKind,
  LocalSession,
  McpServerRef,
  MessageStatus,
  ModelInfo,
  LevelTarget,
  ModelLevel,
  ModelLevels,
  WorkflowProposal,
  ModelPrice,
  ModelUsage,
  NodeRef,
  OpenWorktree,
  Preset,
  PresetInput,
  PresetUsage,
  Project,
  ProjectCommit,
  ProjectDefaults,
  Workspace,
  WorkspaceChatInput,
  ProjectRepoStatus,
  PruneReport,
  RepoStatus,
  SearchHit,
  SearchResult,
  ProfileInfo,
  ServiceConfig,
  ServiceInput,
  ServicePrepare,
  ServiceSuggestion,
  StackFramePattern,
  SuggestionWarning,
  SessionList,
  SessionRef,
  SessionSearchHit,
  SessionStats,
  StatuslineState,
  Task,
  TaskSummary,
  TaskChange,
  TaskChangeKind,
  TaskChanges,
  TaskActivity,
  TaskCounts,
  TaskEstimate,
  TaskEvent,
  TaskPreview,
  TaskReview,
  TaskSpec,
  TaskStatus,
  TaskTemplate,
  TaskPull,
  TaskWorktree,
  TemplateInput,
  TokenUsage,
  ToolCheck,
  ToolUsage,
  UnknownType,
  UsageLimit,
  UsageRow,
  UsageRowSource,
  WaitReason,
  WorkItem,
  WorkItemAttachment,
  WorkItemComment,
  WorkItemRef,
  WorkItemRelative,
  WorkItemState,
  WorktreeCheck,
  WorktreeReport,
  WorktreeState,
};

/**
 * O que `POST /tasks` e `POST /tasks/preview` aceitam. Os campos com `#[serde(default)]` no Rust podem
 * faltar no envio, e o daemon preenche o padrão; o `TaskSpec` gerado descreve a resposta, que traz todos.
 */
export type TaskSpecInput = Pick<TaskSpec, "agent" | "prompt" | "cwd"> & Partial<TaskSpec>;
/** `meta`: mapa inicial de `Task.meta`, fora do `TaskSpec` (chaves `namespace.nome`). */
export type TaskSubmission = TaskSpecInput & { attachments?: string[]; work_id?: string; meta?: Record<string, string> };

export type { PlannedWorkItem, PlannedWorkOverview, PlannedWorkLink, PlannedWorkKind, PlannedWorkStatus, PlannedWorkAction, PlannedWorkPolicy };
export interface PlannedWorkChildInput {
  kind: "feature" | "task";
  title: string;
  description?: string;
  criteria?: string[];
  children?: PlannedWorkChildInput[];
}

export type PlannedWorkFields = Pick<CorePlannedWorkFields, "title"> & Partial<CorePlannedWorkFields> & {
  children?: PlannedWorkChildInput[];
};
export type PlannedWorkSyncDirection = Exclude<CorePlannedWorkSyncDirection, "both">;
export type PlannedWorkExternalLink = Omit<CorePlannedWorkExternalLink, "local_status" | "url"> & { url: string | null };

export interface TaskFileListing {
  entries: { name: string; directory: boolean }[];
  truncated: boolean;
}

export interface TaskFile {
  text: string;
  revision: string;
}

/** O que `POST /tasks/{id}/annotate` aceita; campos ausentes não mudam. */
export interface AnnotateBody {
  pinned?: boolean;
  notes?: string;
  labels?: string[];
  /** Nome da tarefa; vazio volta a usar a primeira linha do pedido. */
  title?: string;
}

/**
 * Resposta a um pedido de permissão (`POST /tasks/{id}/permissions/{request_id}`). `message` só ao negar (vai
 * ao agent); `suggestion`, só ao permitir: o índice em `suggestions` liberado junto, nesta sessão.
 */
export type PermissionAnswer =
  | { decision: "allow"; suggestion?: number; answers?: Record<string, string> }
  | { decision: "deny"; message?: string };

/** O que acompanha uma mensagem (`POST /tasks/{id}/messages`). */
export interface MessageOptions {
  /** Nomes devolvidos por `uploadAttachment`. */
  attachments?: string[];
  /** Nova autonomia, do turno em diante (só no envio imediato). */
  autonomy?: Autonomy;
  /** Novo modelo, do turno em diante; vazio volta ao padrão da CLI (só no envio imediato). */
  model?: string;
  /** Novo esforço, do turno em diante; vazio volta ao padrão do modelo (só no envio imediato). */
  effort?: string;
  /** Com a tarefa rodando, a mensagem espera o turno acabar em vez de ser recusada. */
  queue?: boolean;
}

export type BusMessage =
  | CoreBusMessage
  /** O cliente perdeu mensagens; `seqs` traz o último evento gravado de cada tarefa ativa. */
  | { kind: "resync"; data?: { seqs: Record<string, number> } }
  /** Resposta ao `watch`: o último evento gravado das tarefas que o cliente passou a acompanhar. */
  | { kind: "watching"; data: { seqs: Record<string, number> } };

/** Recorte de `GET /tasks` e `GET /tasks/counts` (`status` só vale na lista). */
export interface TaskFilter {
  /** Id do projeto, ou `"none"` para as tarefas fora de todos os projetos. */
  project?: string;
  agent?: AgentKind;
  status?: TaskStatus;
  q?: string;
  /** ISO 8601: esconde as tarefas paradas que terminaram antes. */
  since?: string;
  /** Só tarefas com esta etiqueta. */
  label?: string;
  /** Chats do painel: `true` só eles, `"all"` junto com as tarefas. Ausente: ficam de fora. */
  chat?: boolean | "all";
  /** Com `chat: true`, só os chats desta origem (`panel`: as conversas do usuário). */
  chat_kind?: ChatKind;
  /** `true`: só as tarefas principais (sem `parent_id`). Daemon antigo ignora e traz todas. */
  roots?: boolean;
  /** Só as que saíram destes itens; vale junto com `source_ids` (até 200). */
  source?: IntegrationProvider;
  source_ids?: string[];
  /** Endereço da fonte: só os itens que moram ali (organização ou repositório), em qualquer projeto. */
  source_home?: string;
  /** Também as tarefas que só citam o item como referência. */
  source_related?: boolean;
  /** Só as tarefas com estes pares de `meta` (`meta.<chave>=<valor>`); só a lista filtra por eles. */
  meta?: Record<string, string>;
}

function filterParams(filter: TaskFilter, params = new URLSearchParams()) {
  for (const [key, value] of Object.entries(filter)) {
    if (key === "meta") {
      for (const [name, wanted] of Object.entries((value ?? {}) as Record<string, string>)) params.set(`meta.${name}`, wanted);
    } else if (value !== undefined && value !== "") params.set(key, String(value));
  }
  return params;
}

/** Como o daemon está rodando (`GET /system`). */
/** Sintaxe do shell do daemon (`av_core::shell::ShellKind`). */
export type ShellKind = "posix" | "powershell" | "cmd";

export interface SystemInfo {
  version: string;
  addr: string;
  pid: number;
  /** `av` quando sobe por `av daemon`; o binário do app quando é o daemon embutido. */
  executable: string | null;
  started_at: string;
  db_path: string;
  worktrees: string;
  /** Endpoint MCP de orquestração, sem o id da tarefa. */
  mcp_url: string | null;
  limits: {
    max_depth: number;
    max_active: number;
    max_tree_tasks: number;
    max_cost: number | null;
    max_running: number | null;
    max_daily_cost?: number | null;
    retry_delay_secs?: number;
    prune_days?: number | null;
    resume_interrupted?: boolean;
    /** Validade do cache de estado do GitHub, em segundos. */
    github_status_secs?: number;
    /** Processos vivos do Claude Code ao mesmo tempo (`AV_LIVE_SESSIONS`); 0 volta ao processo por turno. */
    live_sessions?: number;
    /** Segundos sem turno até o processo vivo fechar (`AV_LIVE_IDLE_SECS`). */
    live_idle_secs?: number;
    /** Prazo da espera pelos comandos em segundo plano, em segundos (`AV_LIVE_BACKGROUND_SECS`). */
    live_background_secs?: number;
    /** Execuções que um bot abre por hora a partir de eventos (`AV_BOT_RUNS_PER_HOUR`); 0 é sem teto. */
    bot_runs_per_hour?: number;
    /** Quanto um pedido de permissão espera o usuário, em segundos (`AV_PERMISSION_TIMEOUT_SECS`). */
    permission_timeout_secs?: number;
  };
  /** Editor de "Abrir no editor" (`AV_EDITOR`). */
  editor?: string;
  /** Endereço configurado do listener dos gatilhos do Dify (opcional: um daemon mais antigo não manda). */
  dify_hooks_addr?: string;
  /** Gasto das tarefas criadas nas últimas 24 h. */
  spent_last_day?: number | null;
  /** Intervalo da indexação das sessões locais, em segundos; 0 = desligada. */
  session_scan_secs?: number;
  /** Intervalo do laço que relê as sessões mexidas há pouco, em segundos; 0 = desligado. */
  session_watch_secs?: number;
  /** Intervalo da vigia dos work items (`AV_WORK_WATCH_SECS`), em segundos; 0 = desligada. */
  work_watch_secs?: number;
  /** Intervalo da vigia do bot de documentação (`AV_DOCBOT_WATCH_SECS`), em segundos; 0 = desligada. */
  docbot_watch_secs?: number;
  /** Intervalo da vigia dos pull requests das tarefas (`AV_TASK_PR_WATCH_SECS`); 0 é desligada. */
  task_pr_watch_secs?: number;
  /** Relógio dos agendamentos (`AV_SCHEDULES`): desligado, nada roda sozinho na hora marcada. */
  schedules_enabled?: boolean;
  /** Modelo local e endereço aceito pelo daemon para a narração do mural. */
  live_narration?: { base_url: string | null; model: string };
  /** Modelo de resumo do diário e retenção das falas (`AV_JOURNAL_SPEECH_DAYS`; 0 guarda para sempre). */
  journal?: { provider: SummaryProviderInfo; speech_days: number };
  /** Benchmarks do Artificial Analysis (`AV_BENCHMARKS_TTL_HOURS`, cache local). */
  benchmarks?: {
    ttl_hours: number;
    tier: BenchmarkTier;
    key_configured: boolean;
    key_source: BenchmarkKeySource | null;
    cached_models: number;
    fetched_at: string | null;
    stale: boolean;
  };
  /** Prazo entre o `SIGTERM` e o `SIGKILL` ao parar um serviço (`AV_SERVICE_STOP_SECS`). */
  service_stop_secs?: number;
  /** Shell dos terminais soltos e dos comandos dos serviços (`AV_SHELL`). */
  shell?: string;
  /** Sintaxe desse shell: o comando de um serviço é escrito nela. */
  shell_kind?: ShellKind;
  /** Intervalo entre consultas de saúde de um serviço com `health_url` (`AV_SERVICE_HEALTH_SECS`). */
  service_health_secs?: number;
  /** Teto de serviços de tarefas de pé (`AV_TASK_SERVICES_MAX`). */
  task_services_max?: number;
  /** Pastas extras onde as sugestões de serviço procuram JDKs (`AV_JDK_DIRS`). */
  jdk_dirs?: string[];
  /** Pastas do Claude Code lidas, uma por conta, a principal primeiro (`AV_CLAUDE_HOMES`). */
  claude_homes?: string[];
  /** Pasta onde o statusline do Claude Code deixa os limites de cada conta (`AV_LIMITS_DIR`). */
  limits_dir?: string | null;
  /** Pasta dos plugins (`AV_PLUGINS_DIR` ou `plugins` ao lado do banco). */
  plugins_dir?: string | null;
  /** Sandbox dos plugins: a ferramenta e a versão, ou por que está indisponível (plugins bloqueados). */
  plugin_sandbox?: PluginSandbox;
  /** Integrações nativas ligadas por plugin oficial (pontes, ADR 0055): no Windows, todas ligadas. */
  bridges?: BridgeState[];
  /** O bubblewrap pedido em `AV_BWRAP_BIN` (Linux); `null` usa o do PATH. */
  bwrap_bin?: string | null;
  /** A CLI do ai-memory pedida em `AV_AI_MEMORY_BIN`; `null` usa a do PATH. */
  ai_memory_bin?: string | null;
  /** Linhas de log das CLIs lidas e as que nenhum parser reconheceu, desde a subida. */
  formats?: FormatStats[];
  /** Validade da credencial de conexão vinda de comando, em segundos (`AV_CREDENTIAL_TTL_SECS`). */
  credential_ttl_secs?: number;
  /** Ociosidade até encerrar o processo de uma conexão stdio, em segundos (`AV_STDIO_IDLE_SECS`). */
  stdio_idle_secs?: number;
  /** Caracteres guardados de cada saída de ferramenta (`AV_TOOL_OUTPUT_CHARS`). */
  tool_output_chars?: number;
  /** O Claude Code recebe as ferramentas de plano, de onde sai o plano à vista (`AV_CLAUDE_PLAN_TOOLS`). */
  claude_plan_tools?: boolean;
  /** Biblioteca de skills (`AV_SKILLS_DIR` ou `skills` ao lado do banco). */
  skills_dir?: string;
}

/** Configuração salva dos benchmarks do Artificial Analysis (`GET/PUT /benchmarks/settings`). */
export interface BenchmarkSettings {
  tier: BenchmarkTier;
}

export type BenchmarkKeySource = "stored" | "env";

/** Estado e cache local de benchmarks do Artificial Analysis (`GET /benchmarks`). */
export interface BenchmarkSnapshot {
  settings: BenchmarkSettings;
  key_configured: boolean;
  key_source: BenchmarkKeySource | null;
  ttl_hours: number;
  stale: boolean;
  cache: BenchmarkCache | null;
}

/** Uma ferramenta como o botão Testar de uma conexão a viu. */
export interface TestedTool {
  name: string;
  description?: string;
  /** O servidor marca como leitura (`annotations.readOnlyHint`). */
  read_only_hint: boolean;
  /** Conta como leitura para a conexão (lista dela ou marcação do servidor). */
  read_only: boolean;
  /** Passa na lista de ferramentas da conexão. */
  offered: boolean;
}

/** `POST /connections/test`. */
export interface ConnectionTestResult {
  ok: boolean;
  error?: string;
  instructions?: string;
  tools: TestedTool[];
}

/** `GET /connections/usage`: uso por ferramenta e as conexões stdio com processo aberto. */
export interface ConnectionUsage {
  days: number;
  usage: ConnectionToolUsage[];
  running: string[];
}

/** Quem cita um nome do cofre: `kind` `connection` (a credencial da conexão `name`), `app_source` (a autenticação
 * da fonte da loja `name`) ou `app` (o app instalado `name`, `<fonte>/<app>`). */
export interface VaultUse {
  kind: string;
  name: string;
}

/** Um nome do cofre. O valor nunca vem do daemon. */
export interface VaultEntry {
  name: string;
  /** Quando o nome foi registrado; `null` para um nome só citado. */
  created_at: string | null;
  /** A última troca de valor; `null` se nunca foi trocado (ou é só citado). Opcional para daemons antigos. */
  changed_at?: string | null;
  /** Se há valor (no chaveiro ou, sem ele, na variável `env_var`). */
  defined: boolean;
  used_by: VaultUse[];
  /** A variável do daemon que faz as vezes do chaveiro (só o nome). */
  env_var: string;
}

/** O que aconteceu com um nome do cofre: definido, trocado ou apagado. */
export type VaultAction = "created" | "changed" | "deleted";

/** Um registro do histórico de um nome do cofre (`GET /vault/{name}/history`): só a ação e a hora, nunca o valor. */
export interface VaultEvent {
  action: VaultAction;
  at: string;
}

/** `GET /vault`: os nomes registrados e os citados, e os citados que faltam. */
export interface VaultOverview {
  /** Sem chaveiro, definir pelo app não funciona: o valor vem da variável. */
  keyring: boolean;
  secrets: VaultEntry[];
  missing: string[];
}

/** Um app do Dify e o nome, no cofre, da chave da Service API dele (nunca o valor). */
export interface DifyAppKey {
  app: string;
  key: string;
}

/** Os nomes, no cofre, do e-mail e da senha do console do Dify. */
export interface DifyConsoleLogin {
  email: string;
  password: string;
}

/** A ligação com o Dify, como `PUT /dify/connection` recebe. Só nomes do cofre. */
export interface DifyConnection {
  enabled: boolean;
  base_url: string;
  apps: DifyAppKey[];
  console: DifyConsoleLogin | null;
}

/** `GET /dify/status`: a ligação gravada, se está pronta e quais nomes do cofre têm valor. */
export interface DifyStatus extends DifyConnection {
  /** Ligado e com endereço: as ferramentas MCP `dify_*` aparecem. */
  ready: boolean;
  /** `used_by`: `app:<id>` ou `console`. */
  secrets: { name: string; used_by: string; defined: boolean }[];
}

/** `POST /dify/connection/test`. */
export interface DifyTestReport {
  reachable: boolean;
  error?: string | null;
  apps: { app: string; ok: boolean; name?: string | null; error?: string | null }[];
  /** `null`: sem login do console configurado. */
  console: { ok: boolean; apps?: number | null; error?: string | null } | null;
}

export interface DifyAppSummary {
  id: string;
  name: string;
  mode: string | null;
  description: string | null;
  /** Há chave da Service API: dá para rodar. */
  has_key: boolean;
  /** Os passos `dify` dos workflows que rodam o app. */
  used_by?: WorkflowAppUse[];
}

/** `GET /dify/apps`. */
export interface DifyAppList {
  apps: DifyAppSummary[];
  /** Todos os apps do console, ou só os que têm chave. */
  from_console: boolean;
  notes: string[];
}

/** `GET /dify/apps/{id}`: entradas (pela chave) e saídas e versão (pelo console). */
export interface DifyAppDetail {
  id: string;
  has_key: boolean;
  info: { name: string; description: string | null; mode: string | null; tags: string[]; author: string | null } | null;
  inputs: { variable: string; label: string | null; kind: string; required: boolean; options?: string[]; max_length?: number }[];
  outputs: { variable: string; kind: string | null }[];
  /** O id do workflow publicado, que muda a cada publicação. */
  version: string | null;
  notes: string[];
  /** Os passos `dify` dos workflows que rodam o app. */
  used_by?: WorkflowAppUse[];
}

/** `POST /dify/apps/{id}/run`: o fim de «Testar o app», com as saídas filtradas e com teto. */
export interface DifyRunResult {
  status: string;
  /** As saídas do app; acima do teto, o texto cortado (`truncated`). */
  outputs: Record<string, unknown> | string;
  truncated: boolean;
  run_id: string | null;
  version: string | null;
  elapsed_secs: number | null;
  total_tokens: number | null;
  nodes: string[];
}

export type DifyTriggerPermission = "read-only" | "edit" | "unattended";

/** Um gatilho declarado num workflow, que o Dify chama pelo listener do daemon. */
export interface DifyTrigger {
  id: string;
  project: string;
  project_name: string;
  workflow: string;
  inputs: { input: string; event: string }[];
  wait_secs: number | null;
  max_permission: DifyTriggerPermission;
  enabled: boolean;
  enabled_at: string | null;
  url: string | null;
  docker_url: string | null;
  /** Por que não dá para ligar (id repetido em outro projeto...). */
  problem: string | null;
  /** Ligado, mas o workflow não tem mais o gatilho: só dá para desligar (o que apaga o token). */
  orphan: boolean;
}

/** Um disparo recebido pelo listener. */
export interface DifyTriggerFire {
  at: string;
  trigger: string;
  ip: string;
  status: number;
  run: string | null;
  reason: string | null;
}

/** `GET /dify/triggers`. */
export interface DifyTriggers {
  listener: {
    /** O endereço configurado. */
    addr: string;
    /** O endereço em que está ouvindo de fato. */
    bound: string | null;
    running: boolean;
    error: string | null;
    docker_host: string | null;
    docker_hint: string | null;
  };
  triggers: DifyTrigger[];
  fires: DifyTriggerFire[];
  /** Disparos recusados pelo limite. */
  refused: number;
}

/** O token de um gatilho, que o daemon só devolve ao ligar e ao trocar. A tela o mostra uma vez e esquece. */
export interface DifyTriggerToken {
  id: string;
  token: string;
  url: string | null;
  docker_url: string | null;
}

/** `?account=` das rotas das CLIs: a conta do Claude Code, ou nada. */
function accountQuery(account?: string | null) {
  return account ? `?account=${encodeURIComponent(account)}` : "";
}

/** `GET /hub/clis`: o `av` que as CLIs abrem e o estado de cada uma (o Claude Code uma vez por conta). */
export interface CliLinks {
  av: string | null;
  clis: CliLink[];
}

/** `GET /tasks/{id}/tools`. */
export interface ToolsReport {
  tools: { name: string; source: string; description?: string | null }[];
  skipped: { source: string; tool?: string; reason: string }[];
}

/** Estado de um plugin (`GET /plugins`). */
export type PluginStatus = "invalid" | "disabled" | "needs_approval" | "enabled";

/** Estado de execução de um plugin; `blocked` e `crashed` vêm com `runtime_reason`. */
export type PluginRuntime = "not_started" | "starting" | "running" | "blocked" | "crashed" | "stopped";

/** Uma ponte (`bridges` de `GET /system`): a integração nativa e se o plugin oficial dela a liga agora. */
export interface BridgeState {
  id: string;
  enabled: boolean;
}

/** O sandbox dos plugins nesta máquina (`plugin_sandbox` de `GET /system`). */
export type PluginSandbox =
  | { available: true; tool: string; version: string }
  | { available: false; reason: string };

/** O que um plugin pede ou o que foi aprovado. `max_autonomy` só existe com `tasks:write`. */
export interface PluginPermissions {
  network: boolean;
  scopes: string[];
  max_autonomy: Autonomy | null;
}

/** Manifesto validado (`plugin.toml`). Conteúdo de terceiros: textos já limitados pelo daemon. */
export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  api: number;
  description?: string;
  command: string[];
  contributes: { actions?: PluginAction[]; events: boolean; tools: boolean; settings?: string; work_items?: { label: string } };
  permissions: PluginPermissions;
}

export interface PluginApproval extends PluginPermissions {
  command: string[];
  version: string;
  /** Resumo do conteúdo da pasta na aprovação (`sha256:...`); aprovações antigas não têm. */
  digest?: string;
}

/** Campo que muda e pede nova aprovação. */
export type PluginChange = "digest" | "command" | "network" | "scopes" | "max_autonomy";

export type PluginTone = "info" | "accent" | "danger" | "warning" | "success" | "muted";
export interface PluginChoice { id: string; label: string }
export interface PluginInput extends PluginChoice {
  required: boolean; kind?: "text" | "select" | "date" | "time" | "textarea" | "project" | "task"; options?: PluginChoice[]; value?: string;
}
export type PluginBlock =
  | { type: "progress"; label: string; value: number; max: number }
  | { type: "tabs"; id: string; label: string; value: string; options: (PluginChoice & { count?: number | null; tone?: PluginTone | null })[] }
  | { type: "search"; id: string; label: string; value: string }
  | { type: "compose"; id: string; prompt: string; delegate?: boolean }
  | { type: "delegate"; id: string; prompt: string; project?: string | null }
  | { type: "list"; id: string; group?: string | null; tone?: PluginTone | null; items: (PluginChoice & { task?: string | null; project?: string | null; detail?: string; checked?: boolean | null })[]; menu: PluginChoice[] }
  | { type: "markdown"; text: string }
  | { type: "chart"; label: string; points: { label: string; value: number }[] }
  | { type: "table"; columns: string[]; rows: string[][] }
  | { type: "form"; id: string; label: string; inline?: boolean; inputs: PluginInput[] }
  | { type: "button"; id: string; label: string };
export interface PluginPanelData { badge?: number; text: string; fields: Record<string, string>; blocks?: PluginBlock[] }
export interface PluginInteraction { id: string; values: Record<string, string> }
export interface PluginDiagnostics {
  methods: Record<string, { count: number; errors: number; total_us: number; max_us: number }>;
  usage: { rss_bytes: number; cpu_ms: number } | null;
  protocol: { version: string; capabilities: string[] } | null;
  next: string | null;
  pending: number;
  dropped: number;
  history: { at: string; finished: string; status: "ok" | "retry" | "sent"; delivery_id: string }[];
}

export type PluginMenuContext =
  | { surface: "project"; project_id: string }
  | { surface: "session"; project_id: string; resource: { kind: "session"; agent: AgentKind; id: string } }
  | { surface: "file"; project_id?: string; resource: { kind: "file"; path: string } };

export interface PluginAction {
  navigation?: boolean;
  icon?: "list_checks" | "notebook" | "calendar" | "timer" | "puzzle";
  sidebar?: boolean;
  badge?: boolean;
  window?: boolean;
  id: string;
  label: string;
  location: "palette" | "project" | "file" | "session" | "task" | "screen" | "dashboard" | "chat" | "message";
}

export interface PluginInfo {
  actions?: PluginAction[];
  id: string;
  status: PluginStatus;
  error?: string;
  dir: string;
  manifest?: PluginManifest;
  has_settings: boolean;
  enabled: boolean;
  approved?: PluginApproval;
  approved_at?: string;
  changes: PluginChange[];
  /** Resumo SHA-256 do conteúdo atual da pasta (sem `data/`): a origem do que roda. */
  digest?: string;
  /** O conteúdo mudou desde a aprovação, com o mesmo manifesto (não pede aprovação; o daemon reinicia o processo). */
  content_changed?: boolean;
  /** Estado de execução (o hospedeiro do daemon). */
  runtime: PluginRuntime;
  /** Motivo, em `blocked` e `crashed`. Texto do daemon (pode citar o que o plugin escreveu). */
  runtime_reason?: string;
}

/** Campo do esquema de configurações de um plugin (formato fechado; sem campo secreto). */
export interface PluginSettingField {
  key: string;
  label: string;
  type: "text" | "number" | "boolean" | "select";
  options?: { value: string; label: string }[];
  default?: unknown;
  description?: string;
}

export interface PluginConfig {
  schema: { fields: PluginSettingField[] } | null;
  values: Record<string, unknown>;
}

export interface PluginLogLine {
  at: string;
  /** `stderr` (saída de erro do processo), `plugin` (método `log`) ou `host` (avisos do daemon). */
  stream: string;
  /** Nível do método `log`: `debug`, `info`, `warn` ou `error`. */
  level?: string;
  line: string;
}

/** Saúde do daemon (`GET /health`). Os campos além de `ok`/`version` faltam em daemons antigos. */
export interface DaemonHealth {
  ok: boolean;
  version: string;
  uptime_secs?: number;
  tasks?: { running: number; queued: number; processes: number } | null;
  /** Clientes ouvindo o barramento (WebSockets, webhook, esperas). */
  subscribers?: number | null;
  /** Mensagens perdidas por ouvintes lentos desde a subida. */
  bus_lagged?: number | null;
  db_bytes?: number | null;
  /** Soma das linhas de log que nenhum parser reconheceu. */
  unknown_lines?: number | null;
  formats?: FormatStats[] | null;
  terminals?: number;
  /** Serviços com processo. */
  services?: number;
}

/** Consumo de um processo (`GET /usage`): `null` onde o daemon não sabe medir. */
export interface ProcessUsage {
  /** Memória residente (RSS), em bytes. */
  rss_bytes: number | null;
  /** CPU em porcentagem de um núcleo (passa de 100 com vários); `null` na primeira amostra. */
  cpu_percent: number | null;
}

/** Consumo de um serviço: a soma do grupo de processos dele. */
export interface ServiceUsage extends ProcessUsage {
  processes: number | null;
}

/** Memória e CPU do daemon e dos serviços com processo (`GET /usage`), medidos no pedido. */
export interface ResourceUsage {
  daemon: ProcessUsage;
  /** Pelo id do serviço; só os que têm processo. */
  services: Record<string, ServiceUsage>;
  sampled_at: string;
}

export interface SystemTools {
  integrations: ToolCheck[];
  editor: { command: string; path: string | null };
}

/** O que a sonda do daemon sabe do ai-jail, do menos ao mais disponível (`GET /api/ai-jail/status`). */
export type AiJailState = "unsupported" | "not_installed" | "no_bwrap" | "blocked" | "ready";

export interface AiJailStatus {
  state: AiJailState;
  /** O executável achado; `null` quando não instalado ou sem suporte ao sistema. */
  path: string | null;
  exe: string | null;
  /** Vazia se não foi possível ler. */
  version: string;
  /** As opções longas que o `--help` lista. */
  flags: string[];
  /** Por que não está `ready`, em português e com o que fazer. */
  problem: string | null;
  /** O perfil que uma tarefa isolada recebe com este ai-jail. Opcional para daemons antigos. */
  profile?: AiJailProfile;
}

/** Uma proteção sem a qual a tarefa isolada não começa. */
export interface AiJailProtection {
  flag: string;
  /** O que acontece sem ela, em português. */
  without: string;
  /** Se o ai-jail achado a oferece; `null` quando não se sabe. */
  present: boolean | null;
}

/** O perfil do isolamento, com as mesmas listas que o embrulho do daemon usa. */
export interface AiJailProfile {
  required: AiJailProtection[];
  /** O que o embrulho desliga (`--no-<x>`). */
  off: string[];
  /** Os arquivos do projeto que a CLI vê vazios. */
  masks: string[];
  /** O comando de exemplo, com `<cli>` no lugar da CLI; `null` sem o ai-jail ou faltando uma proteção. */
  example: string[] | null;
}

/** Estado de execução de um serviço (só na memória do daemon). */
export type ServiceStatus = "stopped" | "preparing" | "starting" | "running" | "ready" | "stopping" | "exited";

/** Um serviço nas respostas de `/services*`: a configuração mais o estado de execução, achatados. */
export type Service = ServiceConfig & {
  status: ServiceStatus;
  /** Da última execução: `exited`, ou `stopped` depois de um stop (morte por sinal vem como 1). */
  exit_code: number | null;
  /** PID do shell, que também é o do grupo de processos; só enquanto há processo. */
  pid: number | null;
  /** Porta que o serviço anunciou no log (pelos perfis de linguagem), só enquanto há processo. */
  port: number | null;
  /** Início da última execução neste daemon; `null` se não rodou desde que ele subiu. */
  started_at: string | null;
  /** A tarefa que subiu a última execução pelas ferramentas MCP (ADR 0032); `null` se foi o usuário. */
  started_by: string | null;
};

/** Um serviço do projeto com o estado da execução de uma tarefa, na worktree dela (`/tasks/{id}/services*`). */
export type TaskService = Service & { task_id: string };

export interface TerminalTarget {
  /** `null`: shell do usuário, só em pastas de projetos ou de tarefas. */
  agent: AgentKind | null;
  cwd: string;
  session_id: string | null;
  /** Tarefa aberta no terminal: o daemon tira dela agent, pasta e sessão e abre um turno com o MCP dela. */
  task_id?: string | null;
}

export interface TerminalInfo extends TerminalTarget {
  id: string;
  exit_code: number | null;
  task_id: string | null;
}

/** De onde vêm as linhas de uso (`?source=`). */
export type UsageSource = "tasks" | "sessions" | "journal" | "all";
export type UsageForecastParams = {
  /** O diário não entra na projeção. */
  source: Exclude<UsageSource, "journal">;
  metric: ForecastMetric;
  period: ForecastPeriod;
  /** Orçamento do período, na unidade da métrica. */
  budget?: number | null;
};

/** Token com escopo da API, para um sistema externo (`GET /tokens`; nunca traz o valor nem o hash).
 * Escrito à mão: o tipo do Rust (`av_core::store::ApiToken`) não é exportado pelo ts-rs. */
export interface ApiToken {
  id: string;
  name: string;
  scopes: string[];
  created_at: string;
  last_used_at: string | null;
}

/** Um escopo da API (`GET /scopes`), com a descrição do daemon. */
export interface ApiScope {
  name: string;
  description: string;
}

/** Resposta de `POST /tokens`: o único momento em que o valor (`token`) aparece. */
export interface CreatedApiToken {
  id: string;
  name: string;
  scopes: string[];
  created_at: string;
  token: string;
}

/** Mudanças de `meta` em `PUT /tasks/{id}/meta`: `set` grava, `unset` apaga. */
export interface TaskMetaChange {
  set?: Record<string, string>;
  unset?: string[];
}

/** Webhook de fim de tarefa (configuração do daemon, `GET/POST /webhook`). */
export interface WebhookSettings {
  enabled: boolean;
  url: string;
  format: "json" | "text";
  completed: boolean;
  failed: boolean;
  cancelled: boolean;
  review: boolean;
  subtasks: boolean;
  /** Pastas de projetos; vazia avisa de todos. */
  projects?: string[];
  /** Etiquetas; vazia avisa de todas as tarefas. */
  labels?: string[];
}

/** Integração com o code-index (configuração do daemon, `GET/POST /code-index`). O login é o do `code-index login`. */
export interface CodeIndexSettings {
  enabled: boolean;
  /** Servidor; vazio usa o do ambiente ou do `code-index login`. */
  url: string;
}

export type AiMemoryState = "off" | "not_installed" | "server_down" | "needs_token" | "ready";

export interface AiMemoryCounts {
  sessions: number;
  observations: number;
  pages_latest: number;
}

/** Resultado da sonda do ai-memory (`GET /ai-memory/status`). */
export interface AiMemoryStatus {
  state: AiMemoryState;
  path?: string;
  version?: string;
  server_version?: string;
  counts?: AiMemoryCounts;
  url: string;
  /** O que fazer quando o estado não é `ready`; vazio em `ready`. */
  problem: string;
}

/** Preferências do ai-memory guardadas no daemon (`GET/PUT /ai-memory/settings`). */
export interface AiMemorySettings {
  enabled: boolean;
  handoff: boolean;
}

export type AiMemoryKind = "hooks" | "mcp";

export interface AiMemoryAgentWiring {
  agent: AgentKind;
  label: string;
  /** Nome do agente para o ai-memory; ausente quando não há suporte. */
  name?: string;
  supported: boolean;
  hooks: boolean;
  mcp: boolean;
  problem?: string;
}

/** Matriz de ligação por CLI (`GET /ai-memory/wiring`). */
export interface AiMemoryWiring {
  agents: AiMemoryAgentWiring[];
  problem?: string;
}

/** Prévia ou aplicação da ligação (`POST /ai-memory/cli/preview` e `/cli/apply`). */
export interface AiMemoryInstallOutput {
  agent: AgentKind;
  kind: AiMemoryKind;
  command: string;
  stdout: string;
  stderr: string;
  applied: boolean;
}

export interface AiMemoryContainer {
  running: boolean;
  status: string;
  restart: string;
  image: string;
  /** Se usa exatamente a imagem fixada por digest. */
  pinned: boolean;
}

/** Estado do Docker e do contêiner do servidor (`GET /ai-memory/docker`). */
export interface AiMemoryDockerState {
  installed: boolean;
  running: boolean;
  server_os?: string;
  version?: string;
  container?: AiMemoryContainer;
  /** Por que o Docker ou o contêiner não está pronto; vazio quando está. */
  problem: string;
}

export type AiMemoryDockerAction = "start" | "stop";

/** `GET /projects/{id}/ai-memory-marker`: se a raiz do projeto tem o `.ai-memory.toml` (o conteúdo não é lido). */
export interface AiMemoryMarkerState {
  path: string;
  exists: boolean;
}

/** O `.ai-memory.toml` criado. */
export interface AiMemoryMarker {
  path: string;
  workspace: string;
  project: string;
}

export interface LiveNarrationSettings {
  base_url: string;
  model: string;
  temperature: number;
  max_tokens: number;
  timeout_secs: number;
  prompt: string;
  /** Minutos até a conversa do narrador recomeçar; 0 faz de cada lote um chat novo. */
  context_minutes: number;
  /** Tamanho do contexto (tokens) a partir do qual a conversa recomeça. */
  context_tokens: number;
  /** Esforço de raciocínio (`reasoning_effort`); `null` não manda o campo e, no llama-swap, desliga o raciocínio. */
  effort?: string | null;
  /** De onde vem a chave da API: a chave salva no daemon, uma variável dele ou um comando. Nunca o valor. */
  credential?: ApiCredential | null;
}

export interface LiveNarrationConfiguration {
  settings: LiveNarrationSettings;
  defaults: LiveNarrationSettings;
  /** A chave salva no daemon (só o host a que ela pertence). */
  key?: { host: string } | null;
}

/**
 * De onde vem a chave de uma API: a chave salva no daemon, uma variável dele ou um comando. Nunca o valor. O cofre
 * vale só nas conexões: a narração e o resumo não o aceitam.
 */
export type ApiCredential = Exclude<CredentialSource, { from: "vault" }> | { from: "stored" };

/** Provedor do modelo de resumo do diário (decisão 0014). */
export type SummaryProvider =
  | { kind: "openai"; base_url: string; model: string; credential?: ApiCredential | null }
  | { kind: "anthropic"; model: string; credential?: ApiCredential | null }
  | { kind: "cli"; agent: AgentKind; model?: string | null };

export interface SummarySettings {
  provider: SummaryProvider;
  /** Limite da resposta de cada chamada. */
  max_tokens: number;
  timeout_secs: number;
  /** Tamanho máximo da evidência por chamada, em tokens; acima disso, trechos. */
  budget_tokens: number;
  /** Esforço de raciocínio; `null` usa o padrão do modelo. */
  effort?: string | null;
}

/** De onde a chamada do resumo sai. */
export interface SummaryProviderInfo {
  kind: "openai" | "anthropic" | "cli";
  /** O host da API ou `cli:<agent>`. */
  name: string;
  model: string | null;
  /** O conteúdo sai da máquina. */
  external: boolean;
}

export interface SummaryConfiguration {
  settings: SummarySettings;
  defaults: SummarySettings;
  key?: { host: string } | null;
  /** A chave salva do narrador (só o host): o resumo usa quando não tem a dele para o mesmo host. */
  narrator_key?: { host: string } | null;
  provider: SummaryProviderInfo;
}

/** Estimativa de um resumo antes de rodar. */
export interface SummaryEstimate {
  provider: SummaryProviderInfo;
  items: number;
  chars: number;
  chunks: number;
  calls: number;
  input_tokens: number;
  /** Teto: o limite da resposta por chamada. */
  output_tokens: number;
  cost_usd: number | null;
  /** Há um resumo anterior e o pedido lê só o que veio depois. */
  update: boolean;
  since: number | null;
  /** Por que não dá para rodar. */
  blocked: string | null;
}

export interface OverviewRequest {
  project_id: string;
  from: string;
  to: string;
  format: OverviewFormat;
  /** Origens sem resumo: resumir antes ou usar a evidência encurtada. */
  missing: "summarize" | "evidence";
  language?: "pt-BR" | "en";
}

export interface OverviewEstimate {
  provider: SummaryProviderInfo;
  sources: { target: JournalTarget; title: string; at: string; summarized: boolean }[];
  missing: number;
  summaries: SummaryEstimate | null;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number | null;
  blocked: string | null;
}

/** Filtro de `GET /api/journal`. */
export interface JournalQuery {
  level?: JournalLevel;
  task?: string;
  agent?: AgentKind;
  session?: string;
  project?: string;
  q?: string;
  limit?: number;
}

export interface LiveNarrationModel {
  id: string;
  name?: string;
  /** Quando a API informa se o modelo segue um esquema JSON. */
  structured_output?: boolean;
}

export type CodeIndexOrigin = "settings" | "env" | "file";

/** Como o daemon alcança o code-index (nunca inclui o token). */
export interface CodeIndexConnection {
  url: string | null;
  url_origin: CodeIndexOrigin | null;
  token_origin: CodeIndexOrigin | null;
  credentials_file: string | null;
  /** `http://` fora desta máquina: o token trafega sem TLS. */
  insecure: boolean;
  /** Por que não dá para consultar; `null` quando há URL e token. */
  problem: string | null;
}

export interface CodeIndexTest {
  url: string;
  subject: string | null;
  scopes: string[];
  can_read: boolean;
}

export interface CodeIndexRepo {
  name: string;
  display_name: string;
  status: string | null;
  language: string | null;
  layer: string | null;
  owners: string[];
  summary: string | null;
  tags: string[];
  card_stale: boolean;
  commit: string | null;
  indexed_at: string | null;
  default_branch: string | null;
  files: number;
}

export interface CodeIndexOverview {
  status: "indexed";
  server: string;
  repo: CodeIndexRepo;
  /** HEAD local contra o commit indexado; `null` quando o clone não tem esse commit. */
  local: { head: string; ahead: number; behind: number } | null;
  entrypoints: string[];
  central_files: { path: string; callers: number; files: number; symbol: string | null; line: number | null }[];
  docs: { title: string; url: string | null }[];
  docs_total: number;
  api_pages: number;
  uses: number;
  /** Repos que usam este, com o projeto local correspondente quando houver. */
  used_by: CodeIndexDependent[];
  used_by_total: number;
  /** Bibliotecas internas que este repo usa numa versão anterior à última. */
  outdated: (CodeIndexLibUse & { repo: string })[];
  vulnerabilities: {
    critical: number;
    high: number;
    medium: number;
    low: number;
    stale: boolean;
    fetched_at: string | null;
    project_url: string | null;
    libs: { lib: string; version: string | null; worst: string | null; ids: string[] }[];
  } | null;
  /** Seções que o servidor não entregou. */
  partial: string[];
  fetched_at: string;
}

export interface CodeIndexLibUse {
  lib: string;
  version: string | null;
  latest: string | null;
  behind: boolean;
  /** Manifesto onde a versão é declarada, no repo que usa. */
  path: string | null;
  line: number | null;
}

export interface CodeIndexDependent {
  name: string;
  display_name: string;
  project_id: string | null;
  project_name: string | null;
  libs: CodeIndexLibUse[];
}

/** O que o code-index sabe do repositório do projeto (`GET /projects/{id}/code-index`). */
export type ProjectCodeIndex =
  | { status: "disabled" }
  | { status: "not_configured"; problem: string }
  | { status: "no_remote" }
  | { status: "not_indexed"; remote: string }
  | CodeIndexOverview;

/** Pacote portátil de presets e modelos (`GET /config/export`); o daemon valida na importação. */
export type ConfigBundle = { version: number; presets: unknown[]; templates: unknown[] };

/** Filtros da estimativa; vazios ficam de fora. */
export interface EstimateQuery {
  agent?: AgentKind | null;
  model?: string | null;
  preset_id?: string | null;
  project?: string | null;
}

export const DAEMON_ADDR: string = import.meta.env.VITE_AV_ADDR ?? "127.0.0.1:7317";

/**
 * Credencial da API do daemon (token mestre). No app desktop o shell entrega o token pelo comando
 * `daemon_token` e o app fala direto com o daemon. No navegador (`pnpm dev`), o proxy do Vite
 * (`vite.config.ts`) lê o arquivo `token` e põe o cabeçalho em cada pedido: o app usa caminhos
 * relativos e o token nunca chega ao JavaScript.
 */
const direct = (): boolean => tauri() !== undefined;
const base = (): string => (direct() ? `http://${DAEMON_ADDR}/api` : "/api");
const wsBase = (): string => (direct() ? `ws://${DAEMON_ADDR}/api` : `ws://${window.location.host}/api`);

let token: string | null = null;
let tokenLoad: Promise<void> | null = null;

/** Busca o token no shell do desktop (uma vez). No navegador não há o que buscar. */
function loadToken(): Promise<void> {
  tokenLoad ??= (async () => {
    const desktop = tauri();
    if (!desktop) return;
    try {
      token = await desktop.core.invoke<string>("daemon_token");
    } catch {
      // Shell sem o comando: os pedidos saem sem credencial e o daemon responde 401 com o motivo.
      token = null;
    }
  })();
  return tokenLoad;
}

/** Cabeçalho `Authorization` dos pedidos HTTP, quando o app tem o token. */
async function authHeaders(): Promise<Record<string, string>> {
  await loadToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/** Subprotocolos de um WebSocket do daemon: `av.v1` e, com o token, `av.token.<token>` (o navegador
 *  não manda cabeçalho num WebSocket). O daemon responde com `av.v1`. */
function wsProtocols(): string[] {
  return token ? ["av.v1", `av.token.${token}`] : ["av.v1"];
}

/** Para os testes: esquece o token buscado. */
export function resetDaemonAuth(): void {
  token = null;
  tokenLoad = null;
}

export class ApiError extends Error {
  /** `code`: o nome estável do erro que o daemon manda junto do texto. */
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
  }
}

/**
 * Erros do daemon cujo texto é sempre o mesmo, traduzidos pelo `code`. Os outros (`invalid`,
 * `conflict`, `internal`) dizem o que houve no próprio texto, que o daemon escreve em português.
 */
/** Um app no catálogo agregado da loja (`GET /api/apps`). */
export interface AppCatalogEntry {
  source: string;
  trust: TrustLevel;
  app: string;
  summary: string;
  tags: string[];
  types: string[];
  /** A versão que o plano escolhe sem pedido. */
  latest?: string;
  versions: string[];
  installed?: { id: string; version: string };
}

/** Como cada fonte respondeu ao catálogo: a falha de uma não derruba as outras. */
export interface AppSourceState {
  name: string;
  trust: TrustLevel;
  store?: StoreInfo;
  error?: string;
  warnings: string[];
  fetched_at?: string;
  from_cache: boolean;
}

export interface AppCatalog {
  apps: AppCatalogEntry[];
  sources: AppSourceState[];
}

export interface AppCatalogFilters {
  q?: string;
  type?: string;
  source?: string;
  trust?: TrustLevel;
  refresh?: boolean;
}

/** O detalhe de um app (`GET /api/apps/{source}/{app}`): o índice e o manifesto da versão mostrada. */
export interface StoreAppDetail {
  source: AppSource;
  store: StoreInfo;
  app: string;
  entry: CatalogApp;
  version: string;
  manifest?: AppManifest;
  manifest_sha256?: string;
  manifest_error?: string;
  installed?: InstalledApp;
  warnings: string[];
}

export interface AppPlanRequest {
  source: string;
  app: string;
  version?: string;
  project?: string | null;
  /** Troca a versão instalada por esta (o plano diz qual em `replaces`). */
  update?: boolean;
}

/** Uma tela de app instalado (`GET /api/apps/screens`). `error` diz por que ela não abre. */
export interface AppScreenEntry {
  installed: string;
  source: string;
  app: string;
  app_name: string;
  version: string;
  trust: TrustLevel;
  id: string;
  title: string;
  summary?: string;
  order: number;
  error?: string;
}

/** Um objeto que o app criou, como a tela o vê. */
export interface AppScreenItem {
  item: string;
  kind: CreatedKind;
  label: string;
  target: string;
}

/** Uma tela aberta: a tela conferida pelo daemon, as outras do app, os hosts que os links podem abrir e os dados. */
export interface AppScreenView {
  entry: AppScreenEntry;
  screen: ScreenDoc;
  screens: AppScreenEntry[];
  hosts: string[];
  context: { app: Record<string, unknown>; config: Record<string, string>; items: AppScreenItem[] };
}

/** Um problema de leitura (`app.yaml`, tela), com o caminho do campo e a posição. */
export interface ReadDiagnostic {
  code: string;
  severity: "error" | "warning" | "hint";
  message: string;
  fix: string;
  path: string;
  line: number;
  col: number;
}

/** O texto conferido: o valor lido, quando passou, e os problemas. */
export interface Checked<T> {
  value?: T;
  diagnostics: ReadDiagnostic[];
}

/** O que o empacotar gravou na loja local. */
export interface PackageResult {
  location: string;
  app: string;
  version: string;
  manifest: string;
  files: string[];
  warnings: string[];
}

export interface AppInstallRequest extends AppPlanRequest {
  plan_hash: string;
  typed_id: string;
  config?: Record<string, string>;
}

const ERROR_CODES = new Set([
  "pending_not_found",
  "task_not_found",
  "task_not_running",
  "task_busy",
  "permission_not_open",
  "project_not_found",
  "preset_not_found",
  "template_not_found",
  "service_not_found",
  "job_not_found",
  "unauthorized",
  "plugin_not_found",
  "approval_mismatch",
  "plugin_not_enabled",
  "plugin_already_installed",
  "docbot_not_found",
  "schedule_not_found",
  "case_not_found",
  "approval_not_found",
  "store_not_found",
  "link_in_use",
  "model_blocked",
]);

/** Monta o erro de uma resposta recusada: JSON do daemon (`error` e `code`) ou texto puro do axum. */
function apiError(raw: string, status: number): ApiError {
  let message: string | undefined;
  let code: string | undefined;
  try {
    const body = JSON.parse(raw) as { error?: string; code?: string };
    message = body.error;
    code = body.code;
  } catch {
    message = raw.trim().slice(0, 300) || undefined;
  }
  if (code && ERROR_CODES.has(code)) message = i18next.t(`error.code.${code}`);
  return new ApiError(message ?? i18next.t("error.daemonResponse", { status }), status, code);
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(`${base()}${path}`, {
    ...init,
    headers: { ...(init?.body ? { "Content-Type": "application/json" } : {}), ...(await authHeaders()) },
  });
  if (!resp.ok) {
    // As recusas do axum (JSON que não bate com o tipo, de um daemon de outra versão) vêm em texto puro.
    throw apiError(await resp.text().catch(() => ""), resp.status);
  }
  const text = await resp.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

export interface UsageHistoryScope {
  source: "tasks" | "sessions" | "all";
  from: string;
  to: string;
}

export type UsageHistorySummary = Pick<UsageHistory, "deliveries" | "coverage" | "work">;
export type UsageAttemptsPage = Pick<UsageHistory, "attempts" | "more_attempts">;

async function exportUsageHistory(scope: UsageHistoryScope): Promise<string> {
  const { source, from, to } = scope;
  const response = await fetch(`${base()}/stats/usage/export?${new URLSearchParams({ source, from, to })}`, {
    headers: await authHeaders(),
  });
  if (!response.ok) throw apiError(await response.text().catch(() => ""), response.status);
  return response.text();
}

/** A conversa da tarefa em Markdown (`GET /tasks/{id}/export`). */
async function exportTask(id: string, tools: boolean): Promise<string> {
  const resp = await fetch(`${base()}/tasks/${id}/export?tools=${tools}`, { headers: await authHeaders() });
  if (!resp.ok) {
    // As recusas do axum (JSON que não bate com o tipo, de um daemon de outra versão) vêm em texto puro.
    throw apiError(await resp.text().catch(() => ""), resp.status);
  }
  return resp.text();
}

/** Guarda um arquivo (imagem, PDF ou texto) para anexar a uma mensagem (`POST /tasks/{id}/attachments`). */
/** `?name=` com o nome do arquivo (o daemon o limpa e usa no nome guardado). */
const attachmentQuery = (file: Blob) => (file instanceof File && file.name ? `?name=${encodeURIComponent(file.name)}` : "");

async function uploadAttachment(id: string, file: Blob): Promise<Attachment> {
  const resp = await fetch(`${base()}/tasks/${id}/attachments${attachmentQuery(file)}`, {
    method: "POST",
    body: file,
    headers: { "Content-Type": file.type || "application/octet-stream", ...(await authHeaders()) },
  });
  if (!resp.ok) throw apiError(await resp.text().catch(() => ""), resp.status);
  return (await resp.json()) as Attachment;
}

/** Guarda um arquivo para a primeira mensagem de uma tarefa ainda não enviada (`POST /attachments`). */
async function uploadPendingAttachment(file: Blob): Promise<Attachment> {
  const resp = await fetch(`${base()}/attachments${attachmentQuery(file)}`, {
    method: "POST",
    body: file,
    headers: { "Content-Type": file.type || "application/octet-stream", ...(await authHeaders()) },
  });
  if (!resp.ok) throw apiError(await resp.text().catch(() => ""), resp.status);
  return (await resp.json()) as Attachment;
}

/** Guarda a imagem de um avatar (PNG, JPEG ou WebP, até 1 MiB) e devolve o id (`POST /avatars`). */
async function uploadAvatar(file: Blob): Promise<{ id: string }> {
  const resp = await fetch(`${base()}/avatars`, {
    method: "POST",
    body: file,
    headers: { "Content-Type": file.type || "application/octet-stream", ...(await authHeaders()) },
  });
  if (!resp.ok) throw apiError(await resp.text().catch(() => ""), resp.status);
  return (await resp.json()) as { id: string };
}

/** A imagem de um avatar enviado (`GET /avatars/{id}`); vem com o token, por isso não vai direto no `src`. */
async function avatarBlob(id: string): Promise<Blob> {
  const resp = await fetch(`${base()}/avatars/${encodeURIComponent(id)}`, { headers: await authHeaders() });
  if (!resp.ok) throw apiError(await resp.text().catch(() => ""), resp.status);
  return resp.blob();
}

/** A cópia da imagem `n` de uma pendência (`GET /pending/{id}/attachments/{n}`); vem com o token. */
async function pendingAttachmentBlob(id: string, n: number): Promise<Blob> {
  const resp = await fetch(`${base()}/pending/${encodeURIComponent(id)}/attachments/${n}`, { headers: await authHeaders() });
  if (!resp.ok) throw apiError(await resp.text().catch(() => ""), resp.status);
  return resp.blob();
}

/** O arquivo de um anexo, para mostrar (`GET /tasks/{id}/attachments/{name}`). */
async function attachmentBlob(id: string, name: string): Promise<Blob> {
  const resp = await fetch(`${base()}/tasks/${id}/attachments/${encodeURIComponent(name)}`, { headers: await authHeaders() });
  if (!resp.ok) throw apiError(await resp.text().catch(() => ""), resp.status);
  return resp.blob();
}

/** Uma imagem do item que precisa do login da fonte (`GET /projects/{id}/work-items/{item}/image`). */
async function workItemImage(projectId: string, provider: IntegrationProvider, id: string, url: string): Promise<Blob> {
  const query = new URLSearchParams({ provider, url });
  const resp = await fetch(`${base()}/projects/${projectId}/work-items/${encodeURIComponent(id)}/image?${query}`, {
    headers: await authHeaders(),
  });
  if (!resp.ok) throw apiError(await resp.text().catch(() => ""), resp.status);
  return resp.blob();
}

/** Uma imagem de fora citada numa resposta do agent, baixada pelo daemon (`GET /tasks/{id}/remote-image`). */
async function taskRemoteImage(id: string, url: string): Promise<Blob> {
  const resp = await fetch(`${base()}/tasks/${id}/remote-image?${new URLSearchParams({ url })}`, { headers: await authHeaders() });
  if (!resp.ok) throw apiError(await resp.text().catch(() => ""), resp.status);
  return resp.blob();
}

/** O diff inteiro da worktree para `git apply` (`GET /tasks/{id}/patch`). */
async function taskPatch(id: string): Promise<string> {
  const resp = await fetch(`${base()}/tasks/${id}/patch`, { headers: await authHeaders() });
  if (!resp.ok) {
    // As recusas do axum (JSON que não bate com o tipo, de um daemon de outra versão) vêm em texto puro.
    throw apiError(await resp.text().catch(() => ""), resp.status);
  }
  return resp.text();
}

/** As tarefas do filtro em CSV (`GET /tasks/export.csv`), com BOM para o Excel. */
async function exportTasksCsv(filter: TaskFilter, sep: "," | ";"): Promise<string> {
  const params = filterParams(filter, new URLSearchParams({ sep }));
  const resp = await fetch(`${base()}/tasks/export.csv?${params}`, { headers: await authHeaders() });
  if (!resp.ok) {
    // As recusas do axum (JSON que não bate com o tipo, de um daemon de outra versão) vêm em texto puro.
    throw apiError(await resp.text().catch(() => ""), resp.status);
  }
  return resp.text();
}

/** Subpastas de uma pasta do host, para o navegador de pastas de **Adicionar projeto** (`GET /projects/browse`). */
export interface DirListing {
  path: string;
  parent: string | null;
  dirs: { name: string; path: string }[];
}

/** Projeto achado dentro de uma pasta; `git` falso: só tem manifesto (`package.json`, `pom.xml`...). */
export interface DiscoveredProject {
  name: string;
  path: string;
  git: boolean;
}

/** Projetos dentro de uma pasta do host (`GET /projects/discover`); a própria pasta não entra. */
export interface ProjectDiscoveryResult {
  path: string;
  projects: DiscoveredProject[];
  truncated: boolean;
}

/** Item da lista de uma fonte, com o nível em que ele entra no planejamento do projeto. */
export interface ListedWorkItem extends WorkItem {
  plan_kind?: PlannedWorkKind;
}

export type ContextRef = { kind: "project_file"; projectId: string; path: string } | { kind: "git" } | { kind: "task"; id: string };

export const api = {
  /** Espera o token do desktop; o `main.tsx` chama antes de montar, para os WebSockets já o terem. */
  ready: loadToken,
  wsProtocols,
  exportTask,
  taskPatch,
  exportTasksCsv,
  health: () => request<DaemonHealth>("/health"),
  systemTools: () => request<SystemTools>("/system/tools"),
  /** Estado do ai-jail; com `smoke`, roda também o teste real (até 15 s). */
  aiJailStatus: (smoke = false) => request<AiJailStatus>(`/ai-jail/status${smoke ? "?smoke=true" : ""}`),
  system: () => request<SystemInfo>("/system"),
  presets: () => request<Preset[]>("/presets"),
  activity: () => request<TaskActivity[]>("/tasks/activity"),
  limits: () => request<AgentLimits[]>("/limits"),
  presetUsage: (days: number) => request<PresetUsage[]>(`/stats/presets?days=${days}`),
  favoritePrompts: () => request<string[]>("/prompts/favorites"),
  setFavoritePrompts: (list: string[]) =>
    request<string[]>("/prompts/favorites", { method: "PUT", body: JSON.stringify(list) }),
  createPreset: (input: PresetInput) =>
    request<Preset>("/presets", { method: "POST", body: JSON.stringify(input) }),
  updatePreset: (id: string, input: PresetInput) =>
    request<Preset>(`/presets/${id}`, { method: "PUT", body: JSON.stringify(input) }),
  deletePreset: (id: string) => request<void>(`/presets/${id}`, { method: "DELETE" }),
  duplicatePreset: (id: string) => request<Preset>(`/presets/${id}/duplicate`, { method: "POST" }),
  agents: () => request<AgentInfo[]>("/agents"),
  models: (kind: AgentKind, signal?: AbortSignal) =>
    request<ModelInfo[]>(`/agents/${kind}/models`, { signal }),
  dashboardTasks: () => request<TaskSummary[]>("/tasks/dashboard"),
  tasks: (limit = 200, before?: string, filter: TaskFilter = {}) => {
    const params = filterParams(filter, new URLSearchParams({ limit: String(limit) }));
    if (before) params.set("before", before);
    return request<Task[]>(`/tasks?${params}`);
  },
  task: (id: string) => request<Task>(`/tasks/${id}`),
  /** A tarefa raiz e todas as subtarefas delegadas a partir dela, da mais antiga à mais nova. */
  taskTree: (id: string) => request<Task[]>(`/tasks/${id}/tree`),
  taskCounts: (filter: TaskFilter = {}) => {
    const params = filterParams(filter).toString();
    return request<TaskCounts>(`/tasks/counts${params ? `?${params}` : ""}`);
  },
  /** Uso dos últimos `days` dias, agrupado no fuso do navegador. */
  usage: (days: number, source: UsageSource = "tasks") =>
    request<UsageRow[]>(
      `/stats/usage?days=${days}&tz_offset=${-new Date().getTimezoneOffset()}${source === "tasks" ? "" : `&source=${source}`}`,
    ),
  /** Projeção do uso até o fim do período, no fuso do navegador (`crates/core/src/forecast.rs`). */
  usageForecast: ({ source, metric, period, budget }: UsageForecastParams) => {
    const params = new URLSearchParams({ source, metric, period, tz_offset: String(-new Date().getTimezoneOffset()) });
    if (budget != null) params.set("budget", String(budget));
    return request<UsageForecast>(`/stats/usage/forecast?${params}`);
  },
  exportUsageHistory,
  usageHistorySummary: ({ source, from, to }: UsageHistoryScope) =>
    request<UsageHistorySummary>(`/stats/usage/history?${new URLSearchParams({ source, from, to, limit: "1" })}`),
  /** Uma página das tentativas do histórico, da mais nova para a mais antiga. */
  usageAttempts: ({ source, from, to }: UsageHistoryScope, offset: number, limit: number) =>
    request<UsageAttemptsPage>(`/stats/usage/history?${new URLSearchParams({
      source, from, to, offset: String(offset), limit: String(limit),
    })}`),
  purgeUsageHistory: (scope: UsageHistoryScope) =>
    request<UsagePurged>("/stats/usage/purge", {
      method: "POST", body: JSON.stringify({ ...scope, confirm: true }),
    }),
  /** Abre o job `usage.recalculate`; o `result` dele é um `UsageRecalculated`. */
  recalculateUsageHistory: () =>
    request<Job>("/stats/usage/recalculate", {
      method: "POST", body: JSON.stringify({ confirm: true }),
    }),
  search: (q: string, limit = 50, signal?: AbortSignal, project?: string) =>
    request<SearchResult[]>(`/search?${new URLSearchParams({ q, limit: String(limit), ...(project ? { project } : {}) })}`, { signal }),
  templates: () => request<TaskTemplate[]>("/templates"),
  createTemplate: (input: TemplateInput) =>
    request<TaskTemplate>("/templates", { method: "POST", body: JSON.stringify(input) }),
  updateTemplate: (id: string, input: TemplateInput) =>
    request<TaskTemplate>(`/templates/${id}`, { method: "PUT", body: JSON.stringify(input) }),
  deleteTemplate: (id: string) => request<void>(`/templates/${id}`, { method: "DELETE" }),
  duplicateTemplate: (id: string) => request<TaskTemplate>(`/templates/${id}/duplicate`, { method: "POST" }),
  /** Roda o modelo no projeto dele ou em `projectId`. */
  runTemplate: (id: string, projectId?: string | null, vars: Record<string, string> = {}) =>
    request<Task>(`/templates/${id}/run`, { method: "POST", body: JSON.stringify({ project_id: projectId ?? null, vars }) }),
  /** Apaga (ou, com `dryRun`, conta) tarefas encerradas há mais de `days` dias. */
  prune: (days: number, includeReview: boolean, dryRun: boolean) =>
    request<PruneReport>("/tasks/prune", {
      method: "POST",
      body: JSON.stringify({ days, include_review: includeReview, dry_run: dryRun }),
    }),
  /** Continua uma sessão local da CLI como tarefa (ou chat do painel, com `chat`) do daemon, na pasta da sessão. */
  /** Com `to` (outra CLI), a conversa segue nela com o histórico da sessão nas instruções, em vez de retomar (ADR 0054). */
  continueSession: (agent: AgentKind, sessionId: string, body: { prompt: string; autonomy: Autonomy; chat?: boolean; to?: AgentKind }) =>
    request<Task>(`/sessions/${agent}/${encodeURIComponent(sessionId)}/continue`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  /** Primeira linha de `<cli> --version`; `refresh` ignora o cache de 10 min do daemon. */
  agentVersion: (kind: AgentKind, refresh = false) =>
    request<{ version: string }>(`/agents/${kind}/version${refresh ? "?refresh=true" : ""}`),
  /** Login da CLI pelo comando de status dela; abre processos a cada chamada (só a pedido do assistente). */
  agentLogin: (kind: AgentKind) => request<AgentLogin>(`/agents/${kind}/login`),
  /** Fixa/desafixa, anota e etiqueta a tarefa (`labels` substitui a lista inteira). */
  annotateTask: (id: string, body: AnnotateBody) =>
    request<Task>(`/tasks/${id}/annotate`, { method: "POST", body: JSON.stringify(body) }),
  /** Etiquetas em uso, das mais usadas às menos usadas. */
  labels: () => request<LabelCount[]>("/labels"),
  /** Worktrees abertas (com tamanho) e pastas órfãs na pasta de worktrees do daemon. */
  worktrees: () => request<WorktreeReport>("/worktrees"),
  /** O que o merge de cada worktree aberta encontraria agora (só o token mestre). */
  worktreeChecks: () => request<WorktreeCheck[]>("/worktrees/checks"),
  /** Tokens com escopo da API (só o token mestre lista, cria e revoga). */
  tokens: () => request<ApiToken[]>("/tokens"),
  /** Os escopos que o daemon conhece, na ordem dele (`scopes::ALL`). */
  scopes: () => request<ApiScope[]>("/scopes"),
  createToken: (name: string, scopes: string[]) =>
    request<CreatedApiToken>("/tokens", { method: "POST", body: JSON.stringify({ name, scopes }) }),
  revokeToken: (id: string) => request<void>(`/tokens/${id}`, { method: "DELETE" }),
  /** Feed durável de mudanças das tarefas depois do cursor `after` (o `next` da página anterior). */
  changes: (after = 0, limit?: number) =>
    request<TaskChanges>(`/changes?after=${after}${limit != null ? `&limit=${limit}` : ""}`),
  /** Grava e apaga chaves de `meta` da tarefa numa operação só. */
  setTaskMeta: (id: string, change: TaskMetaChange) =>
    request<Task>(`/tasks/${id}/meta`, { method: "PUT", body: JSON.stringify(change) }),
  webhook: () => request<WebhookSettings>("/webhook"),
  connections: () => request<Connection[]>("/connections"),
  createConnection: (input: ConnectionInput) =>
    request<Connection>("/connections", { method: "POST", body: JSON.stringify(input) }),
  updateConnection: (name: string, input: ConnectionInput) =>
    request<Connection>(`/connections/${encodeURIComponent(name)}`, { method: "PUT", body: JSON.stringify(input) }),
  deleteConnection: (name: string) => request<void>(`/connections/${encodeURIComponent(name)}`, { method: "DELETE" }),
  /** Fala com a conexão da tela (salva ou não) e lista as ferramentas. */
  testConnection: (input: ConnectionInput) =>
    request<ConnectionTestResult>("/connections/test", { method: "POST", body: JSON.stringify(input) }),
  connectionCandidates: () => request<ConnectionCandidate[]>("/connections/import"),
  connectionUsage: (days: number) => request<ConnectionUsage>(`/connections/usage?days=${days}`),
  vault: () => request<VaultOverview>("/vault"),
  /** Define ou troca o valor; `confirmName` é o nome digitado pela pessoa (o daemon recusa se não conferir). */
  setVaultSecret: (name: string, value: string, confirmName: string) =>
    request<VaultEntry>(`/vault/${encodeURIComponent(name)}`, { method: "PUT", body: JSON.stringify({ value, confirm_name: confirmName }) }),
  deleteVaultSecret: (name: string) =>
    request<{ name: string; used_by: VaultUse[] }>(`/vault/${encodeURIComponent(name)}`, { method: "DELETE" }),
  /** O histórico de um nome: só a ação e a hora, nunca o valor. */
  vaultHistory: (name: string) => request<{ events: VaultEvent[] }>(`/vault/${encodeURIComponent(name)}/history`),
  // Dify: só o token mestre; nenhuma resposta traz valor de segredo, a não ser o token de um gatilho ao ligar ou trocar.
  difyStatus: () => request<DifyStatus>("/dify/status"),
  saveDifyConnection: (connection: DifyConnection) =>
    request<DifyStatus>("/dify/connection", { method: "PUT", body: JSON.stringify(connection) }),
  /** Testa a ligação mostrada, sem gravar; `null` testa a gravada. */
  testDifyConnection: (connection: DifyConnection | null) =>
    request<DifyTestReport>("/dify/connection/test", { method: "POST", ...(connection ? { body: JSON.stringify(connection) } : {}) }),
  difyApps: () => request<DifyAppList>("/dify/apps"),
  difyApp: (id: string) => request<DifyAppDetail>(`/dify/apps/${encodeURIComponent(id)}`),
  /** Cria a chave do app pelo console e a guarda no cofre; responde o nome, nunca o valor. */
  useDifyApp: (id: string) => request<DifyAppKey>(`/dify/apps/${encodeURIComponent(id)}/use`, { method: "POST" }),
  runDifyApp: (id: string, inputs: Record<string, unknown>, timeoutSeconds?: number) =>
    request<DifyRunResult>(`/dify/apps/${encodeURIComponent(id)}/run`, {
      method: "POST",
      body: JSON.stringify({ inputs, ...(timeoutSeconds ? { timeout_seconds: timeoutSeconds } : {}) }),
    }),
  difyTriggers: () => request<DifyTriggers>("/dify/triggers"),
  enableDifyTrigger: (id: string, project: string) =>
    request<DifyTriggerToken>(`/dify/triggers/${encodeURIComponent(id)}/enable`, { method: "POST", body: JSON.stringify({ project }) }),
  rotateDifyTrigger: (id: string) => request<DifyTriggerToken>(`/dify/triggers/${encodeURIComponent(id)}/rotate`, { method: "POST" }),
  disableDifyTrigger: (id: string) =>
    request<{ id: string; enabled: false }>(`/dify/triggers/${encodeURIComponent(id)}/disable`, { method: "POST" }),
  skills:() => request<Skill[]>("/skills"),
  /** Os programas de que skills e workflows precisam e se estão instalados (ADR 0053). Só procura no PATH. */
  checkRequirements: (body: { skills?: string[]; workflows?: string[]; project?: string | null }) =>
    request<RequirementsReport>("/requirements/check", { method: "POST", body: JSON.stringify(body) }),
  skill: (name: string) => request<{ skill: Skill; content: string }>(`/skills/${encodeURIComponent(name)}`),
  createSkill: (body: { name: string; content: string; everywhere: boolean; terminal: boolean }) =>
    request<Skill>("/skills", { method: "POST", body: JSON.stringify(body) }),
  updateSkill: (name: string, body: { rename?: string; content?: string; everywhere?: boolean; terminal?: boolean }) =>
    request<Skill>(`/skills/${encodeURIComponent(name)}`, { method: "PUT", body: JSON.stringify(body) }),
  skillFile: (name: string, path: string) =>
    request<{ path: string; content: string }>(`/skills/${encodeURIComponent(name)}/file?path=${encodeURIComponent(path)}`),
  saveSkillFile: (name: string, path: string, content: string) =>
    request<void>(`/skills/${encodeURIComponent(name)}/file`, { method: "PUT", body: JSON.stringify({ path, content }) }),
  deleteSkill: (name: string) => request<void>(`/skills/${encodeURIComponent(name)}`, { method: "DELETE" }),
  skillCandidates: () => request<SkillCandidate[]>("/skills/import"),
  /** `path` escolhe a pasta quando o nome aparece em mais de uma; `target` importa com outro nome. */
  importSkill: (origin: string, name: string, opts: { path?: string; target?: string } = {}) =>
    request<Skill>("/skills/import", { method: "POST", body: JSON.stringify({ origin, name, ...opts }) }),
  cliLinks: () => request<CliLinks>("/hub/clis"),
  /** `account` é a conta do Claude Code (`CliLink.account`); sem ela, a principal. */
  setCliSessionHooks: (agent: AgentKind, on: boolean, account?: string | null) =>
    request<CliLinks>(`/hub/clis/${agent}/hooks${accountQuery(account)}`, { method: on ? "POST" : "DELETE" }),
  setCliLink: (agent: AgentKind, on: boolean, account?: string | null) =>
    request<CliLinks>(`/hub/clis/${agent}${accountQuery(account)}`, { method: on ? "POST" : "DELETE" }),
  /** Instala, atualiza ou tira a skill do agent-vision na CLI, sem mexer no MCP. */
  setCliSkill: (agent: AgentKind, on: boolean, account?: string | null) =>
    request<CliLinks>(`/hub/clis/${agent}/skill${accountQuery(account)}`, { method: on ? "POST" : "DELETE" }),
  /** As ferramentas que a tarefa recebe agora e o que ficou de fora, com o motivo. */
  taskTools: (id: string) => request<ToolsReport>(`/tasks/${id}/tools`),
  pluginExtensions: (id: string) => request<Record<string, unknown>>(`/plugins/${encodeURIComponent(id)}/extensions`),
  setPluginExtensions: (id: string, policy: Record<string, unknown>) =>
    request<Record<string, unknown>>(`/plugins/${encodeURIComponent(id)}/extensions`, { method: "PUT", body: JSON.stringify(policy) }),
  pluginDiagnostics: (id: string) => request<PluginDiagnostics>(`/plugins/${encodeURIComponent(id)}/diagnostics`),
  pluginAction: (plugin: string, action: string, task_id?: string, screen = false, interaction?: PluginInteraction, context?: PluginMenuContext | { surface: "dashboard" | "chat" | "message"; project_id?: string }) =>
    request<PluginPanelData>(`/plugins/${encodeURIComponent(plugin)}/actions/${encodeURIComponent(action)}`, {
      method: "POST", body: JSON.stringify({ task_id, screen, interaction, ...context }),
    }),
  pluginCatalog: () => request<{ version: number; plugins: { id: string; name: string; version: string; description: string; runtime: string }[] }>("/plugins/catalog"),
  installOfficialPlugin: (id: string) => request<PluginInfo>(`/plugins/catalog/${encodeURIComponent(id)}/install`, { method: "POST" }),
  plugins: () => request<PluginInfo[]>("/plugins"),
  /** Liga com as permissões que o usuário viu; se o manifesto mudou nesse meio-tempo, o daemon recusa (409). */
  enablePlugin: (id: string, approval: PluginPermissions & { command: string[]; digest?: string; actions?: string[] }) =>
    request<PluginInfo>(`/plugins/${encodeURIComponent(id)}/enable`, { method: "POST", body: JSON.stringify(approval) }),
  disablePlugin: (id: string) => request<PluginInfo>(`/plugins/${encodeURIComponent(id)}/disable`, { method: "POST" }),
  restartPlugin: (id: string) => request<PluginInfo>(`/plugins/${encodeURIComponent(id)}/restart`, { method: "POST" }),
  pluginConfig: (id: string) => request<PluginConfig>(`/plugins/${encodeURIComponent(id)}/config`),
  /** Confere o caminho salvo de uma ponte com plano (ai-memory, Code Index), sem rodar ferramentas. */
  probePlugin: (id: string) =>
    request<{ transport: "server" | "cli"; tools: number }>(`/plugins/${encodeURIComponent(id)}/probe`, { method: "POST" }),
  savePluginConfig: (id: string, values: Record<string, unknown>) =>
    request<PluginConfig>(`/plugins/${encodeURIComponent(id)}/config`, { method: "PUT", body: JSON.stringify(values) }),
  pluginLogs: (id: string) => request<PluginLogLine[]>(`/plugins/${encodeURIComponent(id)}/logs`),
  saveWebhook: (settings: WebhookSettings) =>
    request<WebhookSettings>("/webhook", { method: "POST", body: JSON.stringify(settings) }),
  /** Manda um aviso de exemplo com a configuração da tela, sem salvar. */
  testWebhook: (settings: WebhookSettings) =>
    request<{ ok: boolean }>("/webhook/test", { method: "POST", body: JSON.stringify(settings) }),
  codeIndex: () => request<{ settings: CodeIndexSettings; connection: CodeIndexConnection }>("/code-index"),
  aiMemoryStatus: () => request<AiMemoryStatus>("/ai-memory/status"),
  aiMemorySettings: () => request<AiMemorySettings>("/ai-memory/settings"),
  saveAiMemorySettings: (settings: AiMemorySettings) =>
    request<AiMemorySettings>("/ai-memory/settings", { method: "PUT", body: JSON.stringify(settings) }),
  aiMemoryWiring: () => request<AiMemoryWiring>("/ai-memory/wiring"),
  previewAiMemoryCli: (input: { agent: AgentKind; kind: AiMemoryKind }) =>
    request<AiMemoryInstallOutput>("/ai-memory/cli/preview", { method: "POST", body: JSON.stringify(input) }),
  applyAiMemoryCli: (input: { agent: AgentKind; kind: AiMemoryKind; confirm: boolean }) =>
    request<Job>("/ai-memory/cli/apply", { method: "POST", body: JSON.stringify(input) }),
  aiMemoryDocker: () => request<AiMemoryDockerState>("/ai-memory/docker"),
  aiMemoryDockerAction: (action: AiMemoryDockerAction) =>
    request<Job>("/ai-memory/docker", { method: "POST", body: JSON.stringify({ action }) }),
  aiMemoryMarker: (project: string) => request<AiMemoryMarkerState>(`/projects/${project}/ai-memory-marker`),
  /** Cria o `.ai-memory.toml` do projeto com os padrões do daemon; já existindo, `409`. */
  createAiMemoryMarker: (project: string) =>
    request<AiMemoryMarker>(`/projects/${project}/ai-memory-marker`, { method: "POST", body: "{}" }),
  liveNarrationSettings: () => request<LiveNarrationConfiguration>("/live/narration/settings"),
  saveLiveNarrationSettings: (settings: LiveNarrationSettings) =>
    request<LiveNarrationConfiguration>("/live/narration/settings", { method: "PUT", body: JSON.stringify(settings) }),
  testLiveNarrationSettings: (settings: LiveNarrationSettings, language: "pt-BR" | "en") =>
    request<{ text: string | null; elapsed_ms: number }>("/live/narration/test", {
      method: "POST", body: JSON.stringify({ settings, language }),
    }),
  saveLiveNarrationKey: (key: string, baseUrl: string) =>
    request<{ host: string }>("/live/narration/key", { method: "PUT", body: JSON.stringify({ key, base_url: baseUrl }) }),
  deleteLiveNarrationKey: () => request<void>("/live/narration/key", { method: "DELETE" }),
  journal: (query: JournalQuery) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== "") params.set(key, String(value));
    return request<JournalEntry[]>(`/journal?${params}`);
  },
  deleteJournal: (id: string) => request<void>(`/journal/${id}`, { method: "DELETE" }),
  summarySettings: () => request<SummaryConfiguration>("/journal/settings"),
  saveSummarySettings: (settings: SummarySettings) =>
    request<SummaryConfiguration>("/journal/settings", { method: "PUT", body: JSON.stringify(settings) }),
  /** Salva a chave do resumo; sem endereço, ela é da API da Anthropic. */
  saveSummaryKey: (key: string, baseUrl?: string) =>
    request<{ host: string }>("/journal/key", { method: "PUT", body: JSON.stringify({ key, base_url: baseUrl }) }),
  deleteSummaryKey: () => request<void>("/journal/key", { method: "DELETE" }),
  summaryModels: (settings: SummarySettings) =>
    request<{ models: LiveNarrationModel[] }>("/journal/models", { method: "POST", body: JSON.stringify({ settings }) }),
  estimateSummary: (target: JournalTarget, update: boolean) =>
    request<SummaryEstimate>("/journal/summaries/estimate", { method: "POST", body: JSON.stringify({ target, update }) }),
  createSummary: (target: JournalTarget, update: boolean, language: "pt-BR" | "en") =>
    request<Job>("/journal/summaries", { method: "POST", body: JSON.stringify({ target, update, language }) }),
  estimateOverview: (request_: OverviewRequest) =>
    request<OverviewEstimate>("/journal/overviews/estimate", { method: "POST", body: JSON.stringify(request_) }),
  createOverview: (request_: OverviewRequest) =>
    request<Job>("/journal/overviews", { method: "POST", body: JSON.stringify(request_) }),
  benchmarks: () => request<BenchmarkSnapshot>("/benchmarks"),
  saveBenchmarkSettings: (settings: BenchmarkSettings) =>
    request<BenchmarkSnapshot>("/benchmarks/settings", { method: "PUT", body: JSON.stringify(settings) }),
  saveBenchmarkKey: (key: string) =>
    request<{ key_configured: boolean; key_source: BenchmarkKeySource }>("/benchmarks/key", {
      method: "PUT",
      body: JSON.stringify({ key }),
    }),
  deleteBenchmarkKey: () => request<void>("/benchmarks/key", { method: "DELETE" }),
  refreshBenchmarks: () => request<Job>("/benchmarks/refresh", { method: "POST" }),
  clearBenchmarkCache: () => request<void>("/benchmarks/cache", { method: "DELETE" }),
  liveNarrationModels: (settings: LiveNarrationSettings) =>
    request<{ models: LiveNarrationModel[] }>("/live/narration/models", { method: "POST", body: JSON.stringify({ settings }) }),
  saveCodeIndex: (settings: CodeIndexSettings) =>
    request<{ settings: CodeIndexSettings; connection: CodeIndexConnection }>("/code-index", { method: "POST", body: JSON.stringify(settings) }),
  /** Confere a conexão com a configuração da tela, sem salvar. */
  testCodeIndex: (settings: CodeIndexSettings) =>
    request<CodeIndexTest>("/code-index/test", { method: "POST", body: JSON.stringify(settings) }),
  /** O agent de ajuda (preset "Assistente code-index", o existente ou um novo) e a pasta das conversas sem projeto. */
  codeIndexAssistant: () => request<{ preset: Preset; cwd: string }>("/code-index/assistant", { method: "POST" }),
  projectCodeIndex: (id: string, refresh = false) =>
    request<ProjectCodeIndex>(`/projects/${id}/code-index${refresh ? "?refresh=true" : ""}`),
  /** Vincula a tarefa a um item; o título e o endereço vêm da fonte. */
  setTaskSource: (id: string, provider: IntegrationProvider, item: string) =>
    request<Task>(`/tasks/${id}/source`, { method: "PUT", body: JSON.stringify({ provider, id: item }) }),
  clearTaskSource: (id: string) => request<Task>(`/tasks/${id}/source`, { method: "DELETE" }),
  addTaskRelated: (id: string, provider: IntegrationProvider, item: string) =>
    request<Task>(`/tasks/${id}/related`, { method: "POST", body: JSON.stringify({ provider, id: item }) }),
  removeTaskRelated: (id: string, provider: IntegrationProvider, item: string) =>
    request<Task>(`/tasks/${id}/related?${new URLSearchParams({ provider, id: item })}`, { method: "DELETE" }),
  /** Conclui ou reabre, sem mudar o estado; rodando, vale quando o turno acabar. */
  closeTask: (id: string, closed: boolean) =>
    request<Task>(`/tasks/${id}/close`, { method: "POST", body: JSON.stringify({ closed }) }),
  /** Comenta na issue/work item de onde a tarefa saiu. */
  commentOnSource: (id: string, body: string) =>
    request<{ ok: boolean; url: string }>(`/tasks/${id}/source/comment`, { method: "POST", body: JSON.stringify({ body }) }),
  exportConfig: () => request<ConfigBundle>("/config/export"),
  importConfig: (bundle: unknown) =>
    request<ImportReport>("/config/import", { method: "POST", body: JSON.stringify(bundle) }),
  /** Abre a pasta da tarefa (a worktree, se houver) ou do projeto no editor do daemon (`AV_EDITOR`). */
  openTaskInEditor: (id: string) => request<{ opened: string }>(`/tasks/${id}/open-editor`, { method: "POST" }),
  openProjectInEditor: (id: string) => request<{ opened: string }>(`/projects/${id}/open-editor`, { method: "POST" }),
  /** Cancela as tarefas ativas do usuário (com subtarefas), de um projeto ou de todos. */
  cancelAll: (project?: string | null) =>
    request<{ cancelled: number }>("/tasks/cancel-all", { method: "POST", body: JSON.stringify({ project: project ?? null }) }),
  /** Nas sessões, `tasks` de cada linha conta sessões. */
  toolUsage: (days: number, source: UsageSource = "tasks") =>
    request<ToolUsage[]>(`/stats/tools?days=${days}${source === "tasks" ? "" : `&source=${source}`}`),
  hourActivity: (days: number, source: UsageSource = "tasks") =>
    request<HourActivity[]>(`/stats/hours?days=${days}&tz_offset=${-new Date().getTimezoneOffset()}&source=${source}`),
  /** As tarefas mais caras do período (gasto ou equivalente em API). */
  costliestTasks: (days: number, limit = 5) =>
    request<Task[]>(`/stats/top-tasks?days=${days}&limit=${limit}&tz_offset=${-new Date().getTimezoneOffset()}`),
  estimate: (query: EstimateQuery) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) if (value) params.set(key, value);
    return request<TaskEstimate>(`/stats/estimate?${params}`);
  },
  deleteTask: (id: string) => request<void>(`/tasks/${id}`, { method: "DELETE" }),
  workspaces: () => request<Workspace[]>("/workspaces"),
  saveWorkspace: (space: Partial<Workspace>) => request<Workspace>(space.id ? `/workspaces/${space.id}` : "/workspaces", {
    method: space.id ? "PUT" : "POST", body: JSON.stringify(space),
  }),
  deleteWorkspace: (id: string) => request<void>(`/workspaces/${id}`, { method: "DELETE" }),
  openWorkspaceChat: (id: string, input: WorkspaceChatInput) =>
    request<Task>(`/workspaces/${id}/chats`, { method: "POST", body: JSON.stringify(input) }),
  workspaceSource: (id: string, source: string | null) =>
    request<void>(`/projects/${id}/workspace-source`, { method: "PUT", body: JSON.stringify(source) }),
  projects: () => request<Project[]>("/projects"),
  addProject: (path: string) =>
    request<Project>("/projects", { method: "POST", body: JSON.stringify({ path }) }),
  browseDirectories: (path?: string) =>
    request<DirListing>(`/projects/browse${path ? `?${new URLSearchParams({ path })}` : ""}`),
  discoverProjects: (path: string) =>
    request<ProjectDiscoveryResult>(`/projects/discover?${new URLSearchParams({ path })}`),
  updateProject: (
    id: string,
    body: { name?: string; instructions?: string; defaults?: ProjectDefaults; connections?: string[]; skills?: string[]; local_summaries?: boolean },
  ) =>
    request<Project>(`/projects/${id}`, { method: "PUT", body: JSON.stringify(body) }),
  pauseProject: (id: string, paused: boolean) =>
    request<Project>(`/projects/${id}/pause`, { method: "POST", body: JSON.stringify({ paused }) }),
  removeProject: (id: string) => request<void>(`/projects/${id}`, { method: "DELETE" }),
  projectGit: (id: string) => request<GitInfo | null>(`/projects/${id}/git`),
  githubStatus: (refresh?: boolean) =>
    request<ProjectRepoStatus[]>(`/github/status${refresh ? "?refresh=true" : ""}`),
  projectIntegrations: (id: string) => request<IntegrationInfo[]>(`/projects/${id}/integrations`),
  plannedWorkOverview: (signal?: AbortSignal) => request<PlannedWorkOverview>("/work", { signal }),
  plannedWork: (projectId: string, signal?: AbortSignal) =>
    request<PlannedWorkItem[]>(`/projects/${projectId}/work`, { signal }),
  /** O prompt com que o item é executado, com os rótulos no idioma pedido. */
  plannedWorkPrompt: (projectId: string, id: string, lang: "en" | "pt") =>
    request<{ prompt: string }>(`/projects/${projectId}/work/${id}/prompt?lang=${lang}`),
  /** Saúde do projeto em `days` dias, com o período anterior de mesmo tamanho. */
  projectHealth: (id: string, days: number, cost: "equivalent" | "spent") =>
    request<ProjectHealth>(`/projects/${id}/health?days=${days}&tz_offset=${-new Date().getTimezoneOffset()}&cost=${cost}`),
  createPlannedWork: (projectId: string, body: PlannedWorkFields & { kind: PlannedWorkKind }) =>
    request<PlannedWorkItem>(`/projects/${projectId}/work`, { method: "POST", body: JSON.stringify(body) }),
  updatePlannedWork: (projectId: string, id: string, body: PlannedWorkFields) =>
    request<PlannedWorkItem>(`/projects/${projectId}/work/${id}`, { method: "PUT", body: JSON.stringify(body) }),
  transitionPlannedWork: (projectId: string, id: string, body: { action: PlannedWorkAction; integrated?: boolean }) =>
    request<PlannedWorkItem>(`/projects/${projectId}/work/${id}/transition`, { method: "POST", body: JSON.stringify(body) }),
  plannedWorkPolicies: (projectId: string) =>
    request<PlannedWorkPolicy[]>(`/projects/${projectId}/work/policies`),
  savePlannedWorkPolicies: (projectId: string, policies: PlannedWorkPolicy[]) =>
    request<PlannedWorkPolicy[]>(`/projects/${projectId}/work/policies`, { method: "PUT", body: JSON.stringify(policies) }),
  /** Cria o item já vinculado ao externo, numa operação só; 409 se o externo já está vinculado a outro item. */
  importPlannedWork: (
    projectId: string,
    body: { provider: IntegrationProvider; item: string; kind: PlannedWorkKind; parent_id?: string | null; adopt?: string },
  ) => request<PlannedWorkItem>(`/projects/${projectId}/work/import`, { method: "POST", body: JSON.stringify(body) }),
  /** Colunas do board da fonte, na ordem dela; vazio quando a fonte não informa. */
  workItemColumns: (projectId: string, provider: IntegrationProvider) =>
    request<string[]>(`/projects/${projectId}/work-item-columns?provider=${encodeURIComponent(provider)}`),
  plannedWorkExternalLink: (projectId: string, id: string) =>
    request<PlannedWorkExternalLink | null>(`/projects/${projectId}/work/${id}/external`),
  linkPlannedWorkExternal: (projectId: string, id: string, body: { provider: IntegrationProvider; item: string }) =>
    request<PlannedWorkExternalLink>(`/projects/${projectId}/work/${id}/external`, { method: "PUT", body: JSON.stringify(body) }),
  unlinkPlannedWorkExternal: (projectId: string, id: string) =>
    request<void>(`/projects/${projectId}/work/${id}/external`, { method: "DELETE" }),
  syncPlannedWorkExternal: (projectId: string, id: string, direction: PlannedWorkSyncDirection) =>
    request<PlannedWorkExternalLink>(`/projects/${projectId}/work/${id}/external`, { method: "POST", body: JSON.stringify({ direction }) }),
  /** `mine` e `sprint` trocam, só nesta consulta, os filtros da configuração das integrações. */
  workItems: (
    projectId: string,
    provider: IntegrationProvider,
    q: string,
    signal?: AbortSignal,
    filters: { mine?: boolean; sprint?: boolean; refresh?: boolean } = {},
  ) => {
    const params = new URLSearchParams({ provider, q });
    for (const [key, value] of Object.entries(filters)) if (value !== undefined) params.set(key, String(value));
    return request<ListedWorkItem[]>(`/projects/${projectId}/work-items?${params}`, { signal });
  },
  /** Comenta num dos itens ligados ao chamado; fonte e projeto saem do chamado. */
  /** Um dos itens do chamado, lido na fonte; `project_id` é o projeto usado (para as imagens). */
  caseItem: (id: string, item: string) =>
    request<{ project_id: string | null; item: WorkItem }>(`/cases/${id}/item?item=${encodeURIComponent(item)}`),
  commentOnCase: (id: string, item: string, body: string) =>
    request<void>(`/cases/${id}/comment`, { method: "POST", body: JSON.stringify({ item, body }) }),
  workItem: (projectId: string, provider: IntegrationProvider, id: string) =>
    request<WorkItem>(`/projects/${projectId}/work-items/${encodeURIComponent(id)}?provider=${encodeURIComponent(provider)}`),
  workItemImage,
  taskRemoteImage,
  taskFileImage: async (id: string, path: string): Promise<Blob> => {
    const resp = await fetch(`${base()}/tasks/${id}/file-image?${new URLSearchParams({ path })}`, { headers: await authHeaders() });
    if (!resp.ok) throw apiError(await resp.text().catch(() => ""), resp.status);
    return resp.blob();
  },
  /** Estados para os quais o item pode ir, com o atual marcado. */
  workItemStates: (projectId: string, provider: IntegrationProvider, id: string) =>
    request<WorkItemState[]>(
      `/projects/${projectId}/work-items/${encodeURIComponent(id)}/states?provider=${encodeURIComponent(provider)}`,
    ),
  /** Muda o estado do item na origem. */
  setWorkItemState: (projectId: string, provider: IntegrationProvider, id: string, state: string) =>
    request<{ ok: boolean }>(`/projects/${projectId}/work-items/${encodeURIComponent(id)}/state`, {
      method: "POST",
      body: JSON.stringify({ provider, state }),
    }),
  /** Estado da vigia dos work items: boards, mudanças recentes e menções. */
  workWatch: () => request<WorkWatchStatus>("/work-watch"),
  /** Marca como vistas as mudanças do item, para todos os clientes. */
  markWorkItemSeen: (provider: IntegrationProvider, id: string) =>
    request<void>("/work-watch/seen", { method: "POST", body: JSON.stringify({ provider, id }) }),
  integrationSettings: () => request<{ settings: IntegrationSettings; clis: CliStatus[] }>("/integrations"),
  saveIntegrationSettings: (settings: IntegrationSettings) =>
    request<IntegrationSettings>("/integrations", { method: "POST", body: JSON.stringify(settings) }),
  testIntegration: (provider: BuiltinProvider, settings: IntegrationSettings) =>
    request<ConnectionTest>("/integrations/test", { method: "POST", body: JSON.stringify({ provider, settings }) }),
  events: (id: string, after?: number) =>
    request<TaskEvent[]>(`/tasks/${id}/events${after != null ? `?after=${after}` : ""}`),
  /** Os últimos `n` eventos, em ordem. */
  recentEvents: (id: string, n: number) => request<TaskEvent[]>(`/tasks/${id}/events?tail=${n}`),
  previewTask: (spec: TaskSpecInput) => request<TaskPreview>("/tasks/preview", { method: "POST", body: JSON.stringify(spec) }),
  /** `attachments`: imagens da primeira mensagem, guardadas antes por `uploadPendingAttachment`. */
  submit: (spec: TaskSubmission) =>
    request<Task>("/tasks", { method: "POST", body: JSON.stringify(spec) }),
  cancel: (id: string) => request<void>(`/tasks/${id}/cancel`, { method: "POST" }),
  /** Tira a tarefa do painel de chats e a põe no quadro e nas listas. */
  promoteChat: (id: string) => request<Task>(`/tasks/${id}/promote`, { method: "POST" }),
  startNow: (id: string) => request<void>(`/tasks/${id}/start-now`, { method: "POST" }),
  retry: (id: string) => request<Task>(`/tasks/${id}/retry`, { method: "POST" }),
  sendMessage: (id: string, text: string, options: MessageOptions = {}) =>
    request<Task>(`/tasks/${id}/messages`, { method: "POST", body: JSON.stringify({ text, ...options }) }),
  /** Tira uma mensagem da fila da conversa sem enviá-la. */
  unqueueMessage: (id: string, item: string) => request<Task>(`/tasks/${id}/queue/${item}`, { method: "DELETE" }),
  /**
   * "Enviar agora" (ADR 0030): parada, a tarefa recebe já; no meio de um turno, a mensagem vai para o começo da fila
   * e, na sessão viva do Claude Code, entra no turno em andamento.
   */
  sendQueuedNow: (id: string, item: string) => request<Task>(`/tasks/${id}/queue/${item}/send`, { method: "POST" }),
  /** Muda a posição de uma mensagem na fila (`to` do zero). */
  moveQueued: (id: string, item: string, to: number) =>
    request<Task>(`/tasks/${id}/queue/${item}/move`, { method: "POST", body: JSON.stringify({ to }) }),
  /**
   * Responde um pedido de permissão aberto (ADR 0028). A decisão chega depois pelo barramento
   * (`permission_decision`); `409 permission_not_open` se o pedido já foi decidido.
   */
  answerPermission: (id: string, requestId: string, answer: PermissionAnswer) =>
    request<void>(`/tasks/${id}/permissions/${encodeURIComponent(requestId)}`, { method: "POST", body: JSON.stringify(answer) }),
  /** Encerra um comando que o Claude Code da tarefa deixou em segundo plano (ADR 0032); o fim chega pelo evento. */
  stopBackground: (id: string, taskId: string) =>
    request<void>(`/tasks/${id}/background/${encodeURIComponent(taskId)}/stop`, { method: "POST" }),
  /** Abre o processo vivo da tarefa antes da mensagem (o usuário está digitando); não muda nada na tarefa. */
  warmTask: (id: string) => request<{ outcome: WarmOutcome }>(`/tasks/${id}/warm`, { method: "POST" }),
  uploadAttachment,
  uploadPendingAttachment,
  attachmentBlob,
  uploadAvatar,
  avatarBlob,
  wsUrl: () => `${wsBase()}/ws`,
  liveNarrationWsUrl: (interval: number, language: "en" | "pt-BR") =>
    `${wsBase()}/live/narration?interval_secs=${interval}&language=${language}`,
  deliveries: (id: string) => request<Delivery[]>(`/tasks/${id}/deliveries`),
  /** Solta as entregas retidas e tenta entregar de novo. */
  retryDeliveries: (id: string) => request<Delivery[]>(`/tasks/${id}/deliveries/retry`, { method: "POST" }),
  taskReview: (id: string) => request<TaskReview>(`/tasks/${id}/review`),
  taskFiles: (id: string, path: string) =>
    request<TaskFileListing>(`/tasks/${id}/files?path=${encodeURIComponent(path)}`),
  taskFile: (id: string, path: string) =>
    request<TaskFile>(`/tasks/${id}/file?path=${encodeURIComponent(path)}`),
  saveTaskFile: (id: string, path: string, file: TaskFile) =>
    request<TaskFile>(`/tasks/${id}/file?path=${encodeURIComponent(path)}`, {
      method: "PUT",
      body: JSON.stringify(file),
    }),
  /** O que mudou na pasta do projeto desde o HEAD; `null` fora de um repositório git. */
  projectChanges: (id: string) => request<TaskReview | null>(`/projects/${id}/changes`),
  /** Conteúdo do arquivo no HEAD do projeto (`null` se não existia), para o diff do editor. */
  projectFileBase: (id: string, path: string) =>
    request<string | null>(`/projects/${id}/base?path=${encodeURIComponent(path)}`),
  /** Conteúdo do arquivo no commit de onde a worktree da tarefa partiu. */
  taskFileBase: (id: string, path: string) =>
    request<string | null>(`/tasks/${id}/base?path=${encodeURIComponent(path)}`),
  /** Arquivos do projeto (relativos à pasta) para referenciar no prompt com `@`. */
  /** `null` fora de um repositório git. */
  projectCommits: (id: string, limit = 30) => request<ProjectCommit[] | null>(`/projects/${id}/commits?limit=${limit}`),
  resolveContext: (projectId: string, refs: ContextRef[], taskId?: string) =>
    request<{ items: { text: string }[] }>(`/projects/${projectId}/context`, {
      method: "POST",
      body: JSON.stringify({ refs, task_id: taskId }),
    }),
  projectFileIndex: (id: string) => request<{ files: string[]; truncated: boolean }>(`/projects/${id}/file-index`),
  projectFiles: (id: string, path: string) =>
    request<TaskFileListing>(`/projects/${id}/files?path=${encodeURIComponent(path)}`),
  projectFile: (id: string, path: string) =>
    request<TaskFile>(`/projects/${id}/file?path=${encodeURIComponent(path)}`),
  saveProjectFile: (id: string, path: string, file: TaskFile) =>
    request<TaskFile>(`/projects/${id}/file?path=${encodeURIComponent(path)}`, {
      method: "PUT",
      body: JSON.stringify(file),
    }),
  /** Sessões locais das CLIs dentro dos projetos cadastrados. */
  sessions: () => request<SessionList>("/sessions"),
  sessionStats: () => request<SessionStats[]>("/sessions/stats"),
  /** 404 quando a sessão ainda não foi indexada. */
  sessionStat: (agent: AgentKind, id: string) =>
    request<SessionStats>(`/sessions/${agent}/${encodeURIComponent(id)}/stats`),
  activeSessions: (minutes = 5) => request<ActiveSession[]>(`/sessions/active?minutes=${minutes}`),
  scanSessions: () => request<Job>("/sessions/scan", { method: "POST" }),
  /** Pastas com sessões das CLIs que ainda não são projetos (só caminho, CLIs e data), para o assistente sugerir. */
  sessionFolders: () => request<SessionFolder[]>("/sessions/folders"),
  jobs: () => request<Job[]>("/jobs"),
  /** "Configurar com IA": abre o job que devolve um rascunho de serviço (`ServiceDraft`) em `result`. */
  assistService: (projectId: string, body: {
    agent: AgentKind;
    model?: string | null;
    effort?: string | null;
    current?: ServiceInput | null;
    language?: string;
  }) => request<Job>(`/projects/${projectId}/services/assist`, { method: "POST", body: JSON.stringify(body) }),
  cancelJob: (id: string) => request<Job>(`/jobs/${id}/cancel`, { method: "POST" }),
  sessionComms: (agent: AgentKind, id: string) =>
    request<CommsView>(`/sessions/${agent}/${encodeURIComponent(id)}/comms`),
  taskComms: (id: string) => request<CommsView>(`/tasks/${id}/comms`),
  commsTree: (node: NodeRef) =>
    request<CommsTree>(`/comms/tree?${new URLSearchParams(node.kind === "task" ? { task: node.id } : { agent: node.agent, id: node.id })}`),
  /** Mensagens que saíram e não chegaram (ou falharam) nos últimos `days` dias. */
  commsPending: (days = 7) => request<AgentMessage[]>(`/comms/pending?days=${days}`),
  sessionConversation: (agent: AgentKind, id: string) =>
    request<ConversationEvent[]>(`/sessions/${agent}/${encodeURIComponent(id)}`),
  /** Sessão indexada, inclusive as filhas (subagentes, teammates, workers), que a lista não mostra. */
  sessionInfo: (agent: AgentKind, id: string) =>
    request<LocalSession & { parent: string | null }>(`/sessions/${agent}/${encodeURIComponent(id)}/info`),
  /** Busca de texto nas sessões locais (títulos e mensagens), mais recentes primeiro. */
  searchSessions: (q: string, limit = 30, signal?: AbortSignal, project?: string) =>
    request<SessionSearchHit[]>(`/sessions/search?${new URLSearchParams({ q, limit: String(limit), ...(project ? { project } : {}) })}`, { signal }),
  mergeWorktree: (id: string) => request<Task>(`/tasks/${id}/worktree/merge`, { method: "POST" }),
  discardWorktree: (id: string) => request<Task>(`/tasks/${id}/worktree/discard`, { method: "POST" }),
  /** Abre o pull request com o trabalho da worktree, ou leva para ele o que mudou (ADR 0038). */
  /** Com commits de fora no branch do PR, o daemon recusa com 409 `publish_warn`; `rebuild` refaz o branch. */
  publishTaskPull: (id: string, rebuild?: boolean) =>
    request<Task>(`/tasks/${id}/pull`, { method: "POST", ...(rebuild ? { body: JSON.stringify({ rebuild: true }) } : {}) }),
  refreshTaskPull: (id: string) => request<Task>(`/tasks/${id}/pull/refresh`, { method: "POST" }),
  /** Manda ao agent, na conversa, os checks do pull request que falharam. */
  fixTaskPull: (id: string) => request<Task>(`/tasks/${id}/pull/fix`, { method: "POST" }),
  terminals: () => request<TerminalInfo[]>("/terminals"),
  openTerminal: (target: TerminalTarget & { cols: number; rows: number }) =>
    request<TerminalInfo>("/terminals", { method: "POST", body: JSON.stringify(target) }),
  closeTerminal: (id: string) => request<void>(`/terminals/${id}/close`, { method: "POST" }),
  terminalWsUrl: (id: string) => `${wsBase()}/terminals/${id}/ws`,
  services: () => request<Service[]>("/services"),
  resourceUsage: () => request<ResourceUsage>("/usage"),
  createService: (projectId: string, input: ServiceInput) =>
    request<Service>(`/projects/${projectId}/services`, { method: "POST", body: JSON.stringify(input) }),
  updateService: (id: string, input: ServiceInput) =>
    request<Service>(`/services/${id}`, { method: "PUT", body: JSON.stringify(input) }),
  deleteService: (id: string) => request<void>(`/services/${id}`, { method: "DELETE" }),
  startService: (id: string) => request<Service>(`/services/${id}/start`, { method: "POST" }),
  /** Só responde depois que o processo sai (pode levar até `service_stop_secs`). */
  stopService: (id: string) => request<Service>(`/services/${id}/stop`, { method: "POST" }),
  restartService: (id: string) => request<Service>(`/services/${id}/restart`, { method: "POST" }),
  /** Roda só a preparação; termina em `exited` com o código dela. */
  prepareService: (id: string) => request<Service>(`/services/${id}/prepare`, { method: "POST" }),
  /** Log do serviço, no protocolo dos terminais; 409 se ainda não rodou desde que o daemon subiu. */
  serviceWsUrl: (id: string) => `${wsBase()}/services/${id}/ws`,
  /** Os serviços do projeto como rodam para a tarefa, na worktree dela (ADR 0037). */
  taskServices: (taskId: string) => request<TaskService[]>(`/tasks/${taskId}/services`),
  runTaskService: (taskId: string, serviceId: string, action: "start" | "stop" | "restart") =>
    request<TaskService>(`/tasks/${taskId}/services/${serviceId}/${action}`, { method: "POST" }),
  /** Sugestões dos perfis de linguagem para o projeto, menos as já cadastradas. Só sugere. */
  resourceLimits: () => request<ResourceLimitsStatus>("/resource-limits"),
  saveResourceLimits: (settings: ResourceLimits) =>
    request<ResourceLimitsStatus>("/resource-limits", { method: "PUT", body: JSON.stringify(settings) }),
  localHub: () => request<LocalHubStatus>("/local-hub"),
  saveLocalHub: (settings: LocalHubSettings) =>
    request<LocalHubStatus>("/local-hub", { method: "PUT", body: JSON.stringify(settings) }),
  serviceSuggestions: (projectId: string) => request<ServiceSuggestion[]>(`/projects/${projectId}/services/suggestions`),
  /** Perfis de linguagem: os padrões de stack trace que o log transforma em link. */
  serviceProfiles: () => request<ProfileInfo[]>("/service-profiles"),
  /** Arquivo do projeto para um símbolo de stack trace; `null` se não achar (classe de biblioteca). */
  resolveSource: async (projectId: string, ref: { profile: string; symbol: string; file: string; cwd: string }) => {
    const query = new URLSearchParams(ref).toString();
    try {
      return await request<{ path: string }>(`/projects/${projectId}/resolve-source?${query}`);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return null;
      throw e;
    }
  },
  claudeAccounts: () => request<ClaudeAccounts>("/accounts/claude"),
  /** Troca as pastas das contas do Claude Code; o daemon valida e devolve as contas em uso. */
  setClaudeAccounts: (setting: ClaudeAccountsSetting) =>
    request<ClaudeAccounts>("/accounts/claude", { method: "PUT", body: JSON.stringify(setting) }),
  /** Põe (`on`) ou tira o repasse dos limites do plano no statusline da conta. */
  setClaudeStatusline: (account: string, on: boolean) =>
    request<ClaudeAccounts>(`/accounts/claude/${encodeURIComponent(account)}/statusline`, { method: on ? "POST" : "DELETE" }),
  /** Escolhe o prazo do cache de prompt da conta; `null` volta ao padrão do Claude Code. */
  setClaudeCacheTtl: (account: string, ttl: CacheTtl | null) =>
    request<ClaudeAccounts>(`/accounts/claude/${encodeURIComponent(account)}/cache-ttl`, { method: "PUT", body: JSON.stringify({ ttl }) }),
  /** O teto de autonomia da delegação pelos terminais em cada projeto, por id; `null` é desligada. */
  terminalDelegation: () => request<Record<string, Autonomy | null>>("/hub/delegation"),
  /** Muda o teto ou desliga (`null`) a delegação pelos terminais no projeto. */
  setTerminalDelegation: (project: string, autonomy: Autonomy | null) =>
    request<Record<string, Autonomy | null>>(`/hub/delegation/${project}`, { method: "PUT", body: JSON.stringify({ autonomy }) }),
  /** Modelos que nenhuma tarefa nova pode pedir, por CLI (o daemon recusa no envio). */
  blockedModels: () => request<BlockedModels>("/blocked-models"),
  setBlockedModels: (blocked: BlockedModels) =>
    request<BlockedModels>("/blocked-models", { method: "PUT", body: JSON.stringify(blocked) }),
  labelRules: () => request<LabelRule[]>("/label-rules"),
  /** Troca a lista inteira de regras; o daemon valida, normaliza e devolve. */
  setLabelRules: (rules: LabelRule[]) =>
    request<LabelRule[]>("/label-rules", { method: "PUT", body: JSON.stringify(rules) }),
  // Bot de documentação (ADR 0033): tudo só com o token mestre.
  bots: () => request<Bot[]>("/bots"),
  bot: (id: string) => request<Bot>(`/bots/${id}`),
  createBot: (input: BotInput) => request<Bot>("/bots", { method: "POST", body: JSON.stringify(input) }),
  updateBot: (id: string, input: BotInput) => request<Bot>(`/bots/${id}`, { method: "PUT", body: JSON.stringify(input) }),
  deleteBot: (id: string) => request<void>(`/bots/${id}`, { method: "DELETE" }),
  botRequests: (id: string) => request<DocRequest[]>(`/bots/${id}/requests`),
  /** Abre o pedido do PR (idempotente) e começa a análise do head atual. */
  analyzeDocPull: (botId: string, body: { url: string; force?: boolean }) =>
    request<DocAnalysisStarted>(`/bots/${botId}/requests`, { method: "POST", body: JSON.stringify(body) }),
  botPending: (id: string) => request<BotPending[]>(`/bots/${id}/pending`),
  botEvents: (id: string, opts: { request?: string; limit?: number } = {}) => {
    const query = new URLSearchParams();
    if (opts.request) query.set("request", opts.request);
    if (opts.limit) query.set("limit", String(opts.limit));
    const qs = query.toString();
    return request<BotEvent[]>(`/bots/${id}/events${qs ? `?${qs}` : ""}`);
  },
  botRequest: (id: string) => request<RequestDetail>(`/bot-requests/${id}`),
  analyzeBotRequest: (id: string, force = false) =>
    request<{ job: Job | null }>(`/bot-requests/${id}/analyze`, { method: "POST", body: JSON.stringify({ force }) }),
  refreshBotRequest: (id: string) => request<RequestDetail>(`/bot-requests/${id}/refresh`, { method: "POST" }),
  markBotRequestReleased: (id: string) => request<DocRequest>(`/bot-requests/${id}/released`, { method: "POST" }),
  prepareGap: (id: string) => request<Gap>(`/bot-gaps/${id}/prepare`, { method: "POST" }),
  ignoreGap: (id: string, reason: string) =>
    request<Gap>(`/bot-gaps/${id}/ignore`, { method: "POST", body: JSON.stringify({ reason }) }),
  gapFeedback: (id: string, useful: boolean) =>
    request<Gap>(`/bot-gaps/${id}/feedback`, { method: "POST", body: JSON.stringify({ useful }) }),
  /** Sem `confirm`, o daemon recusa com 409 `publish_warn` quando a política pede cuidado (o motivo vem no texto). */
  publishGap: (id: string, confirm = false) =>
    request<Gap>(`/bot-gaps/${id}/publish`, { method: "POST", body: JSON.stringify({ confirm }) }),
  // Bots genéricos (ADR 0034): resumo da lista, pedido direto e execuções.
  botSummaries: () => request<BotSummary[]>("/bots/summary"),
  /** Pede ao bot: abre a tarefa da execução e a devolve. */
  runBot: (id: string, input: BotRunInput) => request<Task>(`/bots/${id}/run`, { method: "POST", body: JSON.stringify(input) }),
  /** Sem `limit`, o padrão do daemon (as mais novas primeiro). */
  /** As tarefas abertas por qualquer bot ou agendamento. */
  automationTasks: (limit?: number) => request<Task[]>(`/automation-tasks${limit ? `?limit=${limit}` : ""}`),
  botRuns: (id: string, limit?: number) => request<Task[]>(`/bots/${id}/runs${limit ? `?limit=${limit}` : ""}`),
  // Vínculos reutilizáveis; apagar um em uso é 409 `link_in_use`.
  links: () => request<LinkSummary[]>("/links"),
  createLink: (input: BotLinkInput) => request<BotLink>("/links", { method: "POST", body: JSON.stringify(input) }),
  updateLink: (id: string, input: BotLinkInput) => request<BotLink>(`/links/${id}`, { method: "PUT", body: JSON.stringify(input) }),
  deleteLink: (id: string) => request<void>(`/links/${id}`, { method: "DELETE" }),
  // Loja de apps (`/api/apps*`): só o token mestre. Instalar responde `202` com o job `apps.install`.
  appCatalog: (filters: AppCatalogFilters = {}) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(filters)) if (value !== undefined && value !== "" && value !== false) params.set(key, String(value));
    const query = params.toString();
    return request<AppCatalog>(`/apps${query ? `?${query}` : ""}`);
  },
  appDetail: (source: string, app: string, version?: string) =>
    request<StoreAppDetail>(`/apps/${encodeURIComponent(source)}/${encodeURIComponent(app)}${version ? `?version=${encodeURIComponent(version)}` : ""}`),
  installedApps: () => request<InstalledApp[]>("/apps/installed"),
  appPlan: (input: AppPlanRequest) => request<AppPlan>("/apps/plan", { method: "POST", body: JSON.stringify(input) }),
  /** Confere o id digitado e o `plan_hash` antes do job: diferente é `400`; plano mudado, `409` `conflict`. */
  installApp: (input: AppInstallRequest) => request<Job>("/apps/install", { method: "POST", body: JSON.stringify(input) }),
  removeApp: (id: string) => request<RemoveReport>(`/apps/${id}/remove`, { method: "POST" }),
  appScreens: () => request<AppScreenEntry[]>("/apps/screens"),
  appScreen: (source: string, app: string, screen: string) =>
    request<AppScreenView>(`/apps/screens/${encodeURIComponent(source)}/${encodeURIComponent(app)}/${encodeURIComponent(screen)}`),
  previewAppScreen: (input: { text: string; hosts?: string[]; items?: string[] }) =>
    request<Checked<ScreenDoc>>("/apps/screens/preview", { method: "POST", body: JSON.stringify(input) }),
  validateAppManifest: (text: string) => request<Checked<AppManifest>>("/apps/validate", { method: "POST", body: JSON.stringify({ text }) }),
  packageApp: (input: PackageInput) => request<PackageResult>("/apps/package", { method: "POST", body: JSON.stringify(input) }),
  appSources: () => request<AppSource[]>("/apps/sources"),
  addAppSource: (input: SourceInput) => request<AppSource>("/apps/sources", { method: "POST", body: JSON.stringify(input) }),
  removeAppSource: (name: string) => request<void>(`/apps/sources?name=${encodeURIComponent(name)}`, { method: "DELETE" }),
  setAppSourceTrusted: (name: string, trusted: boolean) =>
    request<AppSource>(`/apps/sources/${encodeURIComponent(name)}/trusted`, { method: "POST", body: JSON.stringify({ trusted }) }),
  // Aprovação por conteúdo (workflows, apps e fontes): só o token mestre decide.
  approvals: () => request<Approval[]>("/approvals"),
  approvalSummary: (id: string) => request<ApprovalSummary>(`/approvals/${id}/summary`),
  /** Aprova o conteúdo mostrado (`sha256` da tela); `409` `conflict` se ele mudou desde então. */
  approve: (approval: Approval) =>
    request<Approval>("/approvals/approve", {
      method: "POST",
      body: JSON.stringify({ kind: approval.kind, subject: approval.subject, project: approval.project ?? null, hash: approval.sha256, confirm: true }),
    }),
  revokeApproval: (id: string) => request<Approval>(`/approvals/${id}/revoke`, { method: "POST" }),
  approvalPolicy: (project: string) => request<{ policy: ApprovalPolicy }>(`/projects/${project}/approval-policy`),
  setApprovalPolicy: (project: string, policy: ApprovalPolicy) =>
    request<{ policy: ApprovalPolicy }>(`/projects/${project}/approval-policy`, { method: "PUT", body: JSON.stringify({ policy }) }),
  // Workflows: a biblioteca (com o estado de aprovação), as execuções e os rascunhos. Nada aqui aprova.
  workflows: (project?: string | null) => request<WorkflowEntry[]>(`/workflows${projectQuery(project)}`),
  /** Os globais e os de todos os projetos, numa leitura só. */
  allWorkflows: () => request<WorkflowEntry[]>("/workflows?all=true"),
  /** Roda; sem aprovação, volta `needs_approval` com o pedido e o resumo (nada rodou). */
  runWorkflow: (name: string, project: string, inputs: Record<string, string>) =>
    startWorkflow(`/workflows/${encodeURIComponent(name)}/run`, { project, inputs }),
  /** Grava o pedido de aprovação do conteúdo de agora, para a pessoa aprovar na tela Aprovações. */
  requestWorkflowApproval: (name: string, project: string) =>
    request<WorkflowApproval>(`/workflows/${encodeURIComponent(name)}/approval`, { method: "POST", body: JSON.stringify({ project }) }),
  /** O YAML do workflow (só o token mestre). */
  workflowYaml: (name: string, project?: string | null) =>
    request<WorkflowYaml>(`/workflows/${encodeURIComponent(name)}/yaml${projectQuery(project)}`),
  /** Grava o YAML no lugar `scope`; o conteúdo novo precisa de aprovação de novo (o do projeto). */
  saveWorkflowYaml: (name: string, project: string | null, scope: WorkflowScope, source: string) =>
    request<WorkflowYaml>(`/workflows/${encodeURIComponent(name)}/yaml${projectQuery(project)}`, {
      method: "PUT",
      body: JSON.stringify({ source, scope }),
    }),
  /** Valida um texto sem gravar: os problemas com código, linha e como consertar. */
  validateWorkflow: (source: string, name?: string) =>
    request<WorkflowValidation>("/workflows/validate", { method: "POST", body: JSON.stringify({ source, name: name ?? null }) }),
  workflowRuns: (query: WorkflowRunQuery = {}) => {
    const params = new URLSearchParams(Object.entries(query).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)]));
    const text = params.toString();
    return request<WorkflowRunItem[]>(`/workflow-runs${text ? `?${text}` : ""}`);
  },
  workflowHistory: (query: WorkflowHistoryQuery = {}) => {
    const params = new URLSearchParams(Object.entries(query).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)]));
    const text = params.toString();
    return request<WorkflowHistoryEvent[]>(`/workflow-history${text ? `?${text}` : ""}`);
  },
  workflowRun: (id: string) => request<WorkflowRunDetail>(`/workflow-runs/${id}`),
  cancelWorkflowRun: (id: string) => request<WorkflowRun>(`/workflow-runs/${id}/cancel`, { method: "POST" }),
  /** Retoma pelo mesmo portão: pode voltar `needs_approval` se o conteúdo deixou de estar aprovado. */
  resumeWorkflowRun: (id: string) => startWorkflow(`/workflow-runs/${id}/resume`),
  /** Os modelos do «Novo workflow». */
  workflowTemplates: () => request<WorkflowTemplate[]>("/workflow-templates"),
  /** Cria o workflow (só o token mestre); já existe com o nome: `409`. Não aprova nada. */
  createWorkflow: ({ project, ...body }: WorkflowCreate) =>
    request<WorkflowYaml>("/workflows", { method: "POST", body: JSON.stringify({ ...body, project: project ?? null }) }),
  /** Apaga o arquivo do workflow (só o token mestre); no projeto, as aprovações dele saem junto. */
  deleteWorkflow: (name: string, scope: WorkflowScope, project: string | null) => {
    const params = new URLSearchParams({ scope, ...(project ? { project } : {}) });
    return request<void>(`/workflows/${encodeURIComponent(name)}/yaml?${params}`, { method: "DELETE" });
  },
  workflowDrafts: (project?: string | null) => request<WorkflowDraft[]>(`/workflow-drafts${projectQuery(project)}`),
  allWorkflowDrafts: () => request<WorkflowDraft[]>("/workflow-drafts?all=true"),
  adoptWorkflowDraft: (name: string, scope: WorkflowScope, project?: string | null) =>
    request<unknown>(`/workflow-drafts/${encodeURIComponent(name)}/adopt`, {
      method: "POST",
      body: JSON.stringify({ scope, project: project ?? null }),
    }),
  // Agendamentos do app (bot ou tarefa comum).
  pendingList: (query: PendingQuery = {}) => {
    const params = new URLSearchParams(Object.entries(query).filter(([, v]) => v != null) as [string, string][]);
    const text = params.toString();
    return request<Pending[]>(`/pending${text ? `?${text}` : ""}`);
  },
  pendingCount: () => request<PendingCount>("/pending/count"),
  pending: (id: string) => request<Pending>(`/pending/${encodeURIComponent(id)}`),
  pendingSeries: (key: string) => request<Pending[]>(`/pending/series/${encodeURIComponent(key)}`),
  pendingAttachmentBlob,
  answerPending: (id: string, input: PendingAnswerInput) =>
    request<Pending>(`/pending/${encodeURIComponent(id)}/answer`, { method: "POST", body: JSON.stringify(input) }),
  correctPending: (id: string, input: PendingAnswerInput) =>
    request<Pending>(`/pending/${encodeURIComponent(id)}/correct`, { method: "POST", body: JSON.stringify(input) }),
  cancelPending: (id: string, reason?: string) =>
    request<Pending>(`/pending/${encodeURIComponent(id)}/cancel`, { method: "POST", body: JSON.stringify({ reason: reason ?? null }) }),
  followRecommendations: (items: PendingFollowItem[]) =>
    request<PendingFollowResult[]>("/pending/follow-recommendations", { method: "POST", body: JSON.stringify({ items }) }),
  cases: () => request<CaseBoard>("/cases"),
  createCase: (input: CaseInput) => request<CaseView>("/cases", { method: "POST", body: JSON.stringify(input) }),
  saveCaseSettings: (settings: CaseSettings) =>
    request<CaseSettings>("/cases/settings", { method: "PUT", body: JSON.stringify(settings) }),
  /** As pastas da raiz que ainda não são chamados; só lê. */
  caseCandidates: () => request<CaseCandidate[]>("/cases/candidates"),
  importCases: (imports: CaseImport[]) => request<CaseView[]>("/cases/import", { method: "POST", body: JSON.stringify(imports) }),
  editCase: (id: string, edit: CaseEdit) => request<CaseView>(`/cases/${id}`, { method: "PUT", body: JSON.stringify(edit) }),
  /** Tira do quadro; a pasta e os arquivos ficam. */
  deleteCase: (id: string) => request<void>(`/cases/${id}`, { method: "DELETE" }),
  caseFiles: (id: string) => request<string[]>(`/cases/${id}/files`),
  /** Um arquivo de texto da pasta do chamado, só leitura. */
  caseFile: (id: string, path: string) =>
    request<{ path: string; content: string }>(`/cases/${id}/file?${new URLSearchParams({ path })}`),
  /** Uma imagem da pasta do chamado (PNG, JPEG, GIF ou WebP, pelo conteúdo). */
  caseFileImage: async (id: string, path: string): Promise<Blob> => {
    const resp = await fetch(`${base()}/cases/${id}/file-image?${new URLSearchParams({ path })}`, { headers: await authHeaders() });
    if (!resp.ok) throw apiError(await resp.text().catch(() => ""), resp.status);
    return resp.blob();
  },
  /** `409` `case_incomplete` com um passo em aberto por linha; `confirm` segue assim mesmo. */
  moveCase: (id: string, stage: string, confirm: boolean) =>
    request<CaseView>(`/cases/${id}/move`, { method: "POST", body: JSON.stringify({ stage, confirm }) }),
  checkCaseStep: (id: string, stage: string, step: string, done: boolean) =>
    request<CaseView>(`/cases/${id}/steps`, { method: "PUT", body: JSON.stringify({ stage, step, done }) }),
  /** Abre uma conversa na etapa, já com o que as anteriores deixaram. */
  openCaseChat: (id: string, input: CaseChatInput) => request<Task>(`/cases/${id}/chats`, { method: "POST", body: JSON.stringify(input) }),
  /** O texto que uma conversa ou um workflow da etapa recebe das anteriores. */
  caseContext: (id: string, stage: string) => request<string>(`/cases/${id}/context?stage=${encodeURIComponent(stage)}`),
  /** Liga ao chamado um workflow ou app do Dify que rodou para ele. */
  addCaseRun: (id: string, input: CaseRunInput) => request<CaseView>(`/cases/${id}/runs`, { method: "POST", body: JSON.stringify(input) }),
  /** Quem atende cada nível de modelo (ADR 0050). */
  modelLevels: () => request<ModelLevels>("/model-levels"),
  saveModelLevels: (levels: ModelLevels) => request<ModelLevels>("/model-levels", { method: "PUT", body: JSON.stringify(levels) }),
  /** "Pedir para a IA": abre o job que devolve o YAML conferido (`WorkflowProposal`) em `result`. */
  assistWorkflow: (body: {
    request: string;
    name: string;
    project: string | null;
    level: ModelLevel;
    current: string | null;
    case_stage: string | null;
    language: string;
  }) => request<Job>("/workflows/assist", { method: "POST", body: JSON.stringify(body) }),
  environments: () => request<EnvironmentsView>("/environments"),
  saveEnvironments: (settings: EnvironmentSettings) => request<EnvironmentsView>("/environments", { method: "PUT", body: JSON.stringify(settings) }),
  testConnector: (connector: Connector, settings: EnvironmentSettings) =>
    request<{ account: string }>("/environments/test", { method: "POST", body: JSON.stringify({ connector, settings }) }),
  detectEnvironments: (settings: EnvironmentSettings) => request<DetectedEnvironments>("/environments/detect", { method: "POST", body: JSON.stringify(settings) }),
  awsProfiles: () => request<string[]>("/environments/aws-profiles"),
  logGroups: (environment: string) => request<string[]>(`/environments/log-groups?environment=${encodeURIComponent(environment)}`),
  /** Sugestões do cadastro dos serviços: só leem, nada é gravado. */
  caseServiceSuggestions: (id: string) => request<{ repos: RepoSuggestion[] }>(`/cases/${id}/services/suggestions`),
  caseServiceBranches: (id: string, repo: string) => request<RemoteBranches>(`/cases/${id}/services/branches?repo=${encodeURIComponent(repo)}`),
  caseServiceImages: (id: string, repo: string) => request<ImageSuggestions>(`/cases/${id}/services/images?repo=${encodeURIComponent(repo)}`),
  /** "Pedir para a IA": um job `cases.services.assist` que termina com `ServiceProposal` em `result`. */
  assistCaseServices: ({ id, repo }: { id: string; repo?: string }) =>
    request<Job>(`/cases/${id}/services/assist`, { method: "POST", body: JSON.stringify(repo ? { repo } : {}) }),
  setCaseServices: (id: string, services: CaseService[]) =>
    request<CaseView>(`/cases/${id}/services`, { method: "PUT", body: JSON.stringify(services) }),
  serviceBuilds: (id: string, index: number) => request<Builds>(`/cases/${id}/services/${index}/builds`),
  /** `fresh` relê o ArgoCD; sem ele, vale a lista de até 90 s atrás. */
  serviceVersions: (id: string, index: number, fresh: boolean) =>
    request<EnvironmentVersions[]>(`/cases/${id}/services/${index}/versions${fresh ? "?fresh=true" : ""}`),
  serviceLogs: (id: string, index: number, query: LogQuery) =>
    request<LogPage>(`/cases/${id}/services/${index}/logs`, { method: "POST", body: JSON.stringify(query) }),
  /** `202`: o pedido chegou à esteira. O repositório e o branch confirmam o que a tela mostrava. */
  requestSnapshot: (id: string, index: number, service: CaseService) =>
    request<void>(`/cases/${id}/services/${index}/snapshot`, { method: "POST", body: JSON.stringify({ repo: service.repo, branch: service.branch }) }),
  requestDeploy: (id: string, index: number, service: CaseService, environment: string) =>
    request<void>(`/cases/${id}/services/${index}/deploy`, { method: "POST", body: JSON.stringify({ repo: service.repo, branch: service.branch, environment }) }),
  casePostman: (id: string) => request<PostmanFiles>(`/cases/${id}/postman`),
  runPostman: (id: string, body: { collection: string; environment: string | null; secret: string | null; variable: string | null }) =>
    request<Job>(`/cases/${id}/postman`, { method: "POST", body: JSON.stringify(body) }),
  rememberCase: (id: string) => request<CaseView>(`/cases/${id}/memory`, { method: "POST" }),
  schedules: () => request<Schedule[]>("/schedules"),
  createSchedule: (input: ScheduleInput) => request<Schedule>("/schedules", { method: "POST", body: JSON.stringify(input) }),
  updateSchedule: (id: string, input: ScheduleInput) =>
    request<Schedule>(`/schedules/${id}`, { method: "PUT", body: JSON.stringify(input) }),
  deleteSchedule: (id: string) => request<void>(`/schedules/${id}`, { method: "DELETE" }),
  /** "Rodar agora": a tarefa aberta, ou a execução no agendamento de workflow. */
  runScheduleNow: (id: string) => request<Task | WorkflowRun>(`/schedules/${id}/run`, { method: "POST" }),
  /** Reconfirma o conteúdo do workflow do projeto que mudou (o hash que a pessoa viu). */
  reconfirmSchedule: (id: string, hash: string) =>
    request<Schedule>(`/schedules/${id}/reconfirm`, { method: "POST", body: JSON.stringify({ hash }) }),
  scheduleRuns: (id: string, limit?: number) => request<Task[]>(`/schedules/${id}/runs${limit ? `?limit=${limit}` : ""}`),
  /** As execuções dos agendamentos ligados nos próximos `days` dias (a linha do tempo da Agenda). */
  scheduleAgenda: (days: number) => request<AgendaEntry[]>(`/schedules/agenda?days=${days}`),
  /** As próximas datas de uma recorrência, para a prévia do editor. */
  schedulePreview: (recurrence: Recurrence) =>
    request<string[]>("/schedules/preview", { method: "POST", body: JSON.stringify({ recurrence }) }),
};

export const AGENT_LABEL: Record<AgentKind, string> = {
  claude_code: "Claude Code",
  codex: "Codex",
  omp: "Oh My Pi",
  agy: "Antigravity",
};

/** Nome curto para espaços estreitos (filtro de sessões da barra lateral). */
export const AGENT_SHORT_LABEL: Record<AgentKind, string> = {
  claude_code: "Claude",
  codex: "Codex",
  omp: "OMP",
  agy: "Agy",
};

export function isAgentKind(value: unknown): value is AgentKind {
  return typeof value === "string" && Object.hasOwn(AGENT_LABEL, value);
}

/** Tarefas ativas nas contagens do daemon: as que ainda não acabaram. */
export const activeCount = (counts: TaskCounts | undefined) =>
  counts ? counts.queued + counts.running + counts.waiting + counts.blocked : 0;

/** Tarefas em execução nas contagens do daemon: saíram da fila e não acabaram, mesmo com a CLI fechada. */
export const ongoingCount = (counts: TaskCounts | undefined) =>
  counts ? counts.running + counts.waiting + counts.blocked : 0;

/** A CLI está fechada: dá para mandar mensagem. */
export const isIdle = (s: TaskStatus) => s !== "queued" && s !== "running";

/** O trabalho acabou (esperando subtarefas ou com entrega retida, ainda não). */
export const isSettled = (s: TaskStatus) => succeeded(s) || s === "failed" || s === "cancelled";

/** O trabalho acabou bem, mesclado ou ainda por revisar. */
export const succeeded = (s: TaskStatus) => s === "review" || s === "completed";

