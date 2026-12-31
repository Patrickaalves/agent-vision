import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, expect, test, vi } from "vitest";
import { api } from "@/api";
import { CenterEditorSplit } from "@/components/CenterEditorSplit";
import { KeymapSettings } from "@/components/KeymapSettings";
import { configureShortcuts } from "@/lib/actions";
import "@/lib/app-actions";
import i18n from "@/lib/i18n";
import { resetFileDrafts } from "@/lib/file-drafts";
import { openCenterFile, TaskWorkspaceProvider, useWorkspaceStore } from "@/lib/task-workspace";

const DOC = "docs/resumo.md";
const disk: Record<string, { text: string; revision: string; large?: boolean }> = {
  [DOC]: { text: '# Resumo\n\nVeja [as provas](#prova-1), [o outro](outro.md) e **isto**.\n\n![tela](img/a.png)\n\n<a id="prova-1"></a>\n## Prova\n', revision: "r1" },
  "docs/outro.md": { text: "# Outro\n", revision: "r1" },
  "avisos.md": { text: "> [!WARNING]\n> Do **GitHub**.\n\n> Do wiki.\n{.is-info}\n\n> - Em lista.\n\n{.is-danger}\n\n> Só citação.\n\n<details><summary>Legenda</summary>\n\n## Escondido\n\n</details>\n\n[ir](#escondido)\n", revision: "r1" },
  "refs.md": {
    text: "# Refs\n\nVeja [o guia][G] e ![capa][c].\n\n<p><a href=\"docs/outro.md#L3\">em bloco</a></p>\n\nE <a href=\"docs/outro.md\">no meio</a>, <a href=\"https://exemplo.com\">fora</a>.\n\n[![mini](a-mini.png)](docs/a.png)\n\n[g]: docs/outro.md\n[c]: capa.png\n",
    revision: "r1",
  },
  "grande.log": { text: "linha\n", revision: "r1", large: true },
};

let client: QueryClient;

function Open() {
  const store = useWorkspaceStore();
  return <>
    <button onClick={() => openCenterFile(store, "p1", DOC, "view")}>abrir</button>
    <button onClick={() => openCenterFile(store, "p1", DOC, "view", 3)}>abrir na linha</button>
    <button onClick={() => openCenterFile(store, "p1", "avisos.md", "view")}>abrir avisos</button>
    <button onClick={() => openCenterFile(store, "p1", "refs.md", "view")}>abrir refs</button>
    <button onClick={() => openCenterFile(store, "p1", DOC, "diff")}>abrir diff</button>
    <button onClick={() => openCenterFile(store, "p1", "grande.log", "view")}>abrir grande</button>
  </>;
}

const click = async (name: string) => fireEvent.click(await screen.findByRole("button", { name }));
const page = (path = DOC) => screen.findByRole("article", { name: `Visualização de ${path}` });

beforeEach(async () => {
  configureShortcuts({ keymap: {}, enabled: true });
  resetFileDrafts();
  await i18n.changeLanguage("pt-BR");
  vi.spyOn(api, "projects").mockResolvedValue([{ id: "p1", name: "app", path: "/dev/app", created_at: "2026-01-01T00:00:00Z" }] as never);
  vi.spyOn(api, "projectChanges").mockResolvedValue(null);
  vi.spyOn(api, "projectFile").mockImplementation(async (_id, path) => disk[path]!);
  client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <TaskWorkspaceProvider><CenterEditorSplit><Open /></CenterEditorSplit></TaskWorkspaceProvider>
    </QueryClientProvider>,
  );
});

test("o Markdown abre formatado, com as âncoras, os links e as imagens do projeto", async () => {
  const image = vi.spyOn(api, "projectFileImage").mockRejectedValue(new Error("sem imagem"));
  const jump = vi.fn();
  Element.prototype.scrollIntoView = jump;
  await click("abrir");
  const article = await page();
  expect(await screen.findByRole("heading", { level: 1, name: "Resumo" })).toBeTruthy();
  expect(article.textContent).not.toContain("**");
  await waitFor(() => expect(image).toHaveBeenCalledWith("p1", "docs/img/a.png"));
  await click("as provas");
  expect(jump).toHaveBeenCalledOnce();
  expect((jump.mock.contexts[0] as HTMLElement).id).toContain("prova-1");
  await click("o outro");
  expect(await page("docs/outro.md")).toBeTruthy();
});

test("Ver código e Editar mostram o texto; a visualização mostra o que ainda não foi salvo", async () => {
  await click("abrir");
  await page();
  await click("Ver código");
  expect(await screen.findByRole("textbox", { name: `Ver ${DOC}` })).toBeTruthy();
  await click("Visualizar");
  await page();
  await click("Editar");
  fireEvent.change(await screen.findByRole("textbox", { name: `Editar ${DOC}` }), { target: { value: "# Rascunho\n" } });
  await click("Visualizar");
  expect(await screen.findByRole("heading", { level: 1, name: "Rascunho" })).toBeTruthy();
});

test("aberto numa linha, mostra o código", async () => {
  await click("abrir na linha");
  expect(await screen.findByRole("textbox", { name: `Ver ${DOC}` })).toBeTruthy();
});

test("o arquivo grande abre só para ler", async () => {
  await click("abrir grande");
  expect(await screen.findByText("Arquivo grande: só leitura, sem cores.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Editar" })).toBeNull();
});

test("os destaques do GitHub e do Wiki.js têm tipo, e a âncora abre o bloco fechado", async () => {
  Element.prototype.scrollIntoView = vi.fn();
  await click("abrir avisos");
  const article = await page("avisos.md");
  const notes = await screen.findAllByRole("note");
  expect(notes.map((el) => [el.getAttribute("aria-label"), el.textContent?.trim()])).toEqual([
    ["Atenção", "Do GitHub."], ["Observação", "Do wiki."], ["Cuidado", "Em lista."],
  ]);
  expect([...article.querySelectorAll("blockquote")].map((el) => el.textContent?.trim())).toEqual(["Só citação."]);
  expect(article.textContent).not.toMatch(/is-info|is-danger|\[!/);
  const block = article.querySelector("details")!;
  expect([block.open, block.querySelector("summary")?.textContent]).toEqual([false, "Legenda"]);
  await click("ir");
  expect(block.open).toBe(true);
});

test("Ctrl + rodinha muda o tamanho só do arquivo, e o botão volta ao normal", async () => {
  await click("abrir na linha");
  const field = await screen.findByRole("textbox", { name: `Ver ${DOC}` });
  fireEvent.wheel(field, { deltaY: -100 });
  expect(field.dataset.zoom).toBe("100");
  expect(fireEvent.wheel(field, { deltaY: -100, ctrlKey: true })).toBe(false);
  // O touchpad manda muitos passos pequenos.
  for (let i = 0; i < 5; i++) fireEvent.wheel(field, { deltaY: -10, ctrlKey: true });
  await waitFor(() => expect(field.dataset.zoom).toBe("120"));
  await click("Visualizar");
  expect((await page()).parentElement!.style.getPropertyValue("--av-file-zoom")).toBe("1.2");
  await click("abrir grande");
  expect((await screen.findByRole("textbox", { name: "Ver grande.log" })).dataset.zoom).toBe("100");
  await click("abrir");
  await click("Texto em 120%. Voltar ao tamanho normal");
  expect((await page()).parentElement!.style.getPropertyValue("--av-file-zoom")).toBe("1");
});

test("o gesto da rodinha pode ser trocado, e o antigo deixa de valer", async () => {
  await click("abrir na linha");
  const field = await screen.findByRole("textbox", { name: `Ver ${DOC}` });
  configureShortcuts({ keymap: { "files.zoomIn": ["alt+wheelup"] }, enabled: true });
  // O Ctrl + rodinha volta a ser do navegador.
  expect(fireEvent.wheel(field, { deltaY: -100, ctrlKey: true })).toBe(true);
  expect(field.dataset.zoom).toBe("100");
  fireEvent.wheel(field, { deltaY: -100, altKey: true });
  await waitFor(() => expect(field.dataset.zoom).toBe("110"));
});

test("Configurações grava a rodinha com um modificador só nas ações que a aceitam", () => {
  const change = vi.fn();
  render(<KeymapSettings value={{}} onChange={change} />);
  const record = (name: string) => fireEvent.click(screen.getByRole("button", { name: `Mudar o atalho de ${name}` }));
  record("Aumentar o texto do arquivo");
  fireEvent.wheel(document.body, { deltaY: -100 });
  expect(change).not.toHaveBeenCalled();
  fireEvent.wheel(document.body, { deltaY: -100, altKey: true });
  expect(change).toHaveBeenCalledExactlyOnceWith({ "files.zoomIn": ["alt+wheelup"] });
  record("Salvar arquivo");
  fireEvent.wheel(document.body, { deltaY: -100, altKey: true });
  expect(change).toHaveBeenCalledOnce();
});

test("links e imagens por referência e os <a> do HTML partem da pasta do arquivo", async () => {
  const image = vi.spyOn(api, "projectFileImage").mockRejectedValue(new Error("sem imagem"));
  for (const name of ["o guia", "em bloco", "no meio"]) {
    await click("abrir refs");
    await page("refs.md");
    await click(name);
    if (name === "em bloco") expect(await screen.findByRole("textbox", { name: "Ver docs/outro.md" })).toBeTruthy();
    else expect(await screen.findByRole("tab", { name: /outro\.md/, selected: true })).toBeTruthy();
  }
  expect(image).toHaveBeenCalledWith("p1", "capa.png");
});

test("a miniatura com link para uma imagem amplia a imagem do link, sem abrir uma aba", async () => {
  URL.createObjectURL = vi.fn(() => "blob:x");
  URL.revokeObjectURL = vi.fn();
  const image = vi.spyOn(api, "projectFileImage").mockResolvedValue(new Blob(["x"], { type: "image/png" }) as never);
  await click("abrir refs");
  await page("refs.md");
  await click("Ampliar mini");
  expect(await screen.findByRole("dialog")).toBeTruthy();
  expect(image).toHaveBeenCalledWith("p1", "docs/a.png");
  expect(screen.queryByRole("tab", { name: /a\.png/, hidden: true })).toBeNull();
});

test("Editar a partir do diff mostra o texto, mesmo com a visualização escolhida antes", async () => {
  vi.spyOn(api, "projectChanges").mockResolvedValue({
    files: [{ path: DOC, change: "modified", additions: 1, deletions: 0, binary: false, truncated: false, patch: "@@ -1 +1 @@\n+a" }], omitted: 0,
  } as never);
  vi.spyOn(api, "projectFileBase").mockResolvedValue("# Antes\n" as never);
  await click("abrir");
  await page();
  await click("Ver código");
  await click("Visualizar");
  await page();
  await click("abrir diff");
  await click("Editar");
  expect(await screen.findByRole("textbox", { name: `Editar ${DOC}` })).toBeTruthy();
});

test("a página volta ao ponto em que estava ao trocar de aba", async () => {
  // Como no navegador: fora da tela, a rolagem é zero.
  const kept = new WeakMap<Element, number>();
  const native = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")!;
  Object.defineProperty(Element.prototype, "scrollTop", {
    configurable: true,
    get(this: Element) { return this.isConnected ? kept.get(this) ?? 0 : 0; },
    set(this: Element, value: number) { kept.set(this, value); },
  });
  try {
    await click("abrir");
    (await page()).scrollTop = 240;
    await click("abrir grande");
    await screen.findByRole("textbox", { name: "Ver grande.log" });
    await click("abrir");
    expect((await page()).scrollTop).toBe(240);
  } finally { Object.defineProperty(Element.prototype, "scrollTop", native); }
});

test("sem o projeto no app, o editor do centro sai da tela", async () => {
  await click("abrir");
  await page();
  client.setQueryData(["projects"], []);
  await waitFor(() => expect(screen.queryByRole("region", { name: "Arquivos abertos" })).toBeNull());
  expect(screen.queryByRole("article")).toBeNull();
});
