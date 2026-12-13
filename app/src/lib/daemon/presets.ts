import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type PresetInput, type TemplateInput } from "@/api";
import { keys } from "./cache";
import { addTask } from "./task-sync";

export function useFavoritePrompts() {
  return useQuery({ queryKey: keys.favorites, queryFn: () => api.favoritePrompts() });
}

/** Troca a lista inteira de prompts favoritos (o daemon normaliza e devolve). */
export function useSetFavoritePrompts() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (list: string[]) => api.setFavoritePrompts(list),
    onSuccess: (list) => qc.setQueryData(keys.favorites, list),
  });
}

/** Tarefas e custo por preset nos últimos `days` dias. */
export function usePresetUsage(days: number, enabled = true) {
  return useQuery({ queryKey: ["preset-usage", days], queryFn: () => api.presetUsage(days), enabled, staleTime: 60_000 });
}

export function usePresets() {
  return useQuery({ queryKey: keys.presets, queryFn: () => api.presets() });
}

/** Cria (sem `id`) ou atualiza um preset. */
export function useSavePreset() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string | null; input: PresetInput }) =>
      id ? api.updatePreset(id, input) : api.createPreset(input),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.presets }),
  });
}

export function useDeletePreset() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.deletePreset(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.presets }),
  });
}

/** Cria uma cópia do preset no daemon ("<nome> (cópia)") e a põe no cache. */
export function useDuplicatePreset() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.duplicatePreset(id),
    onSuccess: (copy) => {
      qc.setQueryData(keys.presets, (list: (typeof copy)[] | undefined) => (list ? [...list, copy] : list));
      void qc.invalidateQueries({ queryKey: keys.presets });
    },
  });
}

export function useTemplates() {
  return useQuery({ queryKey: keys.templates, queryFn: () => api.templates() });
}

/** Cria (sem `id`) ou atualiza um modelo de tarefa. */
export function useSaveTemplate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string | null; input: TemplateInput }) =>
      id ? api.updateTemplate(id, input) : api.createTemplate(input),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.templates }),
  });
}

export function useDeleteTemplate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.deleteTemplate(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.templates }),
  });
}

/** Cria uma cópia do modelo no daemon ("<nome> (cópia)") e a põe no cache. */
export function useDuplicateTemplate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.duplicateTemplate(id),
    onSuccess: (copy) => {
      qc.setQueryData(keys.templates, (list: (typeof copy)[] | undefined) => (list ? [...list, copy] : list));
      void qc.invalidateQueries({ queryKey: keys.templates });
    },
  });
}

export function useRunTemplate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, projectId, vars }: { id: string; projectId?: string | null; vars?: Record<string, string> }) =>
      api.runTemplate(id, projectId, vars),
    onSuccess: (task) => addTask(qc, task),
  });
}
