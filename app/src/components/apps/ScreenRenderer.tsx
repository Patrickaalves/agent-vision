import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangleIcon, CheckCircle2Icon, ChevronDownIcon, ExternalLinkIcon, InfoIcon, OctagonAlertIcon, SquareArrowOutUpRightIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import type { AppScreenItem, ScreenDoc, ScreenNode, Tone } from "@/api";
import { CopyButton } from "@/components/CopyButton";
import { Facts } from "@/components/apps/AppPlanDialog";
import { evalWhen, linkAllowed, renderTemplate, rowsOf, type ScreenScope } from "@/lib/app-screen";
import { cx } from "@/lib/cx";
import { openExternal } from "@/lib/links";

/** Os componentes que o renderizador conhece. Um nó fora daqui recusa a tela inteira: nunca desenhada pela metade. */
const KINDS = new Set(["section", "tabs", "notice", "text", "steps", "kv", "table", "copy", "link", "open", "items", "config"]);
const MAX_DEPTH = 8;

/** O que a tela recebe do daemon além dela mesma. */
export interface ScreenContextData {
  app: Record<string, unknown>;
  config: Record<string, string>;
  items: AppScreenItem[];
}

interface RenderProps {
  scope: ScreenScope;
  hosts: readonly string[];
  items: AppScreenItem[];
  onOpenItem?: (item: AppScreenItem) => void;
}

/** O primeiro nó que o renderizador não conhece, ou `null`. */
export function unknownNode(nodes: readonly ScreenNode[], depth = 1): string | null {
  if (depth > MAX_DEPTH) return "depth";
  for (const node of nodes) {
    const kind = (node as { kind?: unknown }).kind;
    if (typeof kind !== "string" || !KINDS.has(kind)) return typeof kind === "string" ? kind : "?";
    const inner = node.kind === "section" ? unknownNode(node.body, depth + 1)
      : node.kind === "tabs" ? node.tabs.map((tab) => unknownNode(tab.body, depth + 1)).find((x) => x !== null) ?? null
      : null;
    if (inner !== null) return inner;
  }
  return null;
}

/**
 * Desenha uma tela declarativa de app. Só os componentes do vocabulário fechado, todo texto como nó de texto (nunca
 * HTML), link só para os hosts que o app declarou e ações fechadas: copiar, abrir um objeto que o app criou e abrir
 * um link. Nada da tela executa código.
 */
export function ScreenRenderer({ screen, hosts, context, onOpenItem }: {
  screen: ScreenDoc;
  hosts: readonly string[];
  context: ScreenContextData;
  onOpenItem?: (item: AppScreenItem) => void;
}) {
  const { t } = useTranslation();
  const problem = unknownNode(screen.body);
  if (problem !== null) {
    return (
      <p role="alert" className="text-failed flex items-start gap-1.5 text-sm">
        <AlertTriangleIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
        <span>{t("apps.screens.refused", { kind: problem })}</span>
      </p>
    );
  }
  const scope: ScreenScope = { data: screen.data ?? {}, app: context.app, config: context.config };
  return (
    <div data-app-screen className="flex flex-col gap-4">
      <Nodes nodes={screen.body} scope={scope} hosts={hosts} items={context.items} onOpenItem={onOpenItem} />
    </div>
  );
}

function Nodes({ nodes, ...props }: RenderProps & { nodes: readonly ScreenNode[] }) {
  return (
    <>
      {nodes.map((node, i) => (evalWhen("when" in node ? node.when : undefined, props.scope) ? <Node key={i} node={node} {...props} /> : null))}
    </>
  );
}

const TONE_ICON: Record<Tone, typeof InfoIcon> = { info: InfoIcon, ok: CheckCircle2Icon, warn: AlertTriangleIcon, error: OctagonAlertIcon };
const TONE_CLASS: Record<Tone, string> = { info: "text-fg", ok: "text-completed", warn: "text-waiting", error: "text-failed" };

function Node({ node, ...props }: RenderProps & { node: ScreenNode }) {
  const { t } = useTranslation();
  const text = (value: string | null | undefined) => renderTemplate(value, props.scope);
  switch (node.kind) {
    case "section":
      return <Section title={text(node.title)} description={text(node.description)} collapsed={node.collapsed}>
        <Nodes nodes={node.body} {...props} />
      </Section>;
    case "tabs":
      if (node.tabs.length === 0) return null;
      return (
        <Tabs defaultValue={node.tabs[0]!.id} className="flex flex-col">
          <TabsList className="mb-2 shrink-0">
            {node.tabs.map((tab) => <TabsTab key={tab.id} value={tab.id}>{text(tab.title)}</TabsTab>)}
          </TabsList>
          {node.tabs.map((tab) => (
            <TabsPanel key={tab.id} value={tab.id} className="flex flex-col gap-4"><Nodes nodes={tab.body} {...props} /></TabsPanel>
          ))}
        </Tabs>
      );
    case "notice": {
      const Icon = TONE_ICON[node.tone] ?? InfoIcon;
      return (
        <div role={node.tone === "error" || node.tone === "warn" ? "alert" : "status"} className="border-line flex items-start gap-2 rounded-lg border p-3 text-sm">
          <Icon aria-hidden className={cx("mt-0.5 size-4 shrink-0", TONE_CLASS[node.tone])} />
          <div className="flex min-w-0 flex-col gap-0.5">
            {node.title && <p className="font-medium">{text(node.title)}</p>}
            <p className="break-words whitespace-pre-line">{text(node.text)}</p>
          </div>
        </div>
      );
    }
    case "text":
      return <p className="text-sm break-words whitespace-pre-line">{text(node.value)}</p>;
    case "steps":
      return (
        <section className="flex flex-col gap-2 text-sm">
          {node.title && <h3 className="font-medium">{text(node.title)}</h3>}
          <ol className="flex flex-col gap-2">
            {node.items.filter((step) => evalWhen(step.when, props.scope)).map((step, i) => (
              <li key={i} className="flex gap-3">
                <span aria-hidden className="bg-muted text-muted-fg flex size-6 shrink-0 items-center justify-center rounded-pill text-xs font-semibold tabular-nums">{i + 1}</span>
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="break-words whitespace-pre-line">{text(step.text)}</span>
                  {step.copy && <CopyText text={text(step.copy)} />}
                </div>
              </li>
            ))}
          </ol>
        </section>
      );
    case "kv":
      return <Facts rows={node.rows.filter((row) => evalWhen(row.when, props.scope)).map((row) => [text(row.label), text(row.value)])} />;
    case "table":
      return <Table node={node} scope={props.scope} />;
    case "copy":
      return (
        <div className="flex flex-col gap-1 text-sm">
          <span className="text-muted-fg">{text(node.label)}</span>
          <CopyText text={text(node.text)} />
        </div>
      );
    case "link": {
      const label = text(node.label);
      if (!linkAllowed(node.url, props.hosts)) {
        return <p className="text-muted-fg text-sm">{t("apps.screens.linkBlocked", { label })}</p>;
      }
      return (
        <div>
          <Button onClick={() => void openExternal(node.url)} title={node.url}>
            <ExternalLinkIcon aria-hidden className="size-4" /> <span>{label}</span>
          </Button>
        </div>
      );
    }
    case "open": {
      const target = props.items.find((item) => item.item === node.item);
      const label = text(node.label);
      return (
        <div>
          <Button disabled={!target || !props.onOpenItem} onClick={() => target && props.onOpenItem?.(target)}
            title={target ? undefined : t("apps.screens.itemGone")}>
            <SquareArrowOutUpRightIcon aria-hidden className="size-4" /> <span>{label}</span>
          </Button>
        </div>
      );
    }
    case "items":
      return (
        <section className="flex flex-col gap-2 text-sm">
          <h3 className="font-medium">{text(node.title) || t("apps.screens.itemsTitle")}</h3>
          {props.items.length === 0 ? (
            <p className="text-muted-fg">{t("apps.none")}</p>
          ) : (
            <ul aria-label={text(node.title) || t("apps.screens.itemsTitle")} className="border-line divide-line flex flex-col divide-y rounded-lg border">
              {props.items.map((item) => (
                <li key={item.item} className="flex flex-wrap items-center justify-between gap-2 p-2">
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate">{item.label}</span>
                    <span className="text-muted-fg text-xs">{t(`apps.kind.${item.kind}`)} · {t(`apps.arrive.${item.kind}`)}</span>
                  </span>
                  {props.onOpenItem && (
                    <Button aria-label={t("apps.screens.openItem", { name: item.label })} onClick={() => props.onOpenItem?.(item)}>
                      {t("apps.screens.open")}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      );
    case "config": {
      const config = (props.scope.config ?? {}) as Record<string, string>;
      const rows = Object.entries(config).map(([key, value]): [string, ReactNode] => [key, value]);
      return (
        <section className="flex flex-col gap-2 text-sm">
          <h3 className="font-medium">{text(node.title) || t("apps.screens.configTitle")}</h3>
          {rows.length === 0 ? <p className="text-muted-fg">{t("apps.none")}</p> : <Facts rows={rows} />}
        </section>
      );
    }
    default:
      return null;
  }
}

function Section({ title, description, collapsed, children }: { title: string; description: string; collapsed: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(!collapsed);
  return (
    <section className="border-line flex flex-col gap-3 rounded-lg border p-3">
      <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-2 text-left text-sm font-semibold">
        <ChevronDownIcon aria-hidden className={cx("size-4 transition-transform motion-reduce:transition-none", !open && "-rotate-90")} />
        <span className="min-w-0 flex-1 break-words">{title}</span>
      </button>
      {description && <p className="text-muted-fg -mt-2 text-xs break-words">{description}</p>}
      {open && <div className="flex flex-col gap-4">{children}</div>}
    </section>
  );
}

function CopyText({ text }: { text: string }) {
  const { t } = useTranslation();
  if (!text) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <code className="bg-muted rounded px-2 py-1 font-mono break-all">{text}</code>
      <CopyButton text={text} label={t("apps.screens.copy", { text })} />
    </div>
  );
}

function Table({ node, scope }: { node: Extract<ScreenNode, { kind: "table" }>; scope: ScreenScope }) {
  const { t } = useTranslation();
  const [page, setPage] = useState(0);
  const rows = rowsOf(node.rows, scope);
  const size = Math.max(1, Math.min(100, node.page_size || 20));
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const shown = rows.slice(page * size, (page + 1) * size);
  const title = renderTemplate(node.title, scope);
  return (
    <section className="flex flex-col gap-2 text-sm">
      {title && <h3 className="font-medium">{title}</h3>}
      {rows.length === 0 ? (
        <p className="text-muted-fg">{renderTemplate(node.empty, scope) || t("apps.screens.emptyTable")}</p>
      ) : (
        <div className="border-line overflow-x-auto rounded-lg border">
          <table className="w-full text-left text-sm">
            <thead className="text-muted-fg text-xs">
              <tr>{node.columns.map((c, i) => <th key={i} scope="col" className="px-3 py-2 font-medium">{renderTemplate(c.title, scope)}</th>)}</tr>
            </thead>
            <tbody className="divide-line divide-y">
              {shown.map((row, r) => (
                <tr key={r}>
                  {node.columns.map((c, i) => (
                    <td key={i} className="px-3 py-2 break-words">{renderTemplate(c.value, { ...scope, row }, true)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {pages > 1 && (
        <div className="flex items-center justify-end gap-2 text-xs">
          <Button disabled={page === 0} onClick={() => setPage((p) => p - 1)}>{t("apps.screens.prev")}</Button>
          <span className="text-muted-fg tabular-nums">{t("apps.screens.page", { page: page + 1, pages })}</span>
          <Button disabled={page + 1 >= pages} onClick={() => setPage((p) => p + 1)}>{t("apps.screens.next")}</Button>
        </div>
      )}
    </section>
  );
}
