// A tela Dify: a ligação (só nomes do cofre), os apps prontos e os gatilhos que o Dify chama. O daemon não avisa pelo
// barramento quando um gatilho dispara: a lista é relida de tempos em tempos e depois de cada mudança.
// O token de um gatilho só vem na resposta de ligar e de trocar: essas mutações não guardam o resultado (`gcTime: 0`
// e `reset` em quem chama), e a lista dos gatilhos nunca o traz.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type DifyConnection } from "@/api";
import { VAULT_KEY } from "@/lib/daemon/vault";

export const DIFY_KEY = ["dify"] as const;
const STATUS_KEY = ["dify", "status"] as const;
const APPS_KEY = ["dify", "apps"] as const;
const appKey = (id: string) => ["dify", "app", id] as const;
const TRIGGERS_KEY = ["dify", "triggers"] as const;

/** De quanto em quanto tempo os gatilhos (e os disparos recentes) são relidos. */
const TRIGGERS_POLL_MS = 15_000;

export function useDifyStatus() {
  return useQuery({ queryKey: STATUS_KEY, queryFn: api.difyStatus, retry: false });
}

/** Grava a ligação; os apps, o detalhe e os nomes do cofre citados mudam com ela. */
export function useSaveDifyConnection() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (connection: DifyConnection) => api.saveDifyConnection(connection),
    onSuccess: (status) => {
      qc.setQueryData(STATUS_KEY, status);
      void qc.invalidateQueries({ queryKey: APPS_KEY });
      void qc.invalidateQueries({ queryKey: ["dify", "app"] });
      void qc.invalidateQueries({ queryKey: VAULT_KEY });
    },
  });
}

/** Testa a ligação da tela, sem gravar. */
export function useTestDifyConnection() {
  return useMutation({ mutationFn: (connection: DifyConnection) => api.testDifyConnection(connection) });
}

/** Os apps do Dify; só pergunta quando a ligação está pronta (senão o daemon responde que falta configurar). */
export function useDifyApps(enabled: boolean) {
  return useQuery({ queryKey: APPS_KEY, queryFn: api.difyApps, enabled, retry: false });
}

export function useDifyApp(id: string) {
  return useQuery({ queryKey: appKey(id), queryFn: () => api.difyApp(id), retry: false });
}

/** «Usar no agent-vision»: a chave nova vai para o cofre e o app passa a ter chave. */
export function useUseDifyApp() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.useDifyApp(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: DIFY_KEY });
      void qc.invalidateQueries({ queryKey: VAULT_KEY });
    },
  });
}

/** «Testar o app»: roda o app de verdade no Dify com as entradas da tela; nada fica guardado no app. */
export function useRunDifyApp() {
  return useMutation({
    mutationFn: ({ id, inputs, timeout }: { id: string; inputs: Record<string, unknown>; timeout?: number }) => api.runDifyApp(id, inputs, timeout),
  });
}

/** Testa a ligação gravada (corpo vazio). */
export function useTestSavedDify() {
  return useMutation({ mutationFn: () => api.testDifyConnection(null) });
}

export function useDifyTriggers() {
  return useQuery({ queryKey: TRIGGERS_KEY, queryFn: api.difyTriggers, retry: false, refetchInterval: TRIGGERS_POLL_MS });
}

export function useEnableDifyTrigger() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, project }: { id: string; project: string }) => api.enableDifyTrigger(id, project),
    gcTime: 0,
    onSettled: () => void qc.invalidateQueries({ queryKey: TRIGGERS_KEY }),
  });
}

export function useRotateDifyTrigger() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.rotateDifyTrigger(id),
    gcTime: 0,
    onSettled: () => void qc.invalidateQueries({ queryKey: TRIGGERS_KEY }),
  });
}

/** Desliga o gatilho; o token dele é apagado. */
export function useDisableDifyTrigger() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.disableDifyTrigger(id),
    onSettled: () => void qc.invalidateQueries({ queryKey: TRIGGERS_KEY }),
  });
}
