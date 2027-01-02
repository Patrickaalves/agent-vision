import { useTranslation } from "react-i18next";
import { useNow } from "@/hooks/use-now";
import { span } from "@/lib/format";
import { quietMinutes, type AgentPlan } from "@/lib/plan";

/** O aviso de que o agent trabalha sem marcar o plano há um tempo: o que a faixa mostra pode estar atrasado. */
export function PlanQuiet({ plan }: { plan: AgentPlan }) {
  const { t } = useTranslation();
  const minutes = quietMinutes(plan, useNow(60_000));
  if (minutes == null) return null;
  // Na faixa estreita, desce para a linha de baixo, alinhado ao título.
  return (
    <span data-plan-quiet="" className="text-muted-fg order-last basis-full ps-8.5 pe-3 pb-2 text-xs @md:order-none @md:shrink-0 @md:basis-auto @md:ps-0 @md:pb-0">
      {t("plan.quiet", { time: span(minutes * 60) })}
    </span>
  );
}
