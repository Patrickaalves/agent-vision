import { PowerIcon, PowerOffIcon, RotateCwIcon } from "lucide-react";
import type { PluginInfo } from "@/api";
import { resourceAction, targetReader } from "./resource";

/**
 * As operações de um plugin instalado, declaradas uma vez. Instalar é da loja (`lib/actions/packages.ts`). Os ids
 * começam por `plugins.`: `plugin.` é dos itens que os próprios plugins contribuem. O alvo é só dado; quem executa
 * é o `PluginAdminActionHost`, dono da aprovação das permissões. Os erros do daemon continuam no cartão, que os lê
 * do cache de mutações (`lib/plugins.ts`).
 */
export type PluginTarget = { kind: "plugin"; plugin: PluginInfo };

export const pluginOf = targetReader<PluginTarget>("plugin", "plugin");
const plugin = resourceAction("plugin", pluginOf);
// Sem manifesto (inválido), não há o que ligar, reiniciar ou desligar.
const manifest = (rule: (p: PluginInfo) => boolean) => ({ plugin: p }: PluginTarget) => !!p.manifest && rule(p);

export const PLUGIN_ACTIONS = [
  plugin("plugins.approve", "plugins.enable", PowerIcon, [0, 0], {
    rule: manifest((p) => p.status !== "enabled"),
    titleFor: (ctx) => pluginOf(ctx)?.plugin.status === "needs_approval" ? "plugins.review" : "plugins.enable",
  }),
  plugin("plugins.restart", "plugins.restart", RotateCwIcon, [0, 1], { rule: manifest((p) => p.status === "enabled") }),
  plugin("plugins.disable", "plugins.disable", PowerOffIcon, [1, 0], {
    rule: manifest((p) => p.status === "enabled" || p.status === "needs_approval"),
  }),
];
