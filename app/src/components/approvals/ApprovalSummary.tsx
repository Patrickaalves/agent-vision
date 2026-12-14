import { useTranslation } from "react-i18next";
import type { ApprovalSummary as Summary } from "@/api";

/**
 * O que o conteúdo pede, como o daemon resumiu (passos, CLIs, autonomia máxima, escritas e segredos pelo nome). `clis`
 * e `max_autonomy` já vêm calculados: a tela só mostra.
 */
export function ApprovalSummary({ summary }: { summary: Summary }) {
  const { t } = useTranslation();
  const empty = summary.steps.length === 0 && summary.writes.length === 0 && summary.secrets.length === 0;
  if (empty) return <p className="text-muted-fg text-sm">{t("approvals.summary.empty")}</p>;
  const none = <span className="text-muted-fg">{t("approvals.summary.none")}</span>;
  const list = (items: readonly string[]) => (items.length === 0 ? none : items.join(", "));
  return (
    <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[max-content_1fr]">
      <dt className="text-muted-fg">{t("approvals.summary.steps")}</dt>
      <dd>
        {summary.steps.length === 0 ? none : (
          <ol aria-label={t("approvals.summary.steps")} className="flex flex-col gap-0.5">
            {summary.steps.map((step, index) => (
              <li key={`${index}:${step.name}`} className="flex flex-wrap items-baseline gap-x-2">
                <span>{step.name}</span>
                {step.cli && <span className="text-muted-fg text-xs">{step.cli}</span>}
                {step.autonomy && <span className="text-muted-fg text-xs">{t(`task.autonomy.${step.autonomy}`)}</span>}
              </li>
            ))}
          </ol>
        )}
      </dd>
      <dt className="text-muted-fg">{t("approvals.summary.clis")}</dt>
      <dd>{list(summary.clis)}</dd>
      <dt className="text-muted-fg">{t("approvals.summary.maxAutonomy")}</dt>
      <dd className={summary.max_autonomy === "full" || summary.max_autonomy === "ask" ? "text-cancelled font-medium" : undefined}>
        {summary.max_autonomy ? t(`task.autonomy.${summary.max_autonomy}`) : none}
      </dd>
      <dt className="text-muted-fg">{t("approvals.summary.writes")}</dt>
      <dd className="break-words">{list(summary.writes)}</dd>
      <dt className="text-muted-fg">{t("approvals.summary.secrets")}</dt>
      <dd className="break-words">{list(summary.secrets)}</dd>
    </dl>
  );
}
