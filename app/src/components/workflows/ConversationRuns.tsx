// As execuções que uma conversa pediu (ADR 0063), acima dela: a que está rodando ou esperando você aparece aberta, com
// os passos, a confirmação no lugar (Aprovar, Pedir ajuste com imagem, Rejeitar) e Parar; as que acabaram ficam numa
// linha, que abre o detalhe. O fim também volta à conversa como mensagem (o daemon entrega). A tarefa de cada passo
// abre pelo link do passo, com as ações da worktree (diff, publicar PR, trazer, descartar), sempre pelo seu clique.
import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { ChevronDownIcon, ChevronRightIcon, ExternalLinkIcon } from "lucide-react";
import type { WorkflowRunItem } from "@/api";
import { isActive, useWorkflowRuns } from "@/lib/daemon/workflows";
import { WorkflowRunDetail, WorkflowRunStatusBadge } from "./WorkflowRunDetail";

/** Quantas execuções da conversa aparecem; as outras ficam em Automações → Execuções. */
const SHOWN = 3;

export function ConversationRuns({ task }: { task: string }) {
  const { t } = useTranslation();
  const runs = useWorkflowRuns({ task, limit: SHOWN });
  const list = runs.data ?? [];
  if (list.length === 0) return null;
  return (
    <section aria-label={t("workflows.conversation.runs")} className="flex flex-col gap-2">
      {list.map((run) => <RunEntry key={run.id} run={run} />)}
    </section>
  );
}

function RunEntry({ run }: { run: WorkflowRunItem }) {
  const { t } = useTranslation();
  // Rodando ou esperando você: aberta. Acabada: fechada, abre no clique.
  const [open, setOpen] = useState<boolean | null>(null);
  const [shown, setShown] = useState(run.id);
  const expanded = open ?? isActive(run.status);
  const Chevron = expanded ? ChevronDownIcon : ChevronRightIcon;
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <button type="button" aria-expanded={expanded} onClick={() => setOpen(!expanded)}
          className="hover:text-fg text-muted-fg flex min-w-0 items-center gap-1">
          <Chevron aria-hidden className="size-3.5" />
          <span className="text-fg truncate font-medium">{t("workflows.conversation.run", { name: run.workflow })}</span>
        </button>
        <WorkflowRunStatusBadge status={run.status} />
        <Link to="/automations/runs" search={{ run: run.id }} className="text-muted-fg hover:text-fg ms-auto inline-flex items-center gap-1"
          aria-label={t("workflows.conversation.openRun", { name: run.workflow })}>
          <ExternalLinkIcon aria-hidden className="size-3.5" />
        </Link>
      </div>
      {expanded && <WorkflowRunDetail key={shown} id={shown} onOpen={setShown} />}
    </div>
  );
}
