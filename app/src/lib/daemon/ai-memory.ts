import { useEffect, useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  api,
  type AgentKind,
  type AiMemoryDockerAction,
  type AiMemoryKind,
  type AiMemorySettings,
} from "@/api";
import { isRunning, trackStartedJob, useJobs } from "@/lib/jobs";

// Tudo do ai-memory (status, preferências, Docker, ligação das CLIs) fica debaixo da mesma chave para
// uma mutação reler o conjunto. A sonda roda a CLI e consulta o servidor: `staleTime: 0` relê ao abrir.
export const AI_MEMORY_KEY = ["ai-memory"] as const;

export function useAiMemoryStatus(enabled = true) {
  return useQuery({
    queryKey: [...AI_MEMORY_KEY, "status"],
    queryFn: () => api.aiMemoryStatus(),
    enabled,
    retry: false,
    staleTime: 0,
  });
}

export function useAiMemorySettings(enabled = true) {
  return useQuery({
    queryKey: [...AI_MEMORY_KEY, "settings"],
    queryFn: () => api.aiMemorySettings(),
    enabled,
    retry: false,
  });
}

export function useAiMemoryWiring(enabled = true) {
  return useQuery({
    queryKey: [...AI_MEMORY_KEY, "wiring"],
    queryFn: () => api.aiMemoryWiring(),
    enabled,
    retry: false,
    staleTime: 0,
  });
}

export function useAiMemoryDocker(enabled = true) {
  return useQuery({
    queryKey: [...AI_MEMORY_KEY, "docker"],
    queryFn: () => api.aiMemoryDocker(),
    enabled,
    retry: false,
    staleTime: 0,
  });
}

/** Prévia de `install-hooks`/`install-mcp` sem `--apply`; roda de novo a cada abertura do diálogo. */
export function useAiMemoryPreview(agent: AgentKind, kind: AiMemoryKind) {
  return useQuery({
    queryKey: [...AI_MEMORY_KEY, "preview", agent, kind],
    queryFn: () => api.previewAiMemoryCli({ agent, kind }),
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });
}

export function useSaveAiMemorySettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (settings: AiMemorySettings) => api.saveAiMemorySettings(settings),
    onSuccess: (saved) => {
      qc.setQueryData([...AI_MEMORY_KEY, "settings"], saved);
      void qc.invalidateQueries({ queryKey: AI_MEMORY_KEY });
    },
  });
}

export function useApplyAiMemoryCli() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { agent: AgentKind; kind: AiMemoryKind; confirm: boolean }) => api.applyAiMemoryCli(input),
    onSuccess: (job) => {
      trackStartedJob(qc, job);
      void qc.invalidateQueries({ queryKey: AI_MEMORY_KEY });
    },
  });
}

export function useAiMemoryDockerAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (action: AiMemoryDockerAction) => api.aiMemoryDockerAction(action),
    onSuccess: (job) => {
      trackStartedJob(qc, job);
      void qc.invalidateQueries({ queryKey: AI_MEMORY_KEY });
    },
  });
}

/** Se há job do ai-memory rodando; quando o último termina, a tela relê estado, Docker e ligação. */
export function useAiMemoryBusy(): boolean {
  const qc = useQueryClient();
  const jobs = useJobs();
  const busy = (jobs.data ?? []).some((job) => isRunning(job) && job.kind.startsWith("ai_memory."));
  const wasBusy = useRef(false);
  useEffect(() => {
    if (wasBusy.current && !busy) void qc.invalidateQueries({ queryKey: AI_MEMORY_KEY });
    wasBusy.current = busy;
  }, [busy, qc]);
  return busy;
}

/** Se a raiz do projeto tem o `.ai-memory.toml` (o daemon não lê o conteúdo). */
export function useAiMemoryMarker(project: string, enabled = true) {
  return useQuery({
    queryKey: [...AI_MEMORY_KEY, "marker", project],
    queryFn: () => api.aiMemoryMarker(project),
    enabled,
    retry: false,
  });
}

/** Cria o `.ai-memory.toml` do projeto, só a pedido; o daemon nunca sobrescreve um que já existe. */
export function useCreateAiMemoryMarker() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (project: string) => api.createAiMemoryMarker(project),
    onSettled: (_data, _error, project) => void qc.invalidateQueries({ queryKey: [...AI_MEMORY_KEY, "marker", project] }),
  });
}
