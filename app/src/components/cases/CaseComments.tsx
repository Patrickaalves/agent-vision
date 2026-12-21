// Comentários do chamado: um resumo na coluna da direita (à vista em qualquer etapa e aba) e a conversa inteira
// num painel grande que abre por cima, com imagens e o campo de comentar no rodapé. a conversa do item na fonte (Azure DevOps, GitHub), para acompanhar e responder
// sem sair do app. Os comentários que um agent publica pela fonte também aparecem aqui.
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLinkIcon, Maximize2Icon, MessageSquarePlusIcon, RefreshCwIcon, SendIcon, XIcon } from "lucide-react";
import { Drawer, DrawerBackdrop, DrawerContent, DrawerTitle } from "@ui-sdk/react/drawer";
import { Button } from "@ui-sdk/react/button";
import { Textarea } from "@ui-sdk/react/textarea";
import { toast } from "@ui-sdk/react/toast";
import { api, type CaseView, type IntegrationProvider } from "@/api";
import { PRIMARY } from "@/components/bots/BotsArea";
import { WorkItemMarkdown } from "@/components/WorkItemMarkdown";
import { Comment } from "@/components/work-items/WorkItemDetail";
import { dateTimeShort } from "@/lib/format";
import { externalHttpsUrl, openExternal } from "@/lib/links";

/** De quanto em quanto tempo a aba aberta relê o item, para acompanhar quem respondeu. */
const FOLLOW_MS = 60_000;

const sourceName = (provider: string) => (provider === "azure_devops" ? "Azure DevOps" : provider === "github" ? "GitHub" : provider);

/** O texto do comentário numa linha de resumo: sem imagens nem marcação, que a prévia não mostra. */
const preview = (text: string) => text.replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/[*_`#>]/g, "").replace(/\s+/g, " ").trim();

const ICON = "text-muted-fg h-7 w-7 border-transparent bg-transparent p-0 shadow-none";

/** Bloco da coluna da direita: vale para o chamado inteiro. */
export function CaseComments({ item, className }: { item: CaseView; className: string }) {
  const { t } = useTranslation();
  const links = item.links.filter((l) => l.provider);
  const [picked, setPicked] = useState(links[0]?.id);
  const link = links.find((l) => l.id === picked) ?? links[0];
  if (!link) return null;
  return (
    <section aria-label={t("cases.comments.title")} className={className}>
      {links.length > 1 && (
        <div role="group" aria-label={t("cases.comments.pick")} className="flex flex-wrap gap-1">
          {links.map((l) => (
            <Button key={l.id} aria-pressed={l.id === link.id} className="aria-pressed:bg-muted px-2 py-0.5 text-xs" onClick={() => setPicked(l.id)}>#{l.id}</Button>
          ))}
        </div>
      )}
      <Summary key={link.id} caseId={item.id} provider={link.provider as IntegrationProvider} id={link.id} url={link.url} />
    </section>
  );
}

type Source = { caseId: string; provider: IntegrationProvider; id: string; url: string };

function useCaseItem(caseId: string, id: string) {
  const queryKey = ["cases", caseId, "item", id];
  return { queryKey, query: useQuery({ queryKey, queryFn: () => api.caseItem(caseId, id), refetchInterval: FOLLOW_MS, staleTime: 30_000, retry: false }) };
}

function Summary(source: Source) {
  const { t } = useTranslation();
  const { caseId, provider, id } = source;
  const { query } = useCaseItem(caseId, id);
  const [open, setOpen] = useState<false | "read" | "write">(false);
  const data = query.data?.item;
  const last = data?.comments.at(-1);
  return (
    <>
      <div className="flex items-center gap-1">
        <div className="min-w-0 flex-1">
          <h2 className="flex items-center gap-1.5 text-sm font-semibold">
            {t("cases.comments.title")}
            {data && data.comments.length > 0 && <span className="bg-muted rounded-pill px-1.5 text-xs font-normal tabular-nums">{data.comments.length}</span>}
          </h2>
          <p className="text-muted-fg truncate text-xs">{t("cases.comments.where", { id, source: sourceName(provider) })}</p>
        </div>
        <Button aria-label={t("cases.comments.refresh")} title={t("cases.comments.refresh")} className={ICON} disabled={query.isFetching} onClick={() => void query.refetch()}>
          <RefreshCwIcon aria-hidden className={query.isFetching ? "size-3.5 animate-spin" : "size-3.5"} />
        </Button>
        <Button aria-label={t("cases.comments.expand")} title={t("cases.comments.expand")} className={ICON} onClick={() => setOpen("read")}>
          <Maximize2Icon aria-hidden className="size-3.5" />
        </Button>
      </div>
      {query.isError && <p role="alert" className="text-failed text-xs break-words">{t("cases.comments.error", { error: query.error.message })}</p>}
      {query.isPending && <p className="text-muted-fg text-sm">{t("cases.comments.loading")}</p>}
      {data && !last && <p className="text-muted-fg text-sm">{t("cases.comments.empty")}</p>}
      {last && (
        <button type="button" onClick={() => setOpen("read")} aria-label={t("cases.comments.lastBy", { author: last.author ?? t("workItems.unknownAuthor") })}
          className="border-line hover:bg-muted flex flex-col gap-0.5 rounded-md border px-2.5 py-2 text-left">
          <span className="flex items-baseline justify-between gap-2 text-xs">
            <span className="truncate font-semibold">{last.author ?? t("workItems.unknownAuthor")}</span>
            {last.created_at && <time dateTime={last.created_at} className="text-muted-fg shrink-0 tabular-nums">{dateTimeShort(last.created_at)}</time>}
          </span>
          <span className="line-clamp-3 text-sm">{preview(last.body) || t("cases.comments.imageOnly")}</span>
        </button>
      )}
      <div className="flex flex-wrap gap-2">
        {data && data.comments.length > 1 && <Button className="text-xs" onClick={() => setOpen("read")}>{t("cases.comments.all", { count: data.comments.length })}</Button>}
        <Button className="text-xs" onClick={() => setOpen("write")}><MessageSquarePlusIcon aria-hidden className="size-3.5" /> {t("cases.comments.new")}</Button>
      </div>
      <Drawer side="right" open={open !== false} onOpenChange={(value) => { if (!value) setOpen(false); }}>
        <DrawerBackdrop className="bg-fg/15" />
        <DrawerContent className="bg-bg text-fg flex h-dvh w-[min(100vw,56rem)] max-w-full flex-col text-left">
          {open !== false && <Conversation {...source} writing={open === "write"} onClose={() => setOpen(false)} />}
        </DrawerContent>
      </Drawer>
    </>
  );
}

/** A conversa inteira, do mais antigo ao mais novo como num chat, com o campo de comentar no rodapé. */
function Conversation({ caseId, provider, id, url, writing, onClose }: Source & { writing: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { queryKey, query } = useCaseItem(caseId, id);
  const data = query.data?.item;
  const [text, setText] = useState("");
  const [confirming, setConfirming] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const source = sourceName(provider);
  const comments = data?.comments ?? [];
  // Abre no mais novo, e desce de novo quando chega um comentário.
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [comments.length]);
  const publish = useMutation({
    mutationFn: () => api.commentOnCase(caseId, id, text),
    onSuccess: () => {
      toast.success(t("cases.comments.published", { id }));
      setText("");
      setConfirming(false);
      void qc.invalidateQueries({ queryKey });
    },
  });
  const link = externalHttpsUrl(data?.url || url);
  const projectId = query.data?.project_id;
  const images = projectId ? { projectId, provider, id } : null;
  return (
    <>
      <header className="border-line flex items-center gap-2 border-b px-4 py-3">
        <div className="min-w-0 flex-1">
          <DrawerTitle className="text-base font-semibold">{t("cases.comments.title")}{comments.length > 0 && ` (${comments.length})`}</DrawerTitle>
          <p className="text-muted-fg truncate text-xs">#{id} · {data?.title ?? ""}</p>
        </div>
        {link && (
          <Button className="text-xs" onClick={() => void openExternal(link.href)}>
            <ExternalLinkIcon aria-hidden className="size-3.5" /> {t("cases.comments.open", { source })}
          </Button>
        )}
        <Button aria-label={t("cases.comments.refresh")} title={t("cases.comments.refresh")} className={ICON} disabled={query.isFetching} onClick={() => void query.refetch()}>
          <RefreshCwIcon aria-hidden className={query.isFetching ? "size-4 animate-spin" : "size-4"} />
        </Button>
        <Button aria-label={t("cases.comments.close")} title={t("cases.comments.close")} className={ICON} onClick={onClose}>
          <XIcon aria-hidden className="size-4" />
        </Button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        {query.isError && <p role="alert" className="text-failed text-sm break-words">{t("cases.comments.error", { error: query.error.message })}</p>}
        {query.isPending && <p className="text-muted-fg text-sm">{t("cases.comments.loading")}</p>}
        {data && comments.length === 0 && <p className="text-muted-fg text-sm">{t("cases.comments.empty")}</p>}
        <ol className="flex flex-col gap-3">
          {comments.map((comment, i) => (
            <li key={`${comment.created_at}-${i}`}>
              <Comment comment={comment}><WorkItemMarkdown text={comment.body} source={images} /></Comment>
            </li>
          ))}
        </ol>
        {data && data.comments.length >= 10 && <p className="text-muted-fg mt-3 text-xs">{t("cases.comments.limit", { source })}</p>}
        <div ref={end} />
      </div>
      <form aria-label={t("cases.comments.write")} className="border-line flex flex-col gap-2 border-t px-4 py-3" onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) setConfirming(true);
      }}>
        <Textarea autoFocus={writing} aria-label={t("cases.comments.write")} placeholder={t("cases.comments.placeholder")} value={text} rows={3}
          onChange={(e) => { setText(e.target.value); setConfirming(false); }} />
        {publish.isError && <p role="alert" className="text-failed text-xs break-words">{publish.error.message}</p>}
        {confirming ? (
          <div role="alert" className="border-waiting flex flex-wrap items-center gap-2 rounded-md border px-3 py-2">
            <span className="flex-1 text-sm">{t("cases.comments.confirm", { id, source })}</span>
            <Button onClick={() => setConfirming(false)}>{t("cases.comments.cancel")}</Button>
            <Button className={PRIMARY} disabled={publish.isPending} onClick={() => publish.mutate()}>{t("cases.comments.yes")}</Button>
          </div>
        ) : (
          <div className="flex items-center justify-end">
            <Button type="submit" className={PRIMARY} disabled={!text.trim()}>
              <SendIcon aria-hidden className="size-4" /> {t("cases.comments.publish")}
            </Button>
          </div>
        )}
      </form>
    </>
  );
}
