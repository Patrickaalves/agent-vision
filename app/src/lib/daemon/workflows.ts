// Workflows (tela Workflows): a biblioteca, as execuções e os rascunhos. O daemon não avisa pelo barramento quando uma
// execução anda (o avanço vem do fim do turno de cada tarefa): as execuções em andamento são relidas de tempos em tempos,
// e tudo sob `WORKFLOWS_KEY` é relido depois de cada ação. Nada aqui guarda estado fora do cache do Query.
import { keepPreviousData, useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import {
  api,
  type WorkflowRun,
  type WorkflowRunQuery,
  type WorkflowRunStatus,
  type WorkflowScope,
  type WorkflowCreate,
  type WorkflowStepRun,
} from "@/api";

/** Prefixo das consultas de workflows no cache do Query. */
export const WORKFLOWS_KEY = ["workflows"] as const;

export const workflowKeys = {
  library: (project: string | null) => [...WORKFLOWS_KEY, "library", project] as const,
  /** Todos os lugares: sob `library`, então criar, aprovar e apagar também a releem. */
  all: () => [...WORKFLOWS_KEY, "library", "*"] as const,
  allDrafts: () => [...WORKFLOWS_KEY, "drafts", "*"] as const,
  drafts: (project: string | null) => [...WORKFLOWS_KEY, "drafts", project] as const,
  runs: (query: WorkflowRunQuery) => [...WORKFLOWS_KEY, "runs", query] as const,
  run: (id: string) => [...WORKFLOWS_KEY, "run", id] as const,
  yaml: (name: string, project: string | null) => [...WORKFLOWS_KEY, "yaml", name, project] as const,
  validate: (name: string, source: string) => [...WORKFLOWS_KEY, "validate", name, source] as const,
  templates: () => [...WORKFLOWS_KEY, "templates"] as const,
};

/** Com alguma execução andando, de quanto em quanto tempo relê. */
const ACTIVE_POLL_MS = 3_000;
/** Sem nada andando: só uma rede de segurança. */
const IDLE_POLL_MS = 30_000;

/** A execução ainda pode mudar sozinha (roda ou espera uma pessoa). */
export const isActive = (status: WorkflowRunStatus) => status === "running" || status === "waiting_human";

/** Retomar só vale para a que acabou sem sucesso (ou com falhas que o fluxo deixou seguir). */
export const canResume = (run: Pick<WorkflowRun, "status" | "error">) =>
  !isActive(run.status) && (run.status !== "succeeded" || Boolean(run.error));

/** O passo de confirmação esperando a pessoa responder na tela Decisões. */
export const waitsDecision = (step: Pick<WorkflowStepRun, "status" | "pending">) => step.status === "running" && Boolean(step.pending);

export function invalidateWorkflows(qc: QueryClient) {
  return qc.invalidateQueries({ queryKey: WORKFLOWS_KEY });
}

export function useWorkflowLibrary(project: string | null) {
  return useQuery({ queryKey: workflowKeys.library(project), queryFn: () => api.workflows(project), retry: false, refetchInterval: IDLE_POLL_MS });
}

/** Onde procurar: um projeto (os dele e os globais), só os globais (`null`) ou todo lugar. */
export type WorkflowPlace = { all: true } | { all: false; project: string | null };

/** A lista única das Automações: os workflows do lugar escolhido. */
export function useWorkflowsIn(place: WorkflowPlace, enabled = true) {
  return useQuery({
    queryKey: place.all ? workflowKeys.all() : workflowKeys.library(place.project),
    queryFn: () => (place.all ? api.allWorkflows() : api.workflows(place.project)),
    enabled,
    retry: false,
    refetchInterval: IDLE_POLL_MS,
  });
}

export function useWorkflowDraftsIn(place: WorkflowPlace, enabled = true) {
  return useQuery({
    queryKey: place.all ? workflowKeys.allDrafts() : workflowKeys.drafts(place.project),
    queryFn: () => (place.all ? api.allWorkflowDrafts() : api.workflowDrafts(place.project)),
    enabled,
    retry: false,
    refetchInterval: IDLE_POLL_MS,
  });
}

export function useWorkflowRuns(query: WorkflowRunQuery, enabled = true) {
  return useQuery({
    enabled,
    queryKey: workflowKeys.runs(query),
    queryFn: () => api.workflowRuns(query),
    retry: false,
    refetchInterval: (q) => (q.state.data?.some((run) => isActive(run.status)) ? ACTIVE_POLL_MS : IDLE_POLL_MS),
  });
}

export function useWorkflowRun(id: string) {
  return useQuery({
    queryKey: workflowKeys.run(id),
    queryFn: () => api.workflowRun(id),
    retry: false,
    refetchInterval: (q) => (q.state.data && !isActive(q.state.data.run.status) ? false : ACTIVE_POLL_MS),
  });
}

export function useRunWorkflow() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ name, project, inputs, attachments = [] }: { name: string; project: string; inputs: Record<string, string>; attachments?: string[] }) =>
      api.runWorkflow(name, project, inputs, attachments),
    onSettled: () => void invalidateWorkflows(qc),
  });
}

/** Grava o pedido de aprovação; a tela Aprovações (relida aqui) passa a mostrá-lo. */
export function useRequestWorkflowApproval() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ name, project }: { name: string; project: string }) => api.requestWorkflowApproval(name, project),
    onSettled: () => {
      void invalidateWorkflows(qc);
      void qc.invalidateQueries({ queryKey: ["approvals"] });
    },
  });
}

export function useCancelWorkflowRun() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (id: string) => api.cancelWorkflowRun(id), onSettled: () => void invalidateWorkflows(qc) });
}

export function useResumeWorkflowRun() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (id: string) => api.resumeWorkflowRun(id), onSettled: () => void invalidateWorkflows(qc) });
}

export function useAdoptWorkflowDraft() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ name, scope, project }: { name: string; scope: WorkflowScope; project: string | null }) =>
      api.adoptWorkflowDraft(name, scope, project),
    onSettled: () => void invalidateWorkflows(qc),
  });
}

/** O YAML do editor. Lido uma vez: o texto em edição é do editor, e reler no meio apagaria o que a pessoa escreve. */
export function useWorkflowYaml(name: string, project: string | null) {
  return useQuery({
    queryKey: workflowKeys.yaml(name, project),
    queryFn: () => api.workflowYaml(name, project),
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
  });
}

/** A validação do daemon sobre o texto (já com espera, feita por quem chama); mostra a anterior enquanto a nova chega. */
export function useValidateWorkflow(name: string, source: string) {
  return useQuery({
    queryKey: workflowKeys.validate(name, source),
    queryFn: () => api.validateWorkflow(source, name),
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
    placeholderData: keepPreviousData,
  });
}

/** Grava o YAML; a biblioteca é relida (o conteúdo novo volta a pedir aprovação). */
export function useSaveWorkflowYaml() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ name, project, scope, source }: { name: string; project: string | null; scope: WorkflowScope; source: string }) =>
      api.saveWorkflowYaml(name, project, scope, source),
    onSuccess: (view, { name, project }) => {
      qc.setQueryData(workflowKeys.yaml(name, project), view);
      void qc.invalidateQueries({ queryKey: [...WORKFLOWS_KEY, "library"] });
      void qc.invalidateQueries({ queryKey: ["approvals"] });
    },
  });
}

/** Os modelos do «Novo workflow»: texto embutido no daemon, que não muda enquanto ele roda. */
export function useWorkflowTemplates(enabled = true) {
  return useQuery({
    queryKey: workflowKeys.templates(),
    queryFn: () => api.workflowTemplates(),
    retry: false,
    enabled,
    staleTime: Number.POSITIVE_INFINITY,
  });
}

/** Cria o workflow (de um modelo ou de um texto); a biblioteca é relida e o YAML criado já fica no cache do editor. */
export function useCreateWorkflow() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (request: WorkflowCreate) => api.createWorkflow(request),
    onSuccess: (view, { project, scope }) => {
      qc.setQueryData(workflowKeys.yaml(view.name, scope === "project" ? project : null), view);
      void qc.invalidateQueries({ queryKey: [...WORKFLOWS_KEY, "library"] });
    },
  });
}

/** Apaga o workflow; a biblioteca e as aprovações são relidas. */
export function useDeleteWorkflow() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ name, scope, project }: { name: string; scope: WorkflowScope; project: string | null }) =>
      api.deleteWorkflow(name, scope, project),
    onSettled: (_data, _error, { name, project }) => {
      qc.removeQueries({ queryKey: workflowKeys.yaml(name, project) });
      void qc.invalidateQueries({ queryKey: [...WORKFLOWS_KEY, "library"] });
      void qc.invalidateQueries({ queryKey: ["approvals"] });
    },
  });
}
