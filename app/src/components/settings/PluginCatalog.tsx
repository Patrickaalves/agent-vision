import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { api, type PluginInfo } from "@/api";
import { ActionButton } from "@/components/ActionButton";
import { useInstallError } from "@/lib/plugins";

/**
 * O catálogo oficial; instalar é a ação `plugins.install` (`PluginAdminActionHost`), que não liga o plugin. Nas
 * Configurações fica num `<details>` (carregado ao abrir); na tela Apps (`embedded`), aberto, e o plugin já instalado
 * mostra o estado e a ação de aprovar e ligar (`plugins.approve`), o mesmo fluxo do painel de plugins.
 */
export function PluginCatalog({ installed, embedded = false }: { installed: PluginInfo[]; embedded?: boolean }) {
  const [open, setOpen] = useState(false);
  const { t } = useTranslation();
  const catalog = useQuery({
    queryKey: ["official-plugins"], queryFn: api.pluginCatalog, enabled: embedded || open, retry: false,
  });
  const installError = useInstallError();
  const body = <>
    {catalog.isPending && <p role="status">{t("plugins.loading")}</p>}
    {(catalog.error || installError) && <p role="alert" className="text-failed">{(catalog.error ?? installError)?.message}</p>}
    {catalog.data && <p className="mt-2 text-muted-fg">{t(catalog.data.plugins.length ? "plugins.catalogHelp" : "plugins.noOfficial")}</p>}
    <ul aria-label={embedded ? t("plugins.official") : undefined} className="divide-y divide-line">
      {catalog.data?.plugins.map((entry) => {
        const plugin = installed.find((p) => p.id === entry.id);
        return <li key={entry.id} aria-label={embedded ? entry.name : undefined} className="flex items-center gap-3 py-3">
          <div className="min-w-0 flex-1">
            <p className="font-medium">{entry.name} · {entry.version} · {entry.runtime}</p>
            <p className="text-muted-fg">{entry.description}</p>
          </div>
          {!plugin ?
            <ActionButton id="plugins.install" target={{ kind: "official-plugin", entry }} noIcon /> :
            embedded ?
              <span className="flex shrink-0 items-center gap-2">
                <span className="text-muted-fg">{t(`plugins.status.${plugin.status}`)}</span>
                {plugin.manifest && plugin.status !== "enabled" && <ActionButton id="plugins.approve" target={{ kind: "plugin", plugin }} />}
              </span> :
              <span className="text-muted-fg">{t("plugins.installed")}</span>}
        </li>;
      })}
    </ul>
  </>;
  if (embedded) return <div className="text-sm">{body}</div>;
  return <details className="rounded-md border border-line p-3 text-sm" onToggle={(e) => setOpen(e.currentTarget.open)}>
    <summary className="cursor-pointer font-medium">{t("plugins.official")}</summary>
    {body}
  </details>;
}
