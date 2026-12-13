import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/api";
import type { Recurrence, ScheduleInput } from "@/api";
import { keys } from "./cache";
import { BOT_POLL_MS, runsInterval } from "./bots";

export function useSchedules(enabled = true) {
  return useQuery({ queryKey: keys.schedules, queryFn: () => api.schedules(), enabled, retry: false, refetchInterval: BOT_POLL_MS });
}

/** A linha do tempo da Agenda: as execuções marcadas nos próximos `days` dias. Fica sob a chave dos agendamentos,
 * então salvar, ligar ou apagar um agendamento relê também a agenda. */
export function useScheduleAgenda(days: number) {
  return useQuery({ queryKey: keys.scheduleAgenda(days), queryFn: () => api.scheduleAgenda(days), retry: false, refetchInterval: BOT_POLL_MS });
}

/** As execuções de um agendamento, das mais novas; `limit` corta no daemon. */
export function useScheduleRuns(id: string, enabled = true, limit?: number) {
  return useQuery({
    queryKey: keys.scheduleRuns(id, limit ?? null),
    queryFn: () => api.scheduleRuns(id, limit),
    enabled,
    retry: false,
    refetchInterval: (query) => runsInterval(query.state.data),
  });
}

/** As próximas datas da recorrência em edição; `null` (recorrência incompleta) não consulta. */
export function useSchedulePreview(recurrence: Recurrence | null) {
  return useQuery({
    queryKey: keys.schedulePreview(recurrence ?? { every: "interval", minutes: 0 }),
    queryFn: () => api.schedulePreview(recurrence!),
    enabled: recurrence !== null,
    retry: false,
    placeholderData: (previous) => previous,
    staleTime: 60_000,
  });
}

const invalidateSchedules = (qc: ReturnType<typeof useQueryClient>) => {
  void qc.invalidateQueries({ queryKey: keys.schedules });
  // O próximo agendamento aparece no resumo dos bots.
  void qc.invalidateQueries({ queryKey: keys.botSummaries });
};

export function useSaveSchedule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string | null; input: ScheduleInput }) =>
      id ? api.updateSchedule(id, input) : api.createSchedule(input),
    onSuccess: () => invalidateSchedules(qc),
  });
}

export function useDeleteSchedule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.deleteSchedule(id),
    onSuccess: () => invalidateSchedules(qc),
  });
}

export function useRunScheduleNow() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.runScheduleNow(id),
    onSettled: () => {
      invalidateSchedules(qc);
      void qc.invalidateQueries({ queryKey: keys.bots });
    },
  });
}
