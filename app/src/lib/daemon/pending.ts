// Pendências: as decisões que as tarefas pedem à pessoa (tela Decisões). O daemon é a fonte: o WebSocket só invalida
// estas consultas (`pending_*` em `realtime.ts`), e as respostas relêem tudo debaixo de `PENDING_KEY`.
import { useMutation, useQueries, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { ApiError, api, type Pending, type PendingAnswerInput, type PendingFollowItem } from "@/api";
import { taskName } from "@/lib/task-name";
import { keys } from "./cache";
import { cachedTask } from "./tasks";

/** Prefixo das consultas de pendências no cache do Query. */
export const PENDING_KEY = ["pending"] as const;

export const pendingKeys = {
  list: [...PENDING_KEY, "list"] as const,
  count: [...PENDING_KEY, "count"] as const,
  one: (id: string) => [...PENDING_KEY, "one", id] as const,
  series: (key: string) => [...PENDING_KEY, "series", key] as const,
};

/** Rede de segurança se o WebSocket cair: relê de tempos em tempos. */
const POLL_MS = 60_000;

export function invalidatePending(qc: QueryClient) {
  return qc.invalidateQueries({ queryKey: PENDING_KEY });
}

/** Todas as pendências (as abertas inteiras e as fechadas mais novas); a tela filtra. */
export function usePendingList() {
  return useQuery({ queryKey: pendingKeys.list, queryFn: () => api.pendingList(), retry: false, refetchInterval: POLL_MS });
}

export function usePendingCount() {
  return useQuery({ queryKey: pendingKeys.count, queryFn: () => api.pendingCount(), retry: false, refetchInterval: POLL_MS });
}

export function usePendingSeries(key: string) {
  return useQuery({ queryKey: pendingKeys.series(key), queryFn: () => api.pendingSeries(key), retry: false, refetchInterval: POLL_MS });
}

/** Grava a pendência devolvida no cache das listas, sem esperar a releitura. */
function store(qc: QueryClient, pending: Pending) {
  const swap = (list: Pending[] | undefined) => list?.map((p) => (p.id === pending.id ? pending : p));
  qc.setQueryData<Pending[]>(pendingKeys.list, swap);
  if (pending.group) qc.setQueryData<Pending[]>(pendingKeys.series(pending.group.key), swap);
  void invalidatePending(qc);
}

export function useAnswerPending() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input, correct }: { id: string; input: PendingAnswerInput; correct?: boolean }) =>
      correct ? api.correctPending(id, input) : api.answerPending(id, input),
    onSuccess: (pending) => store(qc, pending),
  });
}

/** «Ajustar entradas» do pedido de workflow: roda com estas entradas e anexos e devolve a pendência respondida. */
export function useRunWorkflowRequest() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, inputs, attachments }: { id: string; inputs: Record<string, string>; attachments: string[] }) =>
      api.runWorkflowRequest(id, inputs, attachments),
    onSuccess: (pending) => store(qc, pending),
  });
}

export function useCancelPending() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, reason }: { id: string; reason?: string }) => api.cancelPending(id, reason),
    onSuccess: (pending) => store(qc, pending),
  });
}

export function useFollowRecommendations() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (items: PendingFollowItem[]) => api.followRecommendations(items),
    onSettled: () => void invalidatePending(qc),
  });
}

/** Uma pendência pelo número (`#12`), para abrir uma que não está na lista (a rodada anterior, antiga). */
export function usePendingBySeq(seq: number | null) {
  return useQuery({
    queryKey: [...PENDING_KEY, "seq", seq],
    queryFn: () => api.pending(String(seq)),
    enabled: seq !== null,
    retry: false,
  });
}

/** O nome de cada tarefa que pediu uma decisão: da lista já carregada, senão buscado. Sem nome, fica de fora. */
export function useTaskNames(ids: readonly string[]): Map<string, string> {
  const qc = useQueryClient();
  const results = useQueries({
    queries: ids.map((id) => ({
      queryKey: keys.task(id),
      queryFn: async () => {
        try {
          return await api.task(id);
        } catch (e) {
          if (e instanceof ApiError && e.status === 404) return null;
          throw e;
        }
      },
      initialData: () => cachedTask(qc, id),
      retry: false,
      staleTime: 60_000,
    })),
  });
  const names = new Map<string, string>();
  results.forEach((r, i) => {
    if (r.data) names.set(ids[i]!, taskName(r.data));
  });
  return names;
}

// ------------------------------------------------------------ leitura (puras; a regra é do daemon)

/** A letra da opção na posição `index` (A é 0), como o daemon. */
export const optionLetter = (index: number) => String.fromCharCode(65 + index);

/** Aberta ou vencida: ainda espera a pessoa. */
export const isWaiting = (p: Pick<Pending, "state">) => p.state === "open" || p.state === "expired";

/** A opção recomendada e a letra, se há exatamente uma. */
export function recommendedOption(p: Pick<Pending, "options">) {
  const marked = p.options.flatMap((option, index) => (option.recommended ? [{ letter: optionLetter(index), option }] : []));
  return marked.length === 1 ? marked[0]! : null;
}

/** Dá para «Seguir a recomendação» direto: pergunta aberta com uma opção recomendada. */
export const canFollow = (p: Pending) => p.kind === "question" && isWaiting(p) && recommendedOption(p) !== null;

/** Quanto tempo a pessoa ainda tem para corrigir a resposta, como o daemon (2 minutos). */
export const CORRECT_WINDOW_MS = 120_000;

/** Até quando a resposta pode ser corrigida, ou `null`. */
export function correctableUntil(p: Pick<Pending, "state" | "answer">, now: number): number | null {
  if (p.state !== "answered" || !p.answer) return null;
  const until = Date.parse(p.answer.at) + CORRECT_WINDOW_MS;
  return until > now ? until : null;
}
