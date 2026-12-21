import { useTranslation } from "react-i18next";
import { BlocksIcon, BotIcon, GlobeIcon, type LucideIcon, PlusIcon, SquareTerminalIcon, UserCheckIcon } from "lucide-react";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@ui-sdk/react/menu";
import { appendStep, freeStepId, type NewStepField, type WorkflowStepDoc } from "@/lib/workflow-yaml";

/** Os tipos de passo que o menu acrescenta. */
export const NEW_STEP_KINDS = ["agent", "confirm", "http", "command", "dify"] as const;
export type NewStepKind = (typeof NEW_STEP_KINDS)[number];

const ICONS: Record<NewStepKind, LucideIcon> = {
  agent: BotIcon,
  confirm: UserCheckIcon,
  http: GlobeIcon,
  command: SquareTerminalIcon,
  dify: BlocksIcon,
};

/** O id de partida de cada tipo (o passo ganha um número quando ele já existe). */
const BASE_ID: Record<NewStepKind, string> = { agent: "agente", confirm: "confirmar", http: "http", command: "comando", dify: "dify" };

/**
 * Os campos do passo novo, já válidos: o `http` e o `command` nascem só leitura e com o `effects` que a validação pede;
 * a pessoa troca a URL, o programa ou o app depois.
 */
export function newStepFields(kind: NewStepKind, steps: readonly WorkflowStepDoc[], texts: { name: string; prompt: string; message: string }): NewStepField[] {
  const id = freeStepId(steps, BASE_ID[kind]);
  const previous = steps.at(-1)?.id;
  switch (kind) {
    case "agent":
      return [["id", id], ["name", texts.name], ["level", "standard"], ["permission", "read-only"], ["timeout", "10m"], ["prompt", texts.prompt]];
    case "confirm":
      return [["id", id], ["name", texts.name], ["type", "confirm"], ["message", texts.message], ...(previous ? [["reviews", previous] as const] : [])];
    case "http":
      return [
        ["id", id], ["name", texts.name], ["type", "http"], ["method", "GET"], ["url", "https://api.example.com/"],
        ["permission", "read-only"], ["effects", { raw: "{ network: [api.example.com] }" }],
      ];
    case "command":
      return [
        ["id", id], ["name", texts.name], ["run", ["git", "status", "--short"]], ["timeout", "1m"], ["permission", "read-only"],
        ["effects", { raw: "{ files: read }" }],
      ];
    case "dify":
      return [["id", id], ["name", texts.name], ["type", "dify"], ["app", "troque-pelo-id-do-app"]];
  }
}

/** O botão «Acrescentar passo»: escolhe o tipo e escreve o passo no fim do YAML (que segue sendo a fonte da verdade). */
export function AddStepMenu({ steps, onAdd }: { steps: readonly WorkflowStepDoc[]; onAdd: (change: (source: string) => string, index: number) => void }) {
  const { t } = useTranslation();
  const add = (kind: NewStepKind) => {
    const fields = newStepFields(kind, steps, {
      name: t(`workflows.addStep.name.${kind}`),
      prompt: t("workflows.addStep.prompt"),
      message: t("workflows.addStep.message"),
    });
    onAdd((source) => appendStep(source, fields), steps.length);
  };
  return (
    <Menu>
      <MenuTrigger aria-label={t("workflows.addStep.label")} title={t("workflows.addStep.label")}>
        <PlusIcon aria-hidden className="size-4" /> <span>{t("workflows.addStep.label")}</span>
      </MenuTrigger>
      <MenuContent className="min-w-64">
        {NEW_STEP_KINDS.map((kind) => {
          const Icon = ICONS[kind];
          return (
            <MenuItem key={kind} value={kind} onSelect={() => add(kind)}>
              <Icon aria-hidden className="size-4" />
              <span className="flex flex-col">
                <span>{t(`workflows.editor.type.${kind}`)}</span>
                <span className="text-muted-fg text-xs">{t(`workflows.addStep.hint.${kind}`)}</span>
              </span>
            </MenuItem>
          );
        })}
      </MenuContent>
    </Menu>
  );
}
