import { useTranslation } from "react-i18next";
import type { WorkflowDiagnostic } from "@/api";

/** Os problemas que impedem de rodar, com a linha e a coluna (os três primeiros). */
export function Problems({ errors }: { errors: readonly WorkflowDiagnostic[] }) {
  const { t } = useTranslation();
  if (errors.length === 0) return null;
  return (
    <ul aria-label={t("workflows.errors")} className="text-failed flex flex-col gap-0.5 text-xs">
      {errors.slice(0, 3).map((d, i) => (
        <li key={i}>
          {d.line > 0 && <span className="tabular-nums">{t("workflows.errorLine", { line: d.line, col: d.col })} </span>}
          {d.message}
          {d.fix && <span className="text-muted-fg"> {d.fix}</span>}
        </li>
      ))}
      {errors.length > 3 && <li className="text-muted-fg">{t("workflows.moreErrors", { count: errors.length - 3 })}</li>}
    </ul>
  );
}
