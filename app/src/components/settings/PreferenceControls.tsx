import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDownIcon, CircleHelpIcon } from "lucide-react";
import {
  Autocomplete, AutocompleteContent, AutocompleteEmpty, AutocompleteInput, AutocompleteItem,
  AutocompleteLabel, AutocompleteList, AutocompleteTrigger,
} from "@ui-sdk/react/autocomplete";
import {
  Select, SelectContent, SelectEmpty, SelectInput, SelectItem, SelectList, SelectTrigger, SelectValue,
} from "@ui-sdk/react/select";
import { Slider, SliderControl, SliderIndicator, SliderThumb, SliderTrack } from "@ui-sdk/react/slider";
import { Tooltip, TooltipContent, TooltipTrigger } from "@ui-sdk/react/tooltip";
import { Input } from "@ui-sdk/react/input";
import { AGENT_LABEL, type AgentKind } from "@/api";
import { useAgents, useModels } from "@/lib/daemon";
import { visibleModels } from "@/lib/model-visibility";

export function SearchSelect<T extends string>({ value, items, onChange, disabled, sample }: {
  value: T;
  items: { value: T; label: string }[];
  onChange: (value: T) => void;
  disabled?: boolean;
  sample?: (value: T) => ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <Select value={value} disabled={disabled} items={items} onValueChange={(next) => {
      const item = items.find((item) => item.value === next);
      if (item) onChange(item.value);
    }}>
      <SelectTrigger className="w-64 max-w-full justify-between gap-2">
        <SelectValue className="min-w-0 truncate" />
        {sample?.(value)}
      </SelectTrigger>
      <SelectContent className="max-w-[min(28rem,90vw)]">
        <SelectInput aria-label={t("settings.searchOptions")} placeholder={t("settings.searchOptions")} />
        <SelectEmpty>{t("settings.emptyOptions")}</SelectEmpty>
        <SelectList className="max-h-[min(20rem,48dvh)] overflow-y-auto">
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value} label={item.label} className="flex items-center justify-between gap-4">
              {item.label}
              {sample?.(item.value)}
            </SelectItem>
          ))}
        </SelectList>
      </SelectContent>
    </Select>
  );
}

export function ModelPreference({ agent, value, onChange }: {
  agent: AgentKind; value: string; onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  // Abrir o catálogo pode iniciar a CLI. Só consulte quando o usuário abrir as sugestões.
  const cli = useAgents().data?.find((item) => item.kind === agent);
  const models = useModels(agent, open && cli?.available === true);
  const entries = visibleModels(models.data ?? [], value);
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Autocomplete open={open} onOpenChange={setOpen} value={value} onValueChange={onChange}>
        <div className="flex items-center justify-between gap-2">
          <AutocompleteLabel>{t("settings.defaultModelFor", { agent: AGENT_LABEL[agent] })}</AutocompleteLabel>
          {cli && <span className={cli.available ? "text-completed text-xs" : "text-muted-fg text-xs"}>
            {t(cli.available ? "settings.cliReady" : "settings.cliMissing")}
          </span>}
        </div>
        <div className="flex gap-1">
          <AutocompleteInput className="min-w-0 flex-1" placeholder={t("settings.defaultModelCli")} spellCheck={false} />
          <AutocompleteTrigger disabled={!cli?.available} aria-label={t("settings.showModels", { agent: AGENT_LABEL[agent] })}>
            <ChevronDownIcon aria-hidden />
          </AutocompleteTrigger>
        </div>
        <AutocompleteContent>
          <AutocompleteEmpty>{t(!cli?.available ? "settings.cliMissing" : models.isFetching ? "delegate.loadingModels" : models.isError ? "delegate.modelCatalogError" : "delegate.noModels")}</AutocompleteEmpty>
          <AutocompleteList className="max-h-56 overflow-y-auto">
            {entries.map((model) => (
              <AutocompleteItem key={model.id} value={model.id} label={model.id} className="flex flex-col items-start">
                <span>{model.name}</span>
                {model.name !== model.id && <span className="text-muted-fg text-xs">{model.id}</span>}
              </AutocompleteItem>
            ))}
          </AutocompleteList>
        </AutocompleteContent>
      </Autocomplete>
    </div>
  );
}

export function NumericPreference({ label, min, max, value, onChange }: {
  label: string; min: number; max: number; value: number; onChange: (next: number) => void;
}) {
  const { t } = useTranslation();
  const [drag, setDrag] = useState<number>();
  return (
    <div className="flex w-60 max-w-full items-center gap-3">
      <Slider min={min} max={max} step={1} value={drag ?? value} className="min-w-0 flex-1"
        onValueChange={setDrag} onValueCommit={(next) => { setDrag(undefined); onChange(next); }}>
        <SliderControl>
          <SliderTrack>
            <SliderIndicator />
            <SliderThumb aria-label={t("settings.adjust", { label })} />
          </SliderTrack>
        </SliderControl>
      </Slider>
      <Input key={drag ?? value} type="number" aria-label={label} className="w-20 tabular-nums"
        min={min} max={max} defaultValue={String(drag ?? value)}
        onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
        onBlur={(e) => {
          const n = e.currentTarget.valueAsNumber;
          const next = Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : value;
          e.currentTarget.value = String(next);
          onChange(next);
        }} />
    </div>
  );
}

export function PreferenceHelp({ label, description }: { label: string; description: string }) {
  const { t } = useTranslation();
  return (
    <Tooltip>
      <TooltipTrigger aria-label={t("settings.helpFor", { label })} className="text-muted-fg size-6 border-0 bg-transparent p-1 shadow-none">
        <CircleHelpIcon aria-hidden className="size-4" />
      </TooltipTrigger>
      <TooltipContent className="max-w-xs text-xs">{description}</TooltipContent>
    </Tooltip>
  );
}
