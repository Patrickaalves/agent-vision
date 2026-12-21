import { Button } from "@ui-sdk/react/button";
import { PlugIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

import { runAction } from "@/lib/actions";
import { bridgeName, bridgesOff } from "@/lib/bridges";
import { useSystem } from "@/lib/daemon";

/**
 * Aviso de integração desligada por falta do plugin oficial (ponte, ADR 0062), com o atalho para os plugins. Some
 * quando o plugin está aprovado e no Windows, onde as integrações são nativas.
 */
export function BridgeNotice({ ids }: { ids: readonly string[] }) {
  const { t } = useTranslation();
  const off = bridgesOff(useSystem(true).data?.bridges, ids);
  if (off.length === 0) return null;
  return (
    <div role="note" className="border-line bg-muted flex flex-col gap-2 rounded-md border p-3 text-sm">
      {off.map((id) => (
        <p key={id} className="flex items-start gap-1.5">
          <PlugIcon aria-hidden className="text-primary mt-0.5 size-3.5 shrink-0" />
          <span>{t("bridges.off", { name: bridgeName(id), id })}</span>
        </p>
      ))}
      <div>
        <Button className="h-auto px-2 py-1 text-xs" onClick={() => runAction("app.settings", { tab: "plugins" })}>
          {t("bridges.open")}
        </Button>
      </div>
    </div>
  );
}
