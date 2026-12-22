// Deploy e ambientes (ADR 0060): o que está no ar, a esteira, os logs e o Postman de um chamado.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type CaseService, type EnvironmentSettings, type LogQuery } from "@/api";
import { isRunningBuild } from "@/lib/environments";
import { useStartJob } from "@/lib/jobs";

const ENVIRONMENTS_KEY = ["environments"] as const;
const buildsKey = (id: string, index: number) => [...ENVIRONMENTS_KEY, id, index, "builds"] as const;
const versionsKey = (id: string, index: number) => [...ENVIRONMENTS_KEY, id, index, "versions"] as const;

export const useEnvironments = () => useQuery({ queryKey: [...ENVIRONMENTS_KEY, "settings"], queryFn: api.environments, retry: false });

export function useSaveEnvironments() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (settings: EnvironmentSettings) => api.saveEnvironments(settings),
    onSuccess: () => client.invalidateQueries({ queryKey: ENVIRONMENTS_KEY }),
  });
}

/** A esteira: relida de 15 em 15 s enquanto algo roda, e de minuto em minuto parada. */
export const useServiceBuilds = (id: string, index: number) => useQuery({
  queryKey: buildsKey(id, index),
  queryFn: () => api.serviceBuilds(id, index),
  retry: false,
  refetchInterval: (query) => [...query.state.data?.snapshots ?? [], ...query.state.data?.deploys ?? []].some(isRunningBuild) ? 15_000 : 60_000,
});

export const useServiceVersions = (id: string, index: number) =>
  useQuery({ queryKey: versionsKey(id, index), queryFn: () => api.serviceVersions(id, index, false), retry: false, refetchInterval: 120_000 });

export function useRefreshVersions(id: string, index: number) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => api.serviceVersions(id, index, true),
    onSuccess: (versions) => client.setQueryData(versionsKey(id, index), versions),
  });
}

/** Gera a snapshot ou, com `environment`, envia. O histórico do chamado muda junto. */
export function useRequestPipeline(id: string, index: number) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ service, environment }: { service: CaseService; environment: string | null }) =>
      environment === null ? api.requestSnapshot(id, index, service) : api.requestDeploy(id, index, service, environment),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["cases"] });
      // O GitHub leva uns segundos para listar a execução que acabou de receber.
      setTimeout(() => void client.invalidateQueries({ queryKey: buildsKey(id, index) }), 4_000);
    },
  });
}

export const useServiceLogs = (id: string, index: number) => useMutation({ mutationFn: (query: LogQuery) => api.serviceLogs(id, index, query) });

/** Os perfis que a CLI da AWS já tem, para escolher em vez de digitar. */
export const useAwsProfiles = (enabled: boolean) =>
  useQuery({ queryKey: [...ENVIRONMENTS_KEY, "aws-profiles"], queryFn: api.awsProfiles, enabled, retry: false, staleTime: 60_000 });

export const useLogGroups = (environment: string, enabled: boolean) =>
  useQuery({ queryKey: [...ENVIRONMENTS_KEY, "log-groups", environment], queryFn: () => api.logGroups(environment), enabled, retry: false, staleTime: 5 * 60_000 });

export const useCasePostman = (id: string, enabled: boolean) =>
  useQuery({ queryKey: [...ENVIRONMENTS_KEY, id, "postman"], queryFn: () => api.casePostman(id), enabled, retry: false });

export const useRunPostman = (id: string) => useStartJob((body: Parameters<typeof api.runPostman>[1]) => api.runPostman(id, body));

// ------------------------------------------------------------- sugestões do cadastro dos serviços

/** Os repositórios desta máquina e dos links do chamado, com as branches locais. */
export const useServiceRepos = (id: string) =>
  useQuery({ queryKey: [...ENVIRONMENTS_KEY, id, "repos"], queryFn: () => api.caseServiceSuggestions(id), retry: false, staleTime: 30_000 });

/** As branches do GitHub de um repositório sem projeto local. */
export const useRemoteBranches = (id: string, repo: string, enabled: boolean) =>
  useQuery({ queryKey: [...ENVIRONMENTS_KEY, id, "branches", repo], queryFn: () => api.caseServiceBranches(id, repo), enabled: enabled && repo.includes("/"), retry: false, staleTime: 60_000 });

/** As imagens do ArgoCD que parecem ser do repositório; só quando a pessoa pede (a lista do ArgoCD é pesada). */
export const useImageSuggestions = (id: string, repo: string, enabled: boolean) =>
  useQuery({ queryKey: [...ENVIRONMENTS_KEY, id, "images", repo], queryFn: () => api.caseServiceImages(id, repo), enabled: enabled && repo.includes("/"), retry: false, staleTime: 90_000 });

export const useAssistServices = () => useStartJob(api.assistCaseServices);
