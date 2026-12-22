// Os passos de um workflow com a CLI e a autonomia de cada um, como o daemon resumiu: a pessoa vê o que vai rodar antes
// de clicar em Rodar. Autonomia total (e «Perguntar») fica destacada.
import { useTranslation } from "react-i18next";
import { TriangleAlertIcon } from "lucide-react";
import { AGENT_LABEL, isAgentKind, type ApprovalSummary } from "@/api";
import { cx } from "@/lib/cx";

const CHIP = "border-line inline-flex items-center gap-1 rounded-pill border px-2 text-xs whitespace-nowrap";

export function WorkflowSteps({ summary, label, className }: { summary: ApprovalSummary; label: string; className?: string }) {
  const { t } = useTranslation();
  if (summary.steps.length === 0) return null;
  return (
    <ol aria-label={label} className={cx("flex flex-col gap-1", className)}>
      {summary.steps.map((step, index) => {
        const strong = step.autonomy === "full" || step.autonomy === "ask";
        return (
          <li key={`${index}:${step.name}`} className="border-line flex flex-wrap items-center gap-2 rounded-md border px-2 py-1 text-sm">
            <span className="text-muted-fg w-4 text-xs tabular-nums">{index + 1}</span>
            <span className="min-w-0 flex-1 truncate font-medium">{step.name}</span>
            {step.cli && <span className={CHIP}>{isAgentKind(step.cli) ? AGENT_LABEL[step.cli] : step.cli}</span>}
            {step.autonomy
              ? (
                <span className={cx(CHIP, strong && "border-cancelled text-cancelled font-medium")}>
                  {strong && <TriangleAlertIcon aria-hidden className="size-3" />}
                  {t(`task.autonomy.${step.autonomy}`)}
                </span>
              )
              : <span className={cx(CHIP, "text-muted-fg")}>{t("workflows.steps.noAgent")}</span>}
          </li>
        );
      })}
    </ol>
  );
}
