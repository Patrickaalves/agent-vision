// Pré-requisitos (ADR 0060): o que skills e workflows precisam na máquina, o que falta e como instalar.
// A instrução é texto do autor, para copiar: o app nunca a roda.
import { useTranslation } from "react-i18next";
import { CheckIcon, ExternalLinkIcon, RefreshCwIcon, TriangleAlertIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import type { NeededBy, ProgramStatus } from "@/api";
import { CopyButton } from "@/components/CopyButton";
import { useRequirements } from "@/lib/daemon/requirements";
import { externalHttpsUrl, openExternal } from "@/lib/links";

type Props = { skills?: string[]; workflows?: string[]; project?: string | null; className?: string };

/** Mostra só o que falta; com tudo instalado, uma linha discreta. */
export function Requirements({ skills = [], workflows = [], project = null, className }: Props) {
  const { t } = useTranslation();
  const query = useRequirements(skills, workflows, project);
  if (!query.data && !query.isError) return null;
  if (query.isError) return <p role="status" className="text-muted-fg text-xs">{t("req.error", { error: query.error.message })}</p>;
  const { programs, problems } = query.data!;
  const missing = programs.filter((p) => !p.found);
  if (programs.length === 0 && problems.length === 0) return null;
  return (
    <section aria-label={t("req.title")} className={className ?? "flex flex-col gap-2"}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold">{t("req.title")}</h3>
        {missing.length === 0
          ? <span className="text-completed flex items-center gap-1 text-xs"><CheckIcon aria-hidden className="size-3.5" />{t("req.allFound", { list: programs.map((p) => p.program).join(", ") })}</span>
          : <span className="text-waiting flex items-center gap-1 text-xs"><TriangleAlertIcon aria-hidden className="size-3.5" />{t("req.missing", { count: missing.length })}</span>}
        <Button className="text-muted-fg ms-auto h-auto px-2 py-0.5 text-xs" disabled={query.isFetching} onClick={() => void query.refetch()}>
          <RefreshCwIcon aria-hidden className="size-3" /> {t("req.recheck")}
        </Button>
      </div>
      {missing.length > 0 && (
        <ul className="border-line divide-line divide-y rounded-lg border">
          {missing.map((program) => <Missing key={program.program} program={program} />)}
        </ul>
      )}
      {problems.map((problem) => <p key={problem} className="text-failed text-xs break-words">{problem}</p>)}
    </section>
  );
}

function Missing({ program }: { program: ProgramStatus }) {
  const { t } = useTranslation();
  const who = (n: NeededBy) => t(n.kind === "skill" ? "req.bySkill" : "req.byWorkflow", { name: n.name });
  return (
    <li className="flex flex-col gap-1.5 px-3 py-2 text-sm">
      <div className="flex flex-wrap items-baseline gap-2">
        <code className="font-semibold">{program.program}</code>
        <span className="text-waiting text-xs">{t("req.notFound")}</span>
        <span className="text-muted-fg text-xs">{program.needed_by.map(who).join(" · ")}</span>
      </div>
      {program.why.length > 0 && <p className="text-muted-fg text-xs">{program.why.join(" ")}</p>}
      {program.install ? (
        <div className="flex flex-col gap-1">
          <span className="text-muted-fg text-xs">{t("req.howTo")}</span>
          <div className="bg-muted flex items-start gap-2 rounded-md px-2 py-1">
            <pre className="min-w-0 flex-1 overflow-x-auto text-xs whitespace-pre-wrap">{program.install}</pre>
            <CopyButton text={program.install} label={t("req.copy", { program: program.program })} />
          </div>
          <span className="text-muted-fg text-xs">{t("req.authorText")}</span>
        </div>
      ) : <p className="text-muted-fg text-xs">{t("req.noInstall")}</p>}
      {program.docs && externalHttpsUrl(program.docs) && (
        <button type="button" className="text-primary flex items-center gap-1 self-start text-xs underline" onClick={() => void openExternal(program.docs!)}>
          <ExternalLinkIcon aria-hidden className="size-3" /> {t("req.docs")}
        </button>
      )}
    </li>
  );
}
