import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangleIcon, ArrowLeftIcon, ArrowUpCircleIcon, DownloadIcon, PackageCheckIcon, Trash2Icon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import type { AppItem, AppManifest, RemoveReport, StoreAppDetail } from "@/api";
import { AppPlanDialog, Facts } from "@/components/apps/AppPlanDialog";
import { RemoveSummary, useRemoveAppDialog } from "@/components/apps/AppRemove";
import { TrustPill } from "@/components/apps/AppSources";
import { PRIMARY } from "@/components/bots/BotsArea";
import { compareSemver } from "@/lib/app-store";
import { useAppDetail } from "@/lib/daemon/apps";

/**
 * O detalhe de um app da loja: Sobre, O que vem (os itens, o que cada um vira e as telas), O que pede (o que o
 * agent-vision garante, separado do que o app só declara; segredos só pelo nome; valores pedidos), Dependências,
 * Versões e Origem (fonte, nível e o SHA-256 de cada arquivo). Instalar e atualizar abrem o plano; remover pede
 * confirmação.
 */
export function AppDetail({ source, app, onBack }: { source: string; app: string; onBack: () => void }) {
  const { t } = useTranslation();
  const [version, setVersion] = useState<string>();
  const [planning, setPlanning] = useState<"install" | "update">();
  const [report, setReport] = useState<RemoveReport>();
  const detail = useAppDetail(source, app, version);
  const { ask, dialog, remove } = useRemoveAppDialog(setReport);
  const data = detail.data;
  const manifest = data?.manifest;
  const name = manifest?.name ?? app;
  const installed = data?.installed;
  const newer = installed && data.version && compareSemver(data.version, installed.version) > 0 ? data.version : undefined;
  const shownVersion = data?.entry.versions.find((v) => v.version === data.version);

  return (
    <div className="flex flex-col gap-4">
      <div>
        <Button onClick={onBack}>
          <ArrowLeftIcon aria-hidden className="size-4" /> <span>{t("apps.back")}</span>
        </Button>
      </div>
      {detail.isError ? (
        <p role="alert" className="text-failed text-sm">{detail.error.message}</p>
      ) : !data ? (
        <p role="status" className="av-shimmer text-muted-fg text-sm">{t("apps.loading")}</p>
      ) : (
        <>
          <header className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex min-w-0 flex-col gap-1">
              <h2 className="text-lg font-semibold">{name}</h2>
              <p className="text-muted-fg flex flex-wrap items-center gap-2 text-sm">
                <span>{source}/{app}</span>
                {data.version && <span className="tabular-nums">· {data.version}</span>}
                <TrustPill trust={data.source.trust} />
              </p>
              {manifest?.summary && <p className="text-sm">{manifest.summary}</p>}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {installed ? (
                <>
                  <span className="text-primary inline-flex items-center gap-1 text-sm">
                    <PackageCheckIcon aria-hidden className="size-4" /> {t("apps.installedVersion", { version: installed.version })}
                  </span>
                  {newer && (
                    <Button className={PRIMARY} disabled={!manifest} aria-label={t("apps.updateLabel", { name, version: newer })} onClick={() => setPlanning("update")}>
                      <ArrowUpCircleIcon aria-hidden className="size-4" /> <span>{t("apps.updateTo", { version: newer })}</span>
                    </Button>
                  )}
                  <Button className="text-failed" disabled={remove.isPending} aria-label={t("apps.removeLabel", { name: installed.name })} onClick={() => ask(installed)}>
                    <Trash2Icon aria-hidden className="size-4" /> <span>{t("apps.remove")}</span>
                  </Button>
                </>
              ) : (
                <Button className={PRIMARY} disabled={!manifest} aria-label={t("apps.installLabel", { name })} onClick={() => setPlanning("install")}>
                  <DownloadIcon aria-hidden className="size-4" /> <span>{t("apps.install")}</span>
                </Button>
              )}
            </div>
          </header>
          {shownVersion?.deprecated && (
            <p role="alert" className="text-waiting flex items-start gap-1.5 text-sm">
              <AlertTriangleIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
              <span>{t("apps.versions.deprecatedNotice", { reason: shownVersion.deprecated })}</span>
            </p>
          )}
          {data.manifest_error && (
            <p role="alert" className="text-failed flex items-start gap-1.5 text-sm">
              <AlertTriangleIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
              <span className="break-words">{t("apps.manifestError", { error: data.manifest_error })}</span>
            </p>
          )}
          {remove.isError && <p role="alert" className="text-failed text-sm">{remove.error.message}</p>}
          {report && <RemoveSummary report={report} />}
          {data.warnings.length > 0 && (
            <ul aria-label={t("apps.warnings")} className="text-muted-fg list-disc pl-5 text-sm">
              {data.warnings.map((w) => <li key={w}>{w}</li>)}
            </ul>
          )}
          <Tabs defaultValue="about" className="flex flex-col">
            <TabsList aria-label={t("apps.detail.tabs")} className="mb-3 shrink-0">
              <TabsTab value="about">{t("apps.detail.about")}</TabsTab>
              <TabsTab value="items">{t("apps.detail.items")}</TabsTab>
              <TabsTab value="asks">{t("apps.detail.asks")}</TabsTab>
              <TabsTab value="deps">{t("apps.detail.deps")}</TabsTab>
              <TabsTab value="versions">{t("apps.detail.versions")}</TabsTab>
              <TabsTab value="origin">{t("apps.detail.origin")}</TabsTab>
            </TabsList>
            <TabsPanel value="about"><About data={data} /></TabsPanel>
            <TabsPanel value="items">{manifest ? <Items manifest={manifest} /> : <NoManifest />}</TabsPanel>
            <TabsPanel value="asks">{manifest ? <Asks manifest={manifest} /> : <NoManifest />}</TabsPanel>
            <TabsPanel value="deps">{manifest ? <Deps manifest={manifest} /> : <NoManifest />}</TabsPanel>
            <TabsPanel value="versions"><Versions data={data} onPick={setVersion} /></TabsPanel>
            <TabsPanel value="origin"><Origin data={data} /></TabsPanel>
          </Tabs>
          {planning && (
            <AppPlanDialog source={source} app={app} version={data.version || undefined} update={planning === "update"}
              project={installed?.project ?? null} onClose={() => setPlanning(undefined)} />
          )}
          {dialog}
        </>
      )}
    </div>
  );
}

function NoManifest() {
  const { t } = useTranslation();
  return <p className="text-muted-fg text-sm">{t("apps.noManifest")}</p>;
}

function About({ data }: { data: StoreAppDetail }) {
  const { t } = useTranslation();
  const m = data.manifest;
  const none = t("apps.none");
  const rows: [string, ReactNode][] = [
    [t("apps.about.owner"), m?.owner || data.store.owner || none],
    [t("apps.about.license"), m?.license || none],
    [t("apps.about.tags"), (m?.tags.length ? m.tags : data.entry.tags).join(", ") || none],
    [t("apps.about.os"), m?.compat.os.length ? m.compat.os.join(", ") : t("apps.about.anyOs")],
    [t("apps.about.clis"), m?.compat.clis.length ? m.compat.clis.join(", ") : t("apps.about.anyCli")],
    [t("apps.about.scope"), m ? m.scope.map((s) => t(`apps.scope.${s}`)).join(", ") : none],
  ];
  if (m?.contact) rows.push([t("apps.about.contact"), <span className="break-all">{m.contact}</span>]);
  if (m?.homepage) rows.push([t("apps.about.homepage"), <span className="break-all">{m.homepage}</span>]);
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm whitespace-pre-line">{m?.description || m?.summary || data.entry.summary || t("apps.noSummary")}</p>
      <Facts rows={rows} />
    </div>
  );
}

/** O nome que o item vai ter aqui. */
function itemTarget(item: AppItem): string {
  if (item.type === "preset" || item.type === "template") return item.name ?? item.id;
  return item.id;
}

function Items({ manifest }: { manifest: AppManifest }) {
  const { t } = useTranslation();
  if (manifest.items.length === 0) return <p className="text-muted-fg text-sm">{t("apps.items.empty")}</p>;
  return (
    <div className="flex flex-col gap-2">
      <p className="text-muted-fg text-xs">{t("apps.items.hint", { count: manifest.items.length })}</p>
      <ul aria-label={t("apps.detail.items")} className="border-line divide-line flex flex-col divide-y rounded-lg border text-sm">
        {manifest.items.map((item) => (
          <li key={`${item.type}/${item.id}`} className="flex flex-col gap-0.5 p-3">
            <span className="font-medium">{itemTarget(item)}</span>
            <span className="text-muted-fg text-xs">
              {t(`apps.itemType.${item.type}`)} · {t(`apps.becomes.${item.type}`)}
            </span>
            {item.type === "bundle" && item.apps.length > 0 && (
              <ul className="text-muted-fg mt-1 list-disc pl-5 text-xs">
                {item.apps.map((member) => (
                  <li key={member.app}>
                    {member.app} {member.version && <span className="tabular-nums">{member.version}</span>}
                    {member.optional && ` · ${t(member.default_on ? "apps.bundle.optionalOn" : "apps.bundle.optionalOff")}`}
                    {member.why && ` · ${member.why}`}
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Asks({ manifest }: { manifest: AppManifest }) {
  const { t } = useTranslation();
  const ceiling = manifest.permissions.agents_default ?? "read_only";
  const p = manifest.permissions;
  const none = t("apps.none");
  const list = (values: string[]) => (values.length ? values.join(", ") : none);
  const enforced: [string, ReactNode][] = [
    [t("apps.asks.ceiling"), t(`task.autonomy.${ceiling}`)],
    ...Object.entries(p.agents).map(([cli, level]): [string, ReactNode] => [t("apps.asks.ceilingOf", { cli }), t(`task.autonomy.${level}`)]),
    [t("apps.asks.connections"), t("apps.asks.connectionsOff")],
    [t("apps.asks.workflows"), t("apps.asks.workflowsApproval")],
  ];
  const writes = Object.entries(p.external_writes).map(([service, actions]) => `${service}: ${actions.join(", ")}`);
  const declared: [string, ReactNode][] = [
    [t("apps.asks.folders"), list(p.folders.map((f) => (f.why ? `${f.path} (${f.why})` : f.path)))],
    [t("apps.asks.commands"), list(p.commands.map((c) => c.program ? [c.program, ...c.args_prefix].join(" ") : c.argv.join(" ")))],
    [t("apps.asks.network"), list(p.network.map((h) => (h.why ? `${h.host} (${h.why})` : h.host)))],
    [t("apps.asks.writes"), list(writes)],
    [t("apps.asks.mcp"), list(p.mcp.map((m) => `${m.server} (${m.access})`))],
    [t("apps.asks.env"), list(p.env_pass)],
  ];
  return (
    <div className="flex flex-col gap-4">
      <section aria-labelledby="apps-asks-enforced" className="flex flex-col gap-1.5 text-sm">
        <h3 id="apps-asks-enforced" className="font-medium">{t("apps.asks.enforced")}</h3>
        <p className="text-muted-fg text-xs">{t("apps.asks.enforcedHint")}</p>
        <Facts rows={enforced} label={t("apps.asks.enforced")} />
      </section>
      <section aria-labelledby="apps-asks-declared" className="flex flex-col gap-1.5 text-sm">
        <h3 id="apps-asks-declared" className="font-medium">{t("apps.asks.declared")}</h3>
        <p className="text-muted-fg text-xs">{t("apps.asks.declaredHint")}</p>
        <Facts rows={declared} label={t("apps.asks.declared")} />
      </section>
      <section aria-labelledby="apps-asks-secrets" className="flex flex-col gap-1 text-sm">
        <h3 id="apps-asks-secrets" className="font-medium">{t("apps.asks.secrets")}</h3>
        {manifest.secrets.length === 0 ? (
          <p className="text-muted-fg">{t("apps.asks.noSecrets")}</p>
        ) : (
          <ul aria-label={t("apps.asks.secrets")} className="flex flex-col gap-1">
            {manifest.secrets.map((s) => (
              <li key={s.id} className="flex flex-col">
                <span>
                  <code className="font-mono text-xs">{s.id}</code> · {s.label || s.id}
                  <span className="text-muted-fg"> · {t(s.required ? "apps.required" : "apps.optional")}</span>
                </span>
                {(s.used_by.length > 0 || s.help) && (
                  <span className="text-muted-fg text-xs">
                    {s.used_by.length > 0 && t("apps.asks.usedBy", { items: s.used_by.join(", ") })}
                    {s.used_by.length > 0 && s.help && " · "}
                    {s.help}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
        <p className="text-muted-fg text-xs">{t("apps.asks.secretsHint")}</p>
      </section>
      {manifest.config.length > 0 && (
        <section aria-labelledby="apps-asks-config" className="flex flex-col gap-1 text-sm">
          <h3 id="apps-asks-config" className="font-medium">{t("apps.asks.config")}</h3>
          <ul className="list-disc pl-5">
            {manifest.config.map((c) => (
              <li key={c.id}>
                {c.label || c.id} <span className="text-muted-fg">({t(`apps.configKind.${c.type}`)}{c.required ? ` · ${t("apps.required")}` : ""}{c.default ? ` · ${t("apps.asks.default", { value: c.default })}` : ""})</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function Deps({ manifest }: { manifest: AppManifest }) {
  const { t } = useTranslation();
  const tools = manifest.items.filter((i): i is Extract<AppItem, { type: "tool" }> => i.type === "tool");
  const programs = manifest.compat.requires_programs;
  return (
    <div className="flex flex-col gap-4 text-sm">
      <section aria-labelledby="apps-deps-apps" className="flex flex-col gap-1">
        <h3 id="apps-deps-apps" className="font-medium">{t("apps.deps.apps")}</h3>
        {manifest.requires.length === 0 ? (
          <p className="text-muted-fg">{t("apps.deps.noApps")}</p>
        ) : (
          <ul className="list-disc pl-5">
            {manifest.requires.map((r) => (
              <li key={r.app}>
                {r.app} {r.version && <span className="text-muted-fg tabular-nums">{r.version}</span>}
                {r.why && <span className="text-muted-fg"> · {r.why}</span>}
              </li>
            ))}
          </ul>
        )}
        <p className="text-muted-fg text-xs">{t("apps.deps.appsHint")}</p>
      </section>
      <section aria-labelledby="apps-deps-tools" className="flex flex-col gap-1">
        <h3 id="apps-deps-tools" className="font-medium">{t("apps.deps.tools")}</h3>
        {tools.length === 0 && programs.length === 0 ? (
          <p className="text-muted-fg">{t("apps.deps.noTools")}</p>
        ) : (
          <ul className="list-disc pl-5">
            {tools.map((tool) => (
              <li key={tool.id}>
                {tool.detect.programs.join(", ") || tool.id}
                {tool.detect.minimum && <span className="text-muted-fg"> · {t("apps.deps.minimum", { version: tool.detect.minimum })}</span>}
              </li>
            ))}
            {programs.map((p) => (
              <li key={`p:${p.program}`}>
                {p.program}
                {p.minimum && <span className="text-muted-fg"> · {t("apps.deps.minimum", { version: p.minimum })}</span>}
              </li>
            ))}
          </ul>
        )}
        <p className="text-muted-fg text-xs">{t("apps.deps.toolsHint")}</p>
      </section>
    </div>
  );
}

function Versions({ data, onPick }: { data: StoreAppDetail; onPick: (version: string) => void }) {
  const { t } = useTranslation();
  return (
    <ul aria-label={t("apps.detail.versions")} className="border-line divide-line flex flex-col divide-y rounded-lg border text-sm">
      {data.entry.versions.map((v) => (
        <li key={v.version} className="flex flex-wrap items-center justify-between gap-2 p-3">
          <span className="flex flex-col gap-0.5">
            <span className="font-medium tabular-nums">
              {v.version}
              {data.installed?.version === v.version && <span className="text-primary ml-2 text-xs font-normal">{t("apps.versions.installed")}</span>}
              {data.entry.latest === v.version && <span className="text-muted-fg ml-2 text-xs font-normal">{t("apps.versions.latest")}</span>}
            </span>
            <span className="text-muted-fg text-xs">
              {v.released ? t("apps.versions.released", { when: v.released }) : t("apps.versions.noDate")}
              {v.deprecated && ` · ${t("apps.versions.deprecated", { reason: v.deprecated })}`}
            </span>
          </span>
          {v.version === data.version ? (
            <span className="text-muted-fg text-xs">{t("apps.versions.shown")}</span>
          ) : (
            <Button aria-label={t("apps.versions.showLabel", { version: v.version })} onClick={() => onPick(v.version)}>
              {t("apps.versions.show")}
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}

function Origin({ data }: { data: StoreAppDetail }) {
  const { t } = useTranslation();
  const version = data.entry.versions.find((v) => v.version === data.version);
  const official = data.source.trust === "official";
  const rows: [string, ReactNode][] = [
    [t("apps.origin.source"), data.source.name],
    [t("apps.origin.location"), <span className="break-all">{official ? t("apps.origin.builtin") : data.source.location}</span>],
    [t("apps.origin.trust"), <TrustPill trust={data.source.trust} />],
    [t("apps.origin.store"), data.store.name || data.store.id],
  ];
  if (version) {
    rows.push([t("apps.origin.manifest"), <code className="font-mono text-xs break-all">{version.manifest}</code>]);
    rows.push([t("apps.origin.sha256"), <code className="font-mono text-xs break-all">{data.manifest_sha256 ?? version.sha256}</code>]);
  }
  return (
    <div className="flex flex-col gap-3">
      <Facts rows={rows} />
      {version && version.files.length > 0 && (
        <section aria-label={t("apps.origin.files")} className="flex flex-col gap-1 text-sm">
          <h3 className="font-medium">{t("apps.origin.files")}</h3>
          <ul className="flex flex-col gap-1">
            {version.files.map((f) => (
              <li key={f.path} className="flex flex-col">
                <code className="font-mono text-xs break-all">{f.path}</code>
                <code className="text-muted-fg font-mono text-xs break-all">{f.sha256}</code>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
