// Loja de apps (tela Apps). O daemon não avisa pelo barramento quando uma fonte muda: o catálogo é relido ao abrir a
// tela, pelo botão Recarregar e depois de cada instalação, remoção ou mudança de fonte. O andamento da instalação vem
// do job (`apps.install`), que o WebSocket atualiza no cache dos jobs.
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { api, type AppInstallRequest, type AppPlanRequest, type PackageInput, type SourceInput } from "@/api";
import { trackStartedJob } from "@/lib/jobs";

export const APPS_KEY = ["apps"] as const;
const CATALOG_KEY = [...APPS_KEY, "catalog"] as const;
const INSTALLED_KEY = [...APPS_KEY, "installed"] as const;
const SOURCES_KEY = [...APPS_KEY, "sources"] as const;

/** O `kind` do job da instalação. */
export const APP_INSTALL_JOB = "apps.install";

/** Relê tudo da loja e o que uma instalação ou remoção cria ou apaga (presets, modelos, conexões, skills). */
export function invalidateApps(qc: QueryClient) {
  for (const key of [APPS_KEY, ["presets"], ["templates"], ["connections"], ["skills"]]) void qc.invalidateQueries({ queryKey: key });
}

/** O catálogo de todas as fontes; busca e filtros são feitos na tela, sobre a lista inteira. */
export function useAppCatalog() {
  return useQuery({ queryKey: CATALOG_KEY, queryFn: () => api.appCatalog(), retry: false });
}

/** Pergunta às fontes de novo, mesmo dentro do prazo do cache do daemon. */
export function useRefreshAppCatalog() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.appCatalog({ refresh: true }),
    onSuccess: (catalog) => qc.setQueryData(CATALOG_KEY, catalog),
  });
}

export function useAppDetail(source: string, app: string, version?: string) {
  return useQuery({
    queryKey: [...APPS_KEY, "detail", source, app, version ?? ""],
    queryFn: () => api.appDetail(source, app, version),
    retry: false,
  });
}

export function useInstalledApps() {
  return useQuery({ queryKey: INSTALLED_KEY, queryFn: api.installedApps, retry: false });
}

export function useAppSources() {
  return useQuery({ queryKey: SOURCES_KEY, queryFn: api.appSources, retry: false });
}

/** O plano: o que vem, o que pede e o `plan_hash` que a instalação exige. */
export function useAppPlan() {
  return useMutation({ mutationFn: (input: AppPlanRequest) => api.appPlan(input) });
}

/** Abre o job da instalação e o põe no cache dos jobs, de onde a tela lê o andamento. */
export function useInstallApp() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: AppInstallRequest) => api.installApp(input),
    onSuccess: (job) => trackStartedJob(qc, job),
  });
}

export function useRemoveApp() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (id: string) => api.removeApp(id), onSettled: () => invalidateApps(qc) });
}

export function useAddAppSource() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: SourceInput) => api.addAppSource(input),
    onSuccess: () => void qc.invalidateQueries({ queryKey: APPS_KEY }),
  });
}

export function useRemoveAppSource() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (name: string) => api.removeAppSource(name),
    onSettled: () => void qc.invalidateQueries({ queryKey: APPS_KEY }),
  });
}

export function useSetAppSourceTrusted() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ name, trusted }: { name: string; trusted: boolean }) => api.setAppSourceTrusted(name, trusted),
    onSettled: () => void qc.invalidateQueries({ queryKey: APPS_KEY }),
  });
}

/** As telas dos apps instalados (`#/app-screens`). Relidas com o resto da loja depois de instalar ou remover. */
export function useAppScreens() {
  return useQuery({ queryKey: [...APPS_KEY, "screens"], queryFn: api.appScreens, retry: false });
}

/** Uma tela aberta: o daemon a confere de novo a cada leitura. */
export function useAppScreen(source: string, app: string, screen: string) {
  return useQuery({ queryKey: [...APPS_KEY, "screen", source, app, screen], queryFn: () => api.appScreen(source, app, screen), retry: false });
}

/** Confere uma tela sem gravar (a prévia de Publicar). */
export function usePreviewAppScreen() {
  return useMutation({ mutationFn: (input: { text: string; hosts?: string[]; items?: string[] }) => api.previewAppScreen(input) });
}

/** Confere um `app.yaml` sem gravar. */
export function useValidateAppManifest() {
  return useMutation({ mutationFn: (text: string) => api.validateAppManifest(text) });
}

/** Empacota um app na loja local. */
export function usePackageApp() {
  return useMutation({ mutationFn: (input: PackageInput) => api.packageApp(input) });
}

/** Relê só uma fonte, mesmo dentro do prazo do cache; depois relê o catálogo inteiro (que sai do cache do daemon). */
export function useRefreshAppSource() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (name: string) => api.appCatalog({ source: name, refresh: true }),
    onSettled: () => void qc.invalidateQueries({ queryKey: CATALOG_KEY }),
  });
}
