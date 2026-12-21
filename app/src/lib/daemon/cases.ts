// Chamados por etapas (ADR 0055). O quadro inteiro vem numa consulta: o daemon já confere os arquivos de cada pasta.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type CaseBoard, type CaseChatInput, type CaseEdit, type CaseImport, type CaseInput, type CaseRunInput, type CaseService, type CaseSettings, type CaseView } from "@/api";

const CASES_KEY = ["cases"] as const;
const BOARD = [...CASES_KEY, "board"] as const;
/** Um agent pode gravar o arquivo que cumpre um passo a qualquer momento. */
const POLL_MS = 15_000;

export const useCases = (enabled = true) =>
  useQuery({ queryKey: BOARD, queryFn: () => api.cases(), enabled, retry: false, refetchInterval: POLL_MS });

export const useCaseFiles = (id: string, enabled: boolean) =>
  useQuery({ queryKey: [...CASES_KEY, id, "files"], queryFn: () => api.caseFiles(id), enabled, retry: false, refetchInterval: POLL_MS });

export const useCaseCandidates = (enabled: boolean) =>
  useQuery({ queryKey: [...CASES_KEY, "candidates"], queryFn: () => api.caseCandidates(), enabled, retry: false, gcTime: 0 });

/** O que a etapa recebe das anteriores. Sem cache: uma conversa pode ter acabado agora. */
export const useCaseContext = (id: string, stage: string) =>
  useQuery({ queryKey: [...CASES_KEY, id, "context", stage], queryFn: () => api.caseContext(id, stage), retry: false, gcTime: 0, staleTime: Infinity });

/** As mutações devolvem o chamado pronto: ele entra no cache e o quadro é relido em seguida. */
function useCaseMutation<V, R>(mutationFn: (input: V) => Promise<R>, changed?: (result: R) => CaseView) {
  const client = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: (result) => {
      const view = changed?.(result);
      if (view) {
        client.setQueryData<CaseBoard>(BOARD, (board) =>
          board && { ...board, cases: board.cases.map((item) => item.id === view.id ? view : item) });
      }
      return client.invalidateQueries({ queryKey: CASES_KEY });
    },
  });
}

const self = (view: CaseView) => view;

export const useCreateCase = () => useCaseMutation((input: CaseInput) => api.createCase(input));
export const useImportCases = () => useCaseMutation((imports: CaseImport[]) => api.importCases(imports));
export const useSaveCaseSettings = () => useCaseMutation((settings: CaseSettings) => api.saveCaseSettings(settings));
export const useDeleteCase = () => useCaseMutation((id: string) => api.deleteCase(id));
export const useEditCase = () => useCaseMutation(({ id, edit }: { id: string; edit: CaseEdit }) => api.editCase(id, edit), self);
export const useMoveCase = () =>
  useCaseMutation(({ id, stage, confirm }: { id: string; stage: string; confirm: boolean }) => api.moveCase(id, stage, confirm), self);
export const useCheckCaseStep = () =>
  useCaseMutation(({ id, stage, step, done }: { id: string; stage: string; step: string; done: boolean }) => api.checkCaseStep(id, stage, step, done), self);
export const useOpenCaseChat = () => useCaseMutation(({ id, input }: { id: string; input: CaseChatInput }) => api.openCaseChat(id, input));
export const useAddCaseRun = () => useCaseMutation(({ id, run }: { id: string; run: CaseRunInput }) => api.addCaseRun(id, run), self);
export const useRememberCase = () => useCaseMutation((id: string) => api.rememberCase(id), self);
export const useSetCaseServices = () => useCaseMutation(({ id, services }: { id: string; services: CaseService[] }) => api.setCaseServices(id, services), self);
