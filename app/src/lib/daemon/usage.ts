import { useQuery } from "@tanstack/react-query";
import { api, type UsageSource, type UsageForecastParams } from "@/api";
import { keys } from "./cache";

export function useToolUsage(days: number, source: UsageSource = "tasks") {
  return useQuery({
    queryKey: ["tool-usage", days, source],
    queryFn: () => (source === "tasks" ? api.toolUsage(days) : api.toolUsage(days, source)),
    placeholderData: (previous) => previous,
  });
}

export function useHourActivity(days: number, source: UsageSource = "tasks") {
  return useQuery({ queryKey: ["hour-activity", days, source], queryFn: () => api.hourActivity(days, source), placeholderData: (previous) => previous });
}

export function useCostliestTasks(days: number, limit: number, enabled = true) {
  return useQuery({
    queryKey: ["costliest-tasks", days, limit],
    queryFn: () => api.costliestTasks(days, limit),
    placeholderData: (previous) => previous,
    enabled,
  });
}

export function useUsage(days: number, source: UsageSource = "tasks") {
  return useQuery({
    queryKey: keys.usage(days, source),
    queryFn: () => (source === "tasks" ? api.usage(days) : api.usage(days, source)),
    placeholderData: (previous) => previous,
  });
}

/** Saúde do projeto; a chave começa com `usage` para reler junto com o uso quando uma tarefa termina. */
export function useProjectHealth(projectId: string, days: number, cost: "equivalent" | "spent") {
  return useQuery({
    queryKey: ["usage", "health", projectId, days, cost],
    queryFn: () => api.projectHealth(projectId, days, cost),
    placeholderData: (previous) => previous,
  });
}

/** Projeção do uso; a chave começa com `usage` para reler junto com o uso quando uma tarefa termina. */
export function useUsageForecast(params: UsageForecastParams | null) {
  return useQuery({
    queryKey: ["usage", "forecast", params],
    queryFn: () => api.usageForecast(params!),
    enabled: params != null,
    placeholderData: (previous) => previous,
    staleTime: 60_000,
  });
}
