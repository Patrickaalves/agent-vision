import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangleIcon, ArrowLeftIcon, DownloadIcon, PackageCheckIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import type { AppItem, AppManifest, StoreAppDetail } from "@/api";
import { AppPlanDialog, Facts, PermissionFacts } from "@/components/apps/AppPlanDialog";
import { TrustPill } from "@/components/apps/AppSources";
import { PRIMARY } from "@/components/bots/BotsArea";
import { useAppDetail } from "@/lib/daemon/apps";

/**
 * O detalhe de um app da loja: Sobre, O que vem (os itens e o que cada um vira), O que pede (teto de autonomia,
 * pastas, comandos, rede, segredos só pelo nome e valores pedidos), Versões e Origem (fonte, nível e o SHA-256 de cada
 * arquivo). Instalar abre o plano.
 */
export function AppDetail({ source, app, onBack }: { source: string; app: string; onBack: () => void }) {
  const { t } = useTranslation();
  const [version, setVersion] = useState<string>();
  const [planning, setPlanning] = useState(false);
  const detail = useAppDetail(source, app, version);
  const data = detail.data;
  const manifest = data?.manifest;
  const name = manifest?.name ?? app;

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
            {data.installed ? (
              <span className="text-primary inline-flex items-center gap-1 text-sm">
                <PackageCheckIcon aria-hidden className="size-4" /> {t("apps.installedVersion", { version: data.installed.version })}
              </span>
            ) : (
              <Button className={PRIMARY} disabled={!manifest} aria-label={t("apps.installLabel", { name })} onClick={() => setPlanning(true)}>
                <DownloadIcon aria-hidden className="size-4" /> <span>{t("apps.install")}</span>
              </Button>
            )}
          </header>
          {data.manifest_error && (
            <p role="alert" className="text-failed flex items-start gap-1.5 text-sm">
              <AlertTriangleIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
              <span className="break-words">{t("apps.manifestError", { error: data.manifest_error })}</span>
            </p>
          )}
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
              <TabsTab value="versions">{t("apps.detail.versions")}</TabsTab>
              <TabsTab value="origin">{t("apps.detail.origin")}</TabsTab>
            </TabsList>
            <TabsPanel value="about"><About data={data} /></TabsPanel>
            <TabsPanel value="items">{manifest ? <Items manifest={manifest} /> : <NoManifest />}</TabsPanel>
            <TabsPanel value="asks">{manifest ? <Asks manifest={manifest} /> : <NoManifest />}</TabsPanel>
            <TabsPanel value="versions"><Versions data={data} onPick={setVersion} /></TabsPanel>
            <TabsPanel value="origin"><Origin data={data} /></TabsPanel>
          </Tabs>
          {planning && (
            <AppPlanDialog source={source} app={app} version={data.version || undefined} onClose={() => setPlanning(false)} />
          )}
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
    [t("apps.about.scope"), m ? m.scope.map((s) => t(`apps.scope.${s}`)).join(", ") : none],
  ];
  if (m?.homepage) rows.push([t("apps.about.homepage"), <span className="break-all">{m.homepage}</span>]);
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm whitespace-pre-line">{m?.description || m?.summary || data.entry.summary || t("apps.noSummary")}</p>
      <Facts rows={rows} />
    </div>
  );
}

/** O que cada tipo de item vira aqui. */
function itemTarget(item: AppItem): string {
  if (item.type === "preset" || item.type === "template") return item.name ?? item.id;
  return item.id;
}

function Items({ manifest }: { manifest: AppManifest }) {
  const { t } = useTranslation();
  if (manifest.items.length === 0) return <p className="text-muted-fg text-sm">{t("apps.items.empty")}</p>;
  return (
    <ul aria-label={t("apps.detail.items")} className="border-line divide-line flex flex-col divide-y rounded-lg border text-sm">
      {manifest.items.map((item) => (
        <li key={`${item.type}/${item.id}`} className="flex flex-col gap-0.5 p-3">
          <span className="font-medium">{itemTarget(item)}</span>
          <span className="text-muted-fg text-xs">
            {t(`apps.itemType.${item.type}`)} · {t(`apps.becomes.${item.type}`)}
          </span>
        </li>
      ))}
    </ul>
  );
}

function Asks({ manifest }: { manifest: AppManifest }) {
  const { t } = useTranslation();
  const ceiling = manifest.permissions.agents_default ?? "read_only";
  return (
    <div className="flex flex-col gap-3">
      <PermissionFacts permissions={manifest.permissions} ceiling={ceiling} />
      <section aria-label={t("apps.asks.secrets")} className="flex flex-col gap-1 text-sm">
        <h3 className="font-medium">{t("apps.asks.secrets")}</h3>
        {manifest.secrets.length === 0 ? (
          <p className="text-muted-fg">{t("apps.none")}</p>
        ) : (
          <ul className="list-disc pl-5">
            {manifest.secrets.map((s) => <li key={s.id}><code className="font-mono text-xs">{s.id}</code> · {s.label}</li>)}
          </ul>
        )}
        <p className="text-muted-fg text-xs">{t("apps.asks.secretsHint")}</p>
      </section>
      {manifest.config.length > 0 && (
        <section aria-label={t("apps.asks.config")} className="flex flex-col gap-1 text-sm">
          <h3 className="font-medium">{t("apps.asks.config")}</h3>
          <ul className="list-disc pl-5">
            {manifest.config.map((c) => <li key={c.id}>{c.label} {c.required && <span className="text-muted-fg">({t("apps.required")})</span>}</li>)}
          </ul>
        </section>
      )}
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
            <span className="font-medium tabular-nums">{v.version}</span>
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
