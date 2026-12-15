import { useTranslation } from "react-i18next";
import type { DiffLine } from "@/lib/approval-diff";
import { autonomyRaised } from "@/lib/approval-diff";
import { cx } from "@/lib/cx";

/**
 * O que mudou desde a última versão aprovada, linha a linha: `+` passa a ter, `−` deixa de ter, `~` muda. Subir a
 * autonomia máxima fica em destaque. Sem nada declarado de diferente, diz que a mudança é em outra parte do arquivo.
 */
export function ApprovalDiff({ lines }: { lines: readonly DiffLine[] }) {
  const { t } = useTranslation();
  if (lines.length === 0) return <p className="text-muted-fg text-xs">{t("approvals.diff.same")}</p>;
  const autonomy = (value: string | null | undefined) => (value ? t(`task.autonomy.${value}`) : t("approvals.summary.none"));
  const text = (line: DiffLine): string => {
    switch (line.what) {
      case "step":
        if (line.sign === "~") {
          return t("approvals.diff.stepChanged", {
            name: line.step.name,
            before: [line.before.cli, autonomy(line.before.autonomy)].filter(Boolean).join(" · "),
            after: [line.step.cli, autonomy(line.step.autonomy)].filter(Boolean).join(" · "),
          });
        }
        return t(line.sign === "+" ? "approvals.diff.stepAdded" : "approvals.diff.stepRemoved", {
          name: line.step.name,
          detail: [line.step.cli, autonomy(line.step.autonomy)].filter(Boolean).join(" · "),
        });
      case "autonomy":
        return t("approvals.diff.autonomy", { before: autonomy(line.before), after: autonomy(line.after) });
      default:
        return t(`approvals.diff.${line.what}${line.sign === "+" ? "Added" : "Removed"}`, { value: line.value });
    }
  };
  return (
    <ul aria-label={t("approvals.diff.title")} className="flex flex-col gap-0.5 text-xs">
      {lines.map((line, index) => {
        const raised = autonomyRaised(line);
        return (
          <li key={index} className={cx("flex items-baseline gap-2", raised && "text-cancelled font-medium")}>
            <span aria-hidden className="text-muted-fg w-3 shrink-0 text-center font-mono">{line.sign === "-" ? "−" : line.sign}</span>
            <span className="break-words">{text(line)}</span>
          </li>
        );
      })}
    </ul>
  );
}
