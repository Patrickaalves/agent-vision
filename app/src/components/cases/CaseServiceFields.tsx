// Os campos de um serviço do chamado com sugestões (aba Ambientes): repositório dos projetos desta máquina e dos links,
// branches do git local ou do GitHub, e imagem com produto pelo ArgoCD. Tudo aceita texto livre: a sugestão só
// preenche. As regras ficam em `crates/core/src/case_services.rs`.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Autocomplete,
  AutocompleteContent,
  AutocompleteEmpty,
  AutocompleteInput,
  AutocompleteItem,
  AutocompleteLabel,
  AutocompleteList,
} from "@ui-sdk/react/autocomplete";
import type { CaseService, ImageSuggestion, RepoSuggestion } from "@/api";
import { CopyButton } from "@/components/CopyButton";
import { useImageSuggestions, useRemoteBranches } from "@/lib/daemon/environments";

/** Separa imagem e produto no valor de uma sugestão: a mesma imagem pode servir a dois produtos. */
const SEP = "\u001f";

function SuggestField({ label, value, placeholder, onChange, onOpen, empty, children }: {
  label: string;
  value: string;
  placeholder?: string;
  onChange: (value: string, chosen: string | null) => void;
  onOpen?: () => void;
  empty: string;
  children: React.ReactNode;
}) {
  return (
    // A raiz do Autocomplete não renderiza elemento; o div imita o layout do Field.
    <div className="flex min-w-0 flex-col gap-[calc(var(--ui-spacing)*1.5)]">
      <Autocomplete value={value} openOnFocus onValueChange={(next, details) => onChange(next, details.item?.value ?? null)}
        onOpenChange={(open) => open && onOpen?.()}>
        <AutocompleteLabel>{label}</AutocompleteLabel>
        <AutocompleteInput placeholder={placeholder} spellCheck={false} className="w-full font-mono text-sm" />
        <AutocompleteContent>
          <AutocompleteEmpty>{empty}</AutocompleteEmpty>
          <AutocompleteList className="max-h-64 overflow-y-auto">{children}</AutocompleteList>
        </AutocompleteContent>
      </Autocomplete>
    </div>
  );
}

export function ServiceFields({ caseId, service, repos, onChange }: {
  caseId: string;
  service: CaseService;
  repos: RepoSuggestion[];
  onChange: (patch: Partial<CaseService>) => void;
}) {
  const { t } = useTranslation();
  const repo = service.repo.trim();
  const known = repos.find((r) => r.repo.toLowerCase() === repo.toLowerCase());
  // O GitHub só é consultado quando a lista de branches abre e o repositório não tem pasta nesta máquina.
  const [askBranches, setAskBranches] = useState(false);
  const [askImages, setAskImages] = useState(false);
  const remote = useRemoteBranches(caseId, repo, askBranches && !known?.branches.length);
  const images = useImageSuggestions(caseId, repo, askImages);
  const branches = known?.branches.length ? known.branches : remote.data?.branches ?? [];
  const found: ImageSuggestion[] = images.data?.images ?? [];
  const products = [...new Set(found.map((i) => i.product))];

  const branchEmpty = !repo.includes("/") ? t("env.suggest.chooseRepo")
    : remote.isFetching ? t("env.suggest.loadingBranches") : remote.data?.error ?? t("env.suggest.noBranches");
  const imageEmpty = !repo.includes("/") ? t("env.suggest.chooseRepo")
    : images.isFetching ? t("env.suggest.loadingImages") : images.data?.error ? t("env.suggest.argocd", { error: images.data.error }) : t("env.suggest.noImages");
  const origin = (r: RepoSuggestion) => t(`env.suggest.${r.origin}`);

  return (
    <>
      <SuggestField label={t("env.services.repo")} value={service.repo} placeholder="dono/repositorio" empty={t("env.suggest.noRepos")}
        onChange={(value) => onChange({ repo: value })}>
        {repos.map((r) => (
          <AutocompleteItem key={r.repo} value={r.repo} label={r.repo} keywords={[r.project ?? ""]} className="flex flex-col items-start gap-0.5">
            <span className="font-mono text-sm">{r.repo}</span>
            <span className="text-muted-fg text-xs">{[origin(r), r.project, r.current_branch].filter(Boolean).join(" · ")}</span>
          </AutocompleteItem>
        ))}
      </SuggestField>
      <SuggestField label={t("env.services.branch")} value={service.branch} placeholder="bugfix/ab-123" empty={branchEmpty}
        onOpen={() => setAskBranches(true)} onChange={(value) => onChange({ branch: value })}>
        {branches.map((b) => (
          <AutocompleteItem key={b} value={b} label={b} className="flex items-baseline gap-2">
            <span className="font-mono text-sm">{b}</span>
            {b === known?.current_branch && <span className="text-muted-fg text-xs">{t("env.suggest.current")}</span>}
          </AutocompleteItem>
        ))}
      </SuggestField>
      <SuggestField label={t("env.services.image")} value={service.image} placeholder="org/nome" empty={imageEmpty}
        onOpen={() => setAskImages(true)}
        onChange={(value, chosen) => {
          const [image, product] = chosen?.split(SEP) ?? [];
          onChange(product !== undefined && image === value ? { image, product } : { image: value });
        }}>
        {found.map((i) => (
          <AutocompleteItem key={`${i.image}${SEP}${i.product}`} value={`${i.image}${SEP}${i.product}`} label={i.image} keywords={[i.product, ...i.apps]}
            className="flex flex-col items-start gap-0.5">
            <span className="font-mono text-sm">{i.image}</span>
            <span className="text-muted-fg text-xs">{t("env.suggest.imageDetail", { product: i.product, project: i.project })}{i.apps.length > 0 && ` · ${i.apps.join(", ")}`}</span>
          </AutocompleteItem>
        ))}
      </SuggestField>
      <SuggestField label={t("env.services.product")} value={service.product} empty={imageEmpty} onOpen={() => setAskImages(true)}
        onChange={(value) => onChange({ product: value })}>
        {products.map((p) => <AutocompleteItem key={p} value={p} label={p}><span className="font-mono text-sm">{p}</span></AutocompleteItem>)}
      </SuggestField>
      {images.data?.login && (
        <div className="flex min-w-0 flex-col gap-1 sm:col-span-2" role="alert">
          <p className="text-waiting text-xs">{t("env.suggest.argocd", { error: images.data.error ?? "" })}</p>
          <p className="text-muted-fg text-xs">{t("env.suggest.login")}</p>
          <div className="flex items-center gap-2">
            <code className="bg-muted min-w-0 truncate rounded px-2 py-1 font-mono text-xs">{images.data.login}</code>
            <CopyButton text={images.data.login} label={t("env.suggest.copyLogin")} />
          </div>
        </div>
      )}
    </>
  );
}
