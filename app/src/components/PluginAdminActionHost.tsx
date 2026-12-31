import { useState } from "react";
import { ApprovalDialog } from "@/components/settings/PluginsPanel";
import { useBusyKeys, useTargetHandler } from "@/lib/action-host";
import { pluginOf } from "@/lib/actions/plugins";
import { useDisablePlugin, useEnablePlugin, usePlugins, useRestartPlugin } from "@/lib/plugins";

/**
 * Quem executa as ações de plugin instalado (`lib/actions/plugins.ts`), montado uma vez no shell e dono da aprovação das
 * permissões. A recusa do daemon fica no cartão do plugin (`usePluginOpError`), não num aviso solto.
 */
export function PluginAdminActionHost() {
  const enable = useEnablePlugin();
  const disable = useDisablePlugin();
  const restart = useRestartPlugin();
  const { busy, track } = useBusyKeys();
  // Só o id: o diálogo lê o plugin da lista, que é relida depois de uma recusa (manifesto mudou no disco).
  const [approvingId, setApprovingId] = useState<string>();
  const plugins = usePlugins(approvingId != null);
  const approving = approvingId == null ? undefined : plugins.data?.find((p) => p.id === approvingId);
  const quiet = () => undefined;

  // O que já vem com o app não tem o que aprovar: é código dele.
  useTargetHandler("plugins.approve", pluginOf, ({ plugin }) => {
    if (!plugin.embedded || !plugin.manifest) return setApprovingId(plugin.id);
    enable.mutateAsync({ id: plugin.id, manifest: plugin.manifest }).catch(quiet);
  });
  useTargetHandler("plugins.restart", pluginOf, ({ plugin }) =>
    track(`restart:${plugin.id}`, () => restart.mutateAsync(plugin.id)).catch(quiet),
  ({ plugin }) => !busy.has(`restart:${plugin.id}`));
  useTargetHandler("plugins.disable", pluginOf, ({ plugin }) =>
    track(`disable:${plugin.id}`, () => disable.mutateAsync(plugin.id)).catch(quiet),
  ({ plugin }) => !busy.has(`disable:${plugin.id}`));

  return approving && <ApprovalDialog key={approving.id} plugin={approving} onClose={() => setApprovingId(undefined)} />;
}
