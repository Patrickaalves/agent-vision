// Os arquivos do projeto são de um plugin da Loja, e não do app. Aqui fica só o caminho até ele.
import { useNavigate } from "@tanstack/react-router";
import type { PluginInfo } from "@/api";
import { openMcpAppInSidePanel } from "@/lib/mcp-apps";
import { usePlugins } from "@/lib/plugins";

/** O plugin ligado que tem uma árvore de arquivos: uma janela e a permissão de criar e renomear (`files:write`). */
export const fileBrowser = (plugins: PluginInfo[] | undefined) => plugins?.find((plugin) =>
  plugin.status === "enabled" && plugin.approved?.scopes.includes("files:write")
  && plugin.actions?.some((action) => action.location === "screen" && action.window));

/** Abre os arquivos do projeto no plugin que os mostra. Sem nenhum ligado, abre os plugins da Loja. */
export function useOpenFileBrowser() {
  const navigate = useNavigate();
  const plugin = fileBrowser(usePlugins().data);
  return {
    available: !!plugin,
    open: () => plugin ? openMcpAppInSidePanel(plugin.id) : void navigate({ to: "/store", search: { type: "plugin" } }),
  };
}
