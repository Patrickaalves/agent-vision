import { toast } from "@ui-sdk/react/toast";
import { api, type PluginAction } from "@/api";
import { usePlugins } from "@/lib/plugins";

export function usePluginActions(location: PluginAction["location"], enabled: boolean, task?: string) {
  const { data } = usePlugins(enabled);
  const items = (data ?? []).flatMap((p) => p.status === "enabled" ? (p.actions ?? [])
    .filter((a) => a.location === location)
    .map((a) => ({ ...a, plugin: p.id, key: p.id + "/" + a.id, title: p.id + " · " + a.label })) : []);
  const run = (item: (typeof items)[number]) => {
    void api.pluginAction(item.plugin, item.id, task)
      .then((result) => toast.success(result.text || item.title))
      .catch((error: Error) => toast.error(error.message));
  };
  return { items, run };
}
