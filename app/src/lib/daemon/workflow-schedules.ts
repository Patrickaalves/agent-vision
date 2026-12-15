// Workflows agendados e histórico (abas Agendados e Histórico da tela Workflows). Os agendamentos de workflow são os
// agendamentos de sempre (`/api/schedules`, alvo `workflow`): a lista sai do mesmo cache, filtrada aqui. O histórico é
// só leitura, montado pelo daemon do que já está no banco. Nada aqui guarda estado fora do cache do Query.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type Schedule, type WorkflowHistoryQuery } from "@/api";
import { keys } from "./cache";
import { useSchedules } from "./schedules";
import { WORKFLOWS_KEY, invalidateWorkflows } from "./workflows";

/** Um agendamento cujo alvo é um workflow. */
export type WorkflowSchedule = Schedule & { target: Extract<Schedule["target"], { kind: "workflow" }> };

export const isWorkflowSchedule = (schedule: Schedule): schedule is WorkflowSchedule => schedule.target.kind === "workflow";

/** Os agendamentos de workflow; com `project`, só os dele. */
export function useWorkflowSchedules(project: string | null) {
  const schedules = useSchedules();
  const list = (schedules.data ?? []).filter(isWorkflowSchedule).filter((s) => !project || s.target.project_id === project);
  return { ...schedules, list };
}

/** Relê os agendamentos (e os resumos que mostram o próximo) e as execuções. */
function invalidateAll(qc: ReturnType<typeof useQueryClient>) {
  void qc.invalidateQueries({ queryKey: keys.schedules });
  void qc.invalidateQueries({ queryKey: keys.botSummaries });
  void invalidateWorkflows(qc);
}

/** Reconfirma o conteúdo de um workflow do projeto que mudou: `hash` é o que a pessoa viu. */
export function useReconfirmSchedule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, hash }: { id: string; hash: string }) => api.reconfirmSchedule(id, hash),
    onSettled: () => invalidateAll(qc),
  });
}

/** "Rodar agora" de um agendamento de workflow: a execução aberta volta para a tela abri-la. */
export function useRunWorkflowScheduleNow() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (id: string) => api.runScheduleNow(id), onSettled: () => invalidateAll(qc) });
}

/** De quanto em quanto tempo o histórico relê (as execuções andam sem aviso do barramento). */
const HISTORY_POLL_MS = 15_000;

export function useWorkflowHistory(query: WorkflowHistoryQuery) {
  return useQuery({
    queryKey: [...WORKFLOWS_KEY, "history", query] as const,
    queryFn: () => api.workflowHistory(query),
    retry: false,
    refetchInterval: HISTORY_POLL_MS,
  });
}
