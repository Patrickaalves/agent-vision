// O que um pacote vira na máquina da pessoa: o servidor MCP, as skills, os presets e os workflows (ADR 0101).
import { Fragment, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { PackageItem } from "@/api";
import { runAction } from "@/lib/actions";
import { joinCommand } from "@/lib/connections";
import { localized, type PackageView, type ServerItem } from "@/lib/packages";
import { validateRootSearch } from "@/router-search";

export const GUIDE_TYPES = ["skill", "preset", "workflow"] as const;
export type GuideType = (typeof GUIDE_TYPES)[number];

/** Leva até a skill, o preset ou o workflow que a loja criou. `target` é o que o daemon guardou em `placed`. */
export function useOpenGuide() {
  const navigate = useNavigate();
  return (type: GuideType, target: string) => {
    if (type === "skill") runAction("app.settings", { tab: "skills" });
    else if (type === "preset") void navigate({ to: "/agents", search: (s) => ({ ...validateRootSearch(s), preset: target }) });
    else void navigate({ to: "/workflows/$name", params: { name: target }, search: validateRootSearch });
  };
}

/** O acesso que o item dá a um agent, se ele dá. */
export const itemAccess = (item: PackageItem) => (item.type === "preset" ? item.preset.autonomy : item.type === "workflow" ? item.access : null);

export function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[fit-content(10rem)_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
      {rows.map(([label, value]) => <Fragment key={label}><dt className="text-muted-fg">{label}</dt><dd className="min-w-0 break-words">{value}</dd></Fragment>)}
    </dl>
  );
}

const Code = ({ children }: { children: ReactNode }) => <code className="bg-muted block rounded-sm px-2 py-1 font-mono text-xs break-all whitespace-pre-wrap">{children}</code>;

const targetText = (t: TFunction, target: NonNullable<ServerItem["server"]["credential"]>["target"]) =>
  target.to === "bearer" ? t("store.server.bearer") : target.to === "header" ? t("store.server.header", { name: target.name }) : t("store.server.env", { name: target.var });

/** O servidor, por inteiro: o que roda ou para onde vai, o que ele recebe e o que oferece. */
export function ServerFacts({ item: { server, needs } }: { item: ServerItem }) {
  const { t, i18n } = useTranslation();
  const { transport, credential, tools, read_tools: readTools } = server;
  const env = transport.kind === "stdio" ? Object.entries(transport.env ?? {}).map(([key, value]) => `${key}=${value}`) : [];
  const rows: [string, ReactNode][] = [
    ...(needs ? [[t("store.needs"), localized(needs, i18n.language)] as [string, ReactNode]] : []),
    transport.kind === "http" ? [t("store.server.address"), <Code>{transport.url}</Code>] : [t("store.server.command"), <Code>{[joinCommand(transport.command), ...env].join("\n")}</Code>],
    [t("store.server.key"), credential ? (
      <span className="flex flex-col gap-1">
        <span>{!credential.optional && credential.target.to === "env" && credential.target.var === credential.var ? t("store.server.keyPlain", { name: credential.var }) : t(credential.optional ? "store.server.keyOptional" : "store.server.keyNeeded", { name: credential.var, target: targetText(t, credential.target) })}</span>
        {credential.help && <span className="text-muted-fg text-xs">{localized(credential.help, i18n.language)}</span>}
      </span>
    ) : t("store.server.noKey")],
    ...(tools && tools.length > 0 ? [[t("store.server.tools"), tools.join(", ")] as [string, ReactNode]] : []),
    // É o que uma tarefa de só leitura pode chamar: quem decide é o pacote, e não o servidor.
    ...(readTools ? [[t("store.server.readTools"), readTools.join(", ") || t("store.server.noReadTools")] as [string, ReactNode]] : []),
  ];
  return <Facts rows={rows} />;
}

/** A linha do cartão: por onde o servidor fala, ou o que o pacote traz e o acesso que pede. */
export function useContentsLine(pkg: PackageView): string | null {
  const { t } = useTranslation();
  const [first] = pkg.items;
  if (first?.type === "connection") {
    const { transport } = first.server;
    return transport.kind === "http" ? t("store.server.remote", { host: new URL(transport.url).host }) : t("store.server.local", { program: transport.command[0] });
  }
  const parts = GUIDE_TYPES.flatMap((type) => {
    const count = pkg.items.filter((item) => item.type === type).length;
    return count > 0 ? [t(`store.count.${type}`, { count })] : [];
  });
  if (parts.length === 0) return null;
  const access = pkg.items.map(itemAccess).filter((one) => one !== null);
  return [...parts, ...(access.length > 0 ? [t(access.includes("full") ? "store.access.full" : "store.access.read_only")] : [])].join(" · ");
}

/** O que o pacote traz, na tela de detalhe. O texto inteiro aparece antes de instalar. */
export function PackageContents({ pkg }: { pkg: PackageView }) {
  const { t, i18n } = useTranslation();
  const [first] = pkg.items;
  return (
    <section aria-label={t("store.contents")} className="border-line rounded-lg border p-3">
      <h3 className="mb-2 text-sm font-medium">{t("store.contents")}</h3>
      {first?.type === "connection" ? <ServerFacts item={first} /> : (
        <ul className="flex flex-col gap-2 text-sm">
          {pkg.items.map((item) => {
            const access = itemAccess(item);
            return (
              <li key={item.id} className="flex flex-col">
                <span><span className="font-medium">{localized(item.name, i18n.language)}</span> <span className="text-muted-fg text-xs">{[t(`store.type.${item.type}`), access && t(`store.access.${access}`)].filter(Boolean).join(" · ")}</span></span>
                {item.type === "preset" && <span className="text-muted-fg">{localized(item.preset.description, i18n.language)}</span>}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
