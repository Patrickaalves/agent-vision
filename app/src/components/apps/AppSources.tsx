import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangleIcon, PlusIcon, RefreshCwIcon, ShieldCheckIcon, StoreIcon, Trash2Icon } from "lucide-react";
import {
  AlertDialog, AlertDialogBackdrop, AlertDialogClose, AlertDialogContent, AlertDialogDescription, AlertDialogTitle,
} from "@ui-sdk/react/alert-dialog";
import { Button } from "@ui-sdk/react/button";
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import type { AppSource, AppSourceState, SourceInput, TrustLevel } from "@/api";
import { PRIMARY } from "@/components/bots/BotsArea";
import { appsPerSource } from "@/lib/app-store";
import { useAddAppSource, useAppCatalog, useAppSources, useRefreshAppSource, useRemoveAppSource, useSetAppSourceTrusted } from "@/lib/daemon/apps";
import { cx } from "@/lib/cx";
import { relative } from "@/lib/format";
import { useNow } from "@/hooks/use-now";

/** O nível da fonte, com a cor do tema: `official` em destaque, `community` neutro. */
export function TrustPill({ trust }: { trust: TrustLevel }) {
  const { t } = useTranslation();
  return (
    <span className={cx(
      "rounded-pill border px-2 text-xs leading-5 font-medium",
      trust === "official" && "border-primary text-primary",
      trust === "trusted" && "border-line text-fg",
      trust === "community" && "border-line bg-muted text-muted-fg",
    )}>
      {t(`apps.trust.${trust}`)}
    </span>
  );
}

/**
 * As fontes de apps: o catálogo oficial embutido (sempre presente, sem rede) e as cadastradas. Fonte nova entra como
 * comunidade; confiar ou não é escolha da pessoa. A autenticação é só o nome do segredo no cofre, nunca o valor.
 */
export function AppSources() {
  const { t } = useTranslation();
  const sources = useAppSources();
  const trusted = useSetAppSourceTrusted();
  const remove = useRemoveAppSource();
  const reread = useRefreshAppSource();
  const catalog = useAppCatalog();
  const now = useNow(60_000);
  const [removing, setRemoving] = useState<AppSource>();
  const [trusting, setTrusting] = useState<AppSource>();
  const list = sources.data ?? [];
  const counts = appsPerSource(catalog.data?.apps ?? []);
  const stateOf = (name: string): AppSourceState | undefined => catalog.data?.sources.find((s) => s.name === name);

  return (
    <div className="flex flex-col gap-4">
      {sources.isError ? (
        <p role="alert" className="text-failed text-sm">{sources.error.message}</p>
      ) : sources.isPending ? (
        <p role="status" className="av-shimmer text-muted-fg text-sm">{t("apps.loading")}</p>
      ) : list.length === 0 ? (
        <p className="text-muted-fg text-sm">{t("apps.sources.empty")}</p>
      ) : (
        <ul aria-label={t("apps.tab.sources")} className="border-line divide-line flex flex-col divide-y rounded-lg border">
          {list.map((source) => {
            const official = source.trust === "official";
            return (
              <li key={source.name} aria-label={source.name} className="flex flex-wrap items-start justify-between gap-2 p-3">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="flex items-center gap-2 font-medium">
                    <StoreIcon aria-hidden className="text-muted-fg size-4 shrink-0" />
                    <span className="truncate">{source.name}</span>
                    <TrustPill trust={source.trust} />
                  </span>
                  <span className="text-muted-fg text-xs break-all">
                    {official ? t("apps.origin.builtin") : source.location}
                    {source.auth && ` · ${t("apps.sources.authBy", { vault: source.auth.vault })}`}
                  </span>
                  <SourceStatus state={stateOf(source.name)} apps={counts[source.name] ?? 0} now={now} />
                </div>
                <div className="flex shrink-0 flex-wrap gap-2">
                  <Button aria-label={t("apps.sources.readNowLabel", { name: source.name })} disabled={reread.isPending && reread.variables === source.name}
                    onClick={() => reread.mutate(source.name)}>
                    <RefreshCwIcon aria-hidden className={cx("size-4", reread.isPending && reread.variables === source.name && "animate-spin motion-reduce:animate-none")} />
                    <span>{t("apps.sources.readNow")}</span>
                  </Button>
                {!official && (
                  <>
                    <Button
                      aria-label={t(source.trust === "trusted" ? "apps.sources.untrustLabel" : "apps.sources.trustLabel", { name: source.name })}
                      disabled={trusted.isPending}
                      onClick={() => setTrusting(source)}
                    >
                      <ShieldCheckIcon aria-hidden className="size-4" />
                      <span>{t(source.trust === "trusted" ? "apps.sources.untrust" : "apps.sources.trust")}</span>
                    </Button>
                    <Button aria-label={t("apps.sources.removeLabel", { name: source.name })} className="text-failed" onClick={() => setRemoving(source)}>
                      <Trash2Icon aria-hidden className="size-4" /> <span>{t("apps.remove")}</span>
                    </Button>
                  </>
                )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {(trusted.isError || remove.isError || reread.isError) && (
        <p role="alert" className="text-failed text-sm">{(trusted.error ?? remove.error ?? reread.error)?.message}</p>
      )}
      <p className="text-muted-fg text-xs">{t("apps.sources.footnote")}</p>
      {trusting && (
        <TrustDialog source={trusting} apps={counts[trusting.name] ?? 0} onClose={() => setTrusting(undefined)}
          onConfirm={() => trusted.mutate({ name: trusting.name, trusted: trusting.trust !== "trusted" })} />
      )}
      <AddSource />
      {removing && (
        <AlertDialog open onOpenChange={(open) => { if (!open) setRemoving(undefined); }}>
          <AlertDialogBackdrop />
          <AlertDialogContent className="modal-confirm">
            <div className="space-y-1">
              <AlertDialogTitle className="text-lg font-semibold">{t("apps.sources.removeTitle", { name: removing.name })}</AlertDialogTitle>
              <AlertDialogDescription className="text-muted-fg text-sm">{t("apps.sources.removeDescription")}</AlertDialogDescription>
            </div>
            <div className="flex justify-end gap-2">
              <AlertDialogClose>{t("apps.cancel")}</AlertDialogClose>
              <AlertDialogClose value="confirm" className="text-failed" onClick={() => remove.mutate(removing.name)}>
                {t("apps.removeConfirm")}
              </AlertDialogClose>
            </div>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </div>
  );
}

/** Como a fonte respondeu na última leitura do catálogo. */
function SourceStatus({ state, apps, now }: { state?: AppSourceState; apps: number; now: number }) {
  const { t } = useTranslation();
  if (!state) return <span className="text-muted-fg text-xs">{t("apps.sources.notRead")}</span>;
  if (state.error) {
    return (
      <span className="text-failed flex items-start gap-1 text-xs break-words">
        <AlertTriangleIcon aria-hidden className="mt-0.5 size-3 shrink-0" /> {t("apps.sources.down", { error: state.error })}
      </span>
    );
  }
  return (
    <span className="text-muted-fg text-xs">
      {t("apps.sources.apps", { count: apps })}
      {state.store?.name && ` · ${state.store.name}`}
      {state.fetched_at && ` · ${t("apps.sources.readAt", { when: relative(state.fetched_at, now) })}`}
      {state.from_cache && ` · ${t("apps.sources.cached")}`}
      {state.warnings.length > 0 && ` · ${t("apps.sources.warnings", { count: state.warnings.length })}`}
    </span>
  );
}

/** Confiar ou voltar para comunidade: diz o que muda e, para confiar, pede o nome da fonte digitado. */
function TrustDialog({ source, apps, onConfirm, onClose }: { source: AppSource; apps: number; onConfirm: () => void; onClose: () => void }) {
  const { t } = useTranslation();
  const [typed, setTyped] = useState("");
  const trusting = source.trust !== "trusted";
  return (
    <AlertDialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <AlertDialogBackdrop />
      <AlertDialogContent className="modal-confirm">
        <div className="space-y-2">
          <AlertDialogTitle className="text-lg font-semibold">
            {t(trusting ? "apps.sources.trustTitle" : "apps.sources.untrustTitle", { name: source.name })}
          </AlertDialogTitle>
          <AlertDialogDescription className="text-muted-fg text-sm">
            {t(trusting ? "apps.sources.trustDescription" : "apps.sources.untrustDescription", { count: apps })}
          </AlertDialogDescription>
          {trusting && (
            <Field>
              <FieldLabel>{t("apps.sources.typeName", { name: source.name })}</FieldLabel>
              <Input value={typed} autoComplete="off" spellCheck={false} onChange={(e) => setTyped(e.currentTarget.value)} />
            </Field>
          )}
        </div>
        <div className="flex justify-end gap-2">
          <AlertDialogClose>{t("apps.cancel")}</AlertDialogClose>
          <AlertDialogClose value="confirm" disabled={trusting && typed.trim() !== source.name} onClick={onConfirm}>
            {t(trusting ? "apps.sources.trustConfirm" : "apps.sources.untrust")}
          </AlertDialogClose>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function AddSource() {
  const { t } = useTranslation();
  const add = useAddAppSource();
  const [name, setName] = useState("");
  const [location, setLocation] = useState("");
  const [header, setHeader] = useState("");
  const [vault, setVault] = useState("");
  const submit = () => {
    const input: SourceInput = { name: name.trim(), location: location.trim() };
    // Sem cabeçalho, o padrão `Authorization: Bearer <segredo>`; com ele, o cabeçalho leva só o segredo.
    if (vault.trim()) {
      input.auth = header.trim()
        ? { header: header.trim(), vault: vault.trim() }
        : { header: "Authorization", scheme: "Bearer", vault: vault.trim() };
    }
    add.mutate(input, {
      onSuccess: () => {
        setName("");
        setLocation("");
        setHeader("");
        setVault("");
      },
    });
  };
  return (
    <form
      aria-label={t("apps.sources.add")}
      className="border-line flex flex-col gap-3 rounded-lg border p-3"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <h3 className="text-sm font-medium">{t("apps.sources.add")}</h3>
      <p className="text-muted-fg text-xs">{t("apps.sources.addHint")}</p>
      <div className="grid gap-3 md:grid-cols-2">
        <Field>
          <FieldLabel>{t("apps.sources.name")}</FieldLabel>
          <Input value={name} onChange={(e) => setName(e.currentTarget.value)} autoComplete="off" />
        </Field>
        <Field>
          <FieldLabel>{t("apps.sources.location")}</FieldLabel>
          <Input value={location} onChange={(e) => setLocation(e.currentTarget.value)} autoComplete="off" spellCheck={false} />
        </Field>
        <Field>
          <FieldLabel>{t("apps.sources.vault")}</FieldLabel>
          <Input value={vault} onChange={(e) => setVault(e.currentTarget.value)} autoComplete="off" spellCheck={false} />
          <FieldDescription>{t("apps.sources.vaultHint")}</FieldDescription>
        </Field>
        <Field>
          <FieldLabel>{t("apps.sources.header")}</FieldLabel>
          <Input value={header} placeholder="Authorization" onChange={(e) => setHeader(e.currentTarget.value)} autoComplete="off" spellCheck={false} />
        </Field>
      </div>
      {add.isError && <p role="alert" className="text-failed text-sm">{add.error.message}</p>}
      <div className="flex justify-end">
        <Button type="submit" className={PRIMARY} disabled={!name.trim() || !location.trim() || add.isPending}>
          <PlusIcon aria-hidden className="size-4" /> <span>{t("apps.sources.addConfirm")}</span>
        </Button>
      </div>
    </form>
  );
}
