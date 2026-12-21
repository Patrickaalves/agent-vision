import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckIcon, FolderOpenIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import { api, type LocalHubSettings } from "@/api";
import { PanelBlock } from "@/components/settings/PanelBlock";
import { canPickDirectory, pickDirectory } from "@/lib/projects";
import { BridgeNotice } from "@/components/BridgeNotice";

const KEY = ["local-hub"] as const;

/** O Local Hub (`crates/core/src/local_hub.rs`). Fica no daemon, que confere a pasta: rascunho com Salvar próprio. */
export function LocalHubPanel() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const status = useQuery({ queryKey: KEY, queryFn: api.localHub, retry: false });
  const [draft, setDraft] = useState<LocalHubSettings | null>(null);
  const [pickError, setPickError] = useState<string>();
  const save = useMutation({
    mutationFn: api.saveLocalHub,
    onSuccess: (saved) => {
      qc.setQueryData(KEY, saved);
      setDraft(null);
      void qc.invalidateQueries({ queryKey: ["service-suggestions"] });
    },
  });
  const saved = status.data?.settings;
  const value = draft ?? saved;
  if (!value) {
    return status.isError
      ? <p role="alert" className="text-failed text-sm">{status.error.message}</p>
      : <p role="status" className="text-muted-fg text-sm">{t("localHub.loading")}</p>;
  }
  const detected = status.data?.detected ?? "";
  const patch = (change: Partial<LocalHubSettings>) => {
    save.reset();
    setPickError(undefined);
    setDraft({ ...value, ...change });
  };
  const browse = async () => {
    try {
      const dir = await pickDirectory(t("localHub.dir"));
      if (dir) patch({ dir });
    } catch (e) {
      setPickError(e instanceof Error ? e.message : String(e));
    }
  };
  const dirty = draft !== null && JSON.stringify(draft) !== JSON.stringify(saved);
  const error = save.error?.message ?? pickError ?? (draft ? undefined : status.data?.error);
  const fronts = status.data?.fronts ?? [];
  return (
    <PanelBlock id="settings-local-hub" title={t("localHub.title")} description={t("localHub.description")}>
      <BridgeNotice ids={["local-hub"]} />
      <Field className="flex items-center justify-between gap-4">
        <FieldLabel>{t("localHub.enabled")}</FieldLabel>
        {/* Ao ligar sem pasta, entra a do hub que já está entre os projetos. */}
        <Switch checked={value.enabled} onCheckedChange={(enabled) => patch({ enabled, dir: value.dir || detected })}>
          <SwitchThumb />
        </Switch>
      </Field>
      {value.enabled && (
        <>
          <Field className="flex flex-col gap-1">
            <FieldLabel>{t("localHub.dir")}</FieldLabel>
            <div className="flex gap-2">
              <Input value={value.dir} onValueChange={(dir) => patch({ dir })} spellCheck={false} className="min-w-0 flex-1 font-mono text-xs" />
              {canPickDirectory() && (
                <Button onClick={() => void browse()} className="shrink-0"><FolderOpenIcon aria-hidden /> {t("projects.browse")}</Button>
              )}
            </div>
            <FieldDescription>{t("localHub.dirHint")}</FieldDescription>
          </Field>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={value.open_panel} onCheckedChange={(on) => patch({ open_panel: on === true })}>
              <CheckboxIndicator><CheckIcon aria-hidden className="size-3" /></CheckboxIndicator>
            </Checkbox>
            {t("localHub.openPanel")}
          </label>
        </>
      )}
      {saved?.enabled && !dirty && !error && (
        <div className="flex flex-col gap-1">
          <h4 className="text-xs font-medium">{t("localHub.fronts")}</h4>
          {fronts.length === 0 ? <p className="text-muted-fg text-xs">{t("localHub.noFronts")}</p> : (
            <ul aria-label={t("localHub.fronts")} className="flex flex-col gap-1 text-xs">
              {fronts.map((front) => (
                <li key={front.name} className="flex min-w-0 items-center gap-2">
                  <span className="shrink-0 font-medium">{front.name}</span>
                  {front.port != null && <span className="text-muted-fg shrink-0 tabular-nums">:{front.port}</span>}
                  <span className="text-muted-fg min-w-0 truncate font-mono" title={front.dir}>{front.dir}</span>
                  {!front.exists && <span className="text-failed ms-auto shrink-0">{t("localHub.missing")}</span>}
                </li>
              ))}
            </ul>
          )}
          <p className="text-muted-fg text-xs">{t("localHub.hint")}</p>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {error && <p role="alert" className="text-failed me-auto text-sm">{error}</p>}
        {save.isSuccess && !dirty && <p role="status" className="text-muted-fg text-sm">{t("localHub.saved")}</p>}
        <Button onClick={() => save.mutate(value)} disabled={!dirty || save.isPending} className="bg-primary text-primary-fg border-primary">
          {t("localHub.save")}
        </Button>
      </div>
    </PanelBlock>
  );
}
