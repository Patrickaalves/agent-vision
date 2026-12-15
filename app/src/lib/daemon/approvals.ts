// Aprovação por conteúdo (tela Aprovações). O daemon não avisa pelo barramento quando um pedido novo chega (ele nasce
// do portão, na hora de executar ou instalar): a lista é relida de tempos em tempos e depois de cada decisão.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type Approval, type ApprovalPolicy } from "@/api";

const APPROVALS_KEY = ["approvals"] as const;
const policyKey = (project: string) => ["approvals", "policy", project] as const;

/** De quanto em quanto tempo a lista é relida. */
const APPROVALS_POLL_MS = 15_000;

/** Pendentes e aprovadas (as revogadas não vêm), as mais recentes primeiro. */
export function useApprovals() {
  return useQuery({ queryKey: APPROVALS_KEY, queryFn: api.approvals, retry: false, refetchInterval: APPROVALS_POLL_MS });
}

/** Aprova o conteúdo que a tela mostrou. Se ele mudou (`409`), a lista é relida para mostrar o de agora. */
export function useApprove() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (approval: Approval) => api.approve(approval),
    onSettled: () => void qc.invalidateQueries({ queryKey: APPROVALS_KEY }),
  });
}

/** Revoga uma aprovação (ou descarta um pedido): o mesmo conteúdo volta a pedir aprovação. */
export function useRevokeApproval() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.revokeApproval(id),
    onSettled: () => void qc.invalidateQueries({ queryKey: APPROVALS_KEY }),
  });
}

export function useApprovalPolicy(project: string) {
  return useQuery({ queryKey: policyKey(project), queryFn: () => api.approvalPolicy(project).then((r) => r.policy), retry: false });
}

export function useSetApprovalPolicy() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ project, policy }: { project: string; policy: ApprovalPolicy }) => api.setApprovalPolicy(project, policy),
    onSuccess: (result, { project }) => qc.setQueryData(policyKey(project), result.policy),
  });
}
