import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogTitle } from "@ui-sdk/react/dialog";
import type { PluginPanelData } from "@/api";
import { toast } from "@ui-sdk/react/toast";
import { api, type PluginAction } from "@/api";
import { usePlugins } from "@/lib/plugins";

export function usePluginActions(location: PluginAction["location"], enabled: boolean, task?: string) {
  const { t } = useTranslation();
  const [panel, setPanel] = useState<{ title: string; data: PluginPanelData }>();
  const { data } = usePlugins(enabled);
  const items = (data ?? []).flatMap((p) => p.status === "enabled" ? (p.actions ?? [])
    .filter((a) => a.location === location || (location === "palette" && a.location === "screen"))
    .map((a) => ({ ...a, plugin: p.id, key: p.id + "/" + a.id, title: p.id + " · " + a.label })) : []);
  const run = (item: (typeof items)[number]) => {
    void api.pluginAction(item.plugin, item.id, task)
      .then((result) => setPanel({ title: item.title, data: result }))
      .catch((error: Error) => toast.error(error.message));
  };
  const dialog = panel && (
    <Dialog open onOpenChange={(open) => { if (!open) setPanel(undefined); }}>
      <DialogBackdrop />
      <DialogContent className="modal-md max-h-[80dvh] overflow-auto">
        <DialogTitle>{panel.title}</DialogTitle>
        <PluginPanel data={panel.data} />
        <DialogClose>{t("shortcuts.close")}</DialogClose>
      </DialogContent>
    </Dialog>
  );
  return { items, run, dialog };
}

export function PluginPanel({ data }: { data: PluginPanelData }) {
  return (
    <div className="space-y-3 text-sm wrap-anywhere">
      <p className="whitespace-pre-wrap">{data.text}</p>
      <dl className="divide-line divide-y">
        {Object.entries(data.fields).map(([key, value]) => (
          <div className="grid grid-cols-2 gap-3 py-2" key={key}>
            <dt className="text-muted-fg">{key}</dt><dd>{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
