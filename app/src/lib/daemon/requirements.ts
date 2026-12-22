// Pré-requisitos de skills e workflows (ADR 0064): o daemon procura cada programa no PATH; nada é executado.
import { useQuery } from "@tanstack/react-query";
import { api } from "@/api";

/** Confere os programas de que as skills e os workflows precisam. Sem nenhum nome, não pergunta nada. */
export function useRequirements(skills: string[], workflows: string[], project: string | null) {
  const sorted = (list: string[]) => [...new Set(list)].sort();
  const body = { skills: sorted(skills), workflows: sorted(workflows), project };
  return useQuery({
    queryKey: ["requirements", body],
    queryFn: () => api.checkRequirements(body),
    enabled: body.skills.length + body.workflows.length > 0,
    staleTime: 60_000,
  });
}
