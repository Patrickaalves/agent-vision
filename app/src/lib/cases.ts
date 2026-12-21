import type { CaseDetail, CaseEdit, CaseForm, CaseLink, CaseSettings, CaseStage, CaseView } from "@/api";

/** A etapa de quem terminou (`cases::DONE` no core). */
export const DONE = "done";
/** A coluna dos itens da fonte que ainda não são chamados; não é uma etapa. */
export const ENTRY = "entry";
export const CASE_FILTERS = ["all", "you", "others"] as const;
export type CaseFilter = (typeof CASE_FILTERS)[number];

/** Id de uma etapa, um passo, um tipo ou um campo criado na configuração. */
export const newId = () => `s-${crypto.randomUUID().slice(0, 8)}`;

/** Só os do projeto do Quadro e os que casam com a busca (título, objetivo, campos do tipo e números dos itens). */
export const casesOnBoard = (cases: readonly CaseView[], projectId: string | undefined, q: string | undefined) =>
  cases.filter((item) => (!projectId || item.project_id === projectId)
    && (!q || plain([item.title, item.goal, ...item.details.map((d) => d.text), ...item.links.map((l) => `#${l.id}`)].join(" ")).includes(plain(q))));

export const filterCases = (cases: CaseView[], filter: CaseFilter) =>
  filter === "all" ? cases : cases.filter((item) => item.waiting?.who === filter && item.stage !== DONE);

/** Os passos cumpridos da etapa atual. Concluído: os de todas. */
export function caseProgress(item: CaseView) {
  const steps = item.stage === DONE ? item.stages.flatMap((s) => s.steps) : item.stages.find((s) => s.id === item.stage)?.steps ?? [];
  return { done: steps.filter((s) => s.done).length, total: steps.length };
}

/** A próxima etapa do tipo do chamado (`item.stages` já vem só com as dele). */
export const nextStage = (item: CaseView): string | null => {
  const at = item.stages.findIndex((s) => s.id === item.stage);
  return at < 0 ? null : item.stages[at + 1]?.id ?? DONE;
};

/** As etapas por que um tipo passa; sem lista, todas. */
export const stagesOf = (settings: CaseSettings, kind: string): CaseStage[] => {
  const only = settings.kinds.find((k) => k.id === kind)?.stages ?? [];
  return only.length === 0 ? settings.stages : settings.stages.filter((stage) => only.includes(stage.id));
};

/** A edição do chamado inteiro a partir do que ele tem: o daemon recebe todos os campos. */
export const editOf = (item: CaseView, patch: Partial<CaseEdit>): CaseEdit =>
  ({ title: item.title, links: item.links, waiting: item.waiting, goal: item.goal, details: item.details, project_id: item.project_id, ...patch });

export const formOf = (settings: CaseSettings, kind: string): CaseForm | undefined =>
  (settings.kinds.find((k) => k.id === kind) ?? settings.kinds[0])?.form;

/** Os campos do tipo com o texto de cada um; `kept` são respostas de campos que a configuração não tem mais. */
export const detailsOf = (form: CaseForm | undefined, texts: Record<string, string>, kept: CaseDetail[] = []): CaseDetail[] => {
  const fields = form?.fields ?? [];
  return [
    ...fields.map(({ id, name }) => ({ id, name, text: texts[id] ?? "" })).filter(({ text }) => text.trim()),
    ...kept.filter(({ id }) => !fields.some((field) => field.id === id)),
  ];
};

const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Nome de pasta para um trabalho sem número. */
export const folderSlug = (title: string) => plain(title).replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);

const items = (item: CaseView) => item.links.map((link) => `#${link.id}`).join(", ");

/** O pedido sugerido da etapa com os dados do chamado. Trecho sem valor sai sem deixar sobra. */
export function fillPrompt(prompt: string, item: CaseView, stageFolder: string): string {
  const folder = item.path ? [item.path, stageFolder].filter(Boolean).join("/") : "";
  return prompt
    .replace(/ ?\(\{items\}\)/g, items(item) && ` (${items(item)})`)
    .replaceAll("{items}", items(item))
    .replaceAll("{title}", item.title)
    .replaceAll("{goal}", item.goal)
    .replaceAll("{folder}/", folder && `${folder}/`)
    .replaceAll("{folder}", folder)
    .replace(/ {2,}/g, " ")
    .trim();
}

/** O que o chamado preenche nas entradas de um workflow ou de um app, pelo nome da entrada. */
export function knownInputs(item: CaseView, context: string): (name: string) => string | undefined {
  const values: [RegExp, string][] = [
    [/^(titulo|title|chamado|case)$/, item.title],
    [/^(pasta|folder|diretorio)$/, item.path ?? ""],
    [/^(contexto|context|historico)$/, context],
    [/^(itens|items)$/, items(item)],
    [/^(id|numero|number|item)$/, item.links[0]?.id ?? ""],
    [/^(url|link)$/, item.links[0]?.url ?? ""],
    [/^(objetivo|goal)$/, item.goal],
  ];
  return (name) => values.find(([pattern]) => pattern.test(plain(name)))?.[1] || undefined;
}

/** Quando o chamado entrou na etapa atual. */
export const stageSince = (item: CaseView) => item.moves.at(-1)?.at ?? item.created_at;

/** Números (`123`, `AB#123`, `#123`) e endereços que terminam num número, na ordem digitada e sem repetir. */
export function parseLinks(text: string): CaseLink[] {
  const links: CaseLink[] = [];
  for (const word of text.split(/[\s,;]+/)) {
    const url = /^https?:\/\//.test(word) ? word : "";
    const id = url ? /\/(\d+)\/?(?:[?#].*)?$/.exec(url)?.[1] : /^(?:[A-Za-z]*#)?(\d+)$/.exec(word)?.[1];
    if (id && !links.some((link) => link.id === id)) links.push({ provider: null, id, url });
  }
  return links;
}

/** O chamado que já tem o item da fonte, se houver. */
export const linkedItem = (cases: readonly CaseView[], provider: string, id: string, url: string) =>
  cases.find((item) => item.links.some((link) => link.id === id && (link.provider === null || link.provider === provider) && (!link.url || !url || link.url === url)));
