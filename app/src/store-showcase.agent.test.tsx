import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, type Collection, type InstalledPackage, type PackageItem, type PackagePage, type PlannedItem, type PluginInfo, type StorePackage, type StoreView } from "@/api";
import { THEME_VARS } from "@/lib/package-themes";
import { createAppRouter } from "@/router";
import { resetSettingsTest, saved, setupDaemon } from "@/test/settings-app";

// A vitrine: a entrada da loja, a página de um pacote, as coleções e o que mudou numa versão nova.

const both = (pt: string, en = pt) => ({ pt, en });
const shot = (name: string) => ({ light: { sha256: `${name}-claro`, size: 9 }, dark: { sha256: `${name}-escuro`, size: 9 }, alt: both(`O print ${name}`) });
const page = (extra: Partial<PackagePage> = {}): PackagePage =>
  ({ about: both("Serve para isto."), uses: [], example: null, cover: null, shots: [], changes: [{ version: "1.0.0", date: "2026-12-30", notes: [both("Primeira versão.")] }], ...extra });
const base = { version: "1.0.0", author: "agent-vision", license: "MIT", size: 9_000, needs_app: null, installed: null, update: false };
const asks = { network: false, scopes: ["projects:read"], max_autonomy: null, command: ["/usr/bin/node", "../main.ts"] };
const gitItem = (extra: Partial<typeof asks> = {}): PackageItem =>
  ({ id: "git", name: both("Git"), type: "plugin", path: "plugin", asks: { ...asks, ...extra }, offers: { tools: false, events: false, screens: ["Git"], places: ["settings_section"], icon: "git_branch" } });
const git: StorePackage = {
  ...base, id: "git-plugin", sha256: "g1", name: both("Git"), summary: both("O grafo."), items: [gitItem()],
  page: page({ uses: [both("Veja a diferença.")], cover: { kind: "image", image: shot("capa") }, shots: [shot("grafo")] }),
};
const commits: StorePackage = {
  ...base, id: "commits-skill", sha256: "c1", name: both("Commits"), summary: both("Mensagens no padrão."), items: [{ id: "commits", name: both("Commits"), type: "skill", path: "commits", files: ["SKILL.md"] }],
  page: page({ example: { ask: both("Faz o commit."), answer: both("fix: limita o cupom") }, cover: { kind: "text", before: both("ajustes"), title: both("fix: cupom"), text: both("Motivo") }, changes: [{ version: "1.0.0", date: "2026-12-31", notes: [both("Nasceu.")] }] }),
};
const colors = Object.fromEntries(Object.keys(THEME_VARS).map((key) => [key, ["oklch(0.9 0.01 240)", "oklch(0.2 0.02 250)"]])) as Record<string, [string, string]>;
const look = (id: string, name: string, sha256: string): StorePackage => ({ ...base, id, sha256, name: both(name), summary: both(name), items: [{ id: "um", name: both(name), type: "theme", colors }], page: page() });
const [snow, desert] = [look("snow-theme", "Neve", "s1"), look("desert-theme", "Deserto", "d1")];
const collection = (id: string, name: string, ...ids: string[]): Collection =>
  ({ id, name: both(name), summary: both(`Resumo de ${name}`), about: both(`Sobre ${name}`), packages: ids.map((one) => ({ id: one, why: both(`Por que ${one}`) })) });

let store: StoreView;
let here: InstalledPackage[];
const plugin = (status: PluginInfo["status"]): PluginInfo => ({
  id: "git", status, enabled: status === "enabled", dir: "/plugins/git", has_settings: false, embedded: false, digest: "sha256:abc", content_changed: false, changes: [], actions: [], runtime: "not_started",
  manifest: { id: "git", name: "Git", version: "1.0.0", api: 1, command: asks.command, contributes: { tools: false, events: false }, permissions: { network: false, scopes: asks.scopes } },
} as unknown as PluginInfo);

beforeEach(() => {
  setupDaemon();
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:arte" }));
  // O jsdom não tem.
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
  localStorage.setItem("av.settings", JSON.stringify({ language: "pt-BR", theme: "light" }));
  here = [];
  store = {
    state: "ready", generated_at: "2026-12-31T00:00:00Z", checked_at: null, error: null, packages: [commits, desert, git, snow],
    featured: [{ id: "git-plugin", title: both("Veja o que mudou"), text: both("Sem abrir o terminal.") }, { id: "snow-theme", title: null, text: null }],
    collections: [collection("kit", "Kit de revisão", "git-plugin", "commits-skill"), collection("terras", "Terras", "snow-theme", "desert-theme")],
  };
  vi.spyOn(api, "store").mockImplementation(async () => ({ ...store, packages: store.packages.map((pkg) => ({ ...pkg, installed: here.find((other) => other.id === pkg.id)?.version ?? null })) }));
  vi.spyOn(api, "packages").mockImplementation(async () => here);
  vi.spyOn(api, "plugins").mockImplementation(async () => (here.some((pkg) => pkg.id === "git-plugin") ? [plugin("disabled")] : []));
  vi.spyOn(api, "storeImage").mockResolvedValue(new Blob(["x"]));
  vi.spyOn(api, "tryPackage").mockImplementation(async ({ id }) => ({ id, version: "1.0.0", items: [], files: {} }));
  const plan: PlannedItem = { id: "commits", target: "commits", change: "create", mine: null, twin: null, files: [{ path: "SKILL.md", before: null, after: "Siga o padrão." }] };
  vi.spyOn(api, "planPackage").mockImplementation(async ({ id }) => ({ id, version: "1.0.0", items: [plan] }));
  vi.spyOn(api, "installPackage").mockImplementation(async ({ id }) => {
    const { page: _, needs_app: __, update: ___, size: ____, ...pkg } = store.packages.find((other) => other.id === id)!;
    const record: InstalledPackage = { ...pkg, installed_at: "2026-12-31T00:00:00Z", placed: id === "commits-skill" ? [{ item: "commits", target: "commits", hash: "h" }] : [] };
    here = [...here, record];
    return record;
  });
});
afterEach(() => {
  resetSettingsTest();
  document.getElementById("av-package-themes")?.remove();
});

function open(path = "/store") {
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RouterProvider router={router} /></QueryClientProvider>);
  return router;
}
const press = (name: string | RegExp, inside: HTMLElement = document.body) => fireEvent.click(within(inside).getByRole("button", { name }));

test("a entrada tem os destaques, as coleções e as novidades, e o filtro deixa só a lista", async () => {
  open();
  const featured = within(await screen.findByRole("region", { name: "Em destaque" }));
  expect(featured.getByRole("article", { name: "Veja o que mudou" }).textContent).toContain("Sem abrir o terminal.");
  // Sem título próprio, vale o nome do pacote.
  expect(featured.getByRole("article", { name: "Neve" })).toBeTruthy();
  const collections = within(screen.getByRole("region", { name: "Coleções" }));
  expect(collections.getAllByRole("listitem").map((one) => one.getAttribute("aria-label"))).toEqual(["Kit de revisão", "Terras"]);
  const news = within(screen.getByRole("region", { name: "Novidades" })).getAllByRole("button").map((one) => one.textContent);
  expect(news[0]).toContain("Commits");
  expect(news[0]).toContain("novo em 31/12");

  fireEvent.click(screen.getByRole("radio", { name: "Plugins" }));
  await waitFor(() => expect(screen.queryByRole("region", { name: "Em destaque" })).toBeNull());
  expect(screen.queryByRole("region", { name: "Novidades" })).toBeNull();
  expect(screen.getByRole("listitem", { name: "Git" }).textContent).toContain("Aparece em: Tela própria, Página nas Configurações");
});

test("a página do pacote conta para que serve, mostra os prints no modo do app e volta para onde a pessoa estava", async () => {
  const router = open("/store?collection=kit");
  press("Ver Git de perto", await screen.findByRole("listitem", { name: "Git" }));
  expect((await screen.findByRole("heading", { level: 1, name: "Git" })).ownerDocument.activeElement?.textContent).toBe("Git");
  expect(screen.getByRole("region", { name: "Para que serve" }).textContent).toContain("Serve para isto.Veja a diferença.");
  expect(screen.getByRole("region", { name: "O que mudou" }).textContent).toContain("Primeira versão.");
  expect(screen.getByRole("region", { name: "O que ele pede" }).textContent).toContain("Página nas Configurações");
  const shots = screen.getByRole("group", { name: "Prints" });
  press("O print grafo", shots);
  expect(await screen.findByRole("img", { name: "O print grafo" })).toBeTruthy();
  const asked = vi.mocked(api.storeImage).mock.calls.map(([sha256]) => sha256);
  expect(new Set(asked)).toEqual(new Set(["capa-claro", "grafo-claro"]));

  press("Voltar para Kit de revisão");
  await screen.findByRole("heading", { level: 1, name: "Kit de revisão" });
  press("Voltar para Loja");
  await screen.findByRole("heading", { level: 1, name: "Loja" });
  expect(router.state.location.search).not.toHaveProperty("collection");
});

test("no modo escuro, os prints são os escuros", async () => {
  localStorage.setItem("av.settings", JSON.stringify({ language: "pt-BR", theme: "dark" }));
  open("/store?item=git-plugin");
  await waitFor(() => expect(api.storeImage).toHaveBeenCalledWith("capa-escuro"));
  expect(api.storeImage).not.toHaveBeenCalledWith("capa-claro");
});

test("uma coleção se lê de uma vez, entra um por um e diz o que falta para cada pacote valer", async () => {
  open("/store?collection=kit");
  await screen.findByRole("heading", { level: 1, name: "Kit de revisão" });
  expect(screen.getByText("Por que git-plugin")).toBeTruthy();
  expect(screen.getByText("1 texto que os agents seguem")).toBeTruthy();
  expect(screen.getByText("1 plugin que roda no seu computador")).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox", { name: "Incluir Git" }));
  press("Instalar 1 pacote");
  let review = await screen.findByRole("dialog", { name: "Instalar 1 pacote?" });
  expect(within(review).queryByRole("region", { name: /Vai rodar no seu computador/ })).toBeNull();
  press("Cancelar", review);
  fireEvent.click(screen.getByRole("checkbox", { name: "Incluir Git" }));

  press("Instalar 2 pacotes");
  review = await screen.findByRole("dialog", { name: "Instalar 2 pacotes?" });
  const runs = within(review).getByRole("region", { name: "Vai rodar no seu computador, depois que você ligar" });
  expect(runs.textContent).toContain("Sem rede · ");
  expect(runs.textContent).toContain("/usr/bin/node ../main.ts");
  fireEvent.click(await within(review).findByRole("button", { name: "Ler o texto" }));
  expect(await within(review).findByText("Siga o padrão.")).toBeTruthy();
  expect(api.installPackage).not.toHaveBeenCalled();

  // O segundo falha: o primeiro fica, e tentar de novo pega só o que falta.
  const works = vi.mocked(api.installPackage).getMockImplementation()!;
  vi.mocked(api.installPackage).mockImplementationOnce(works).mockRejectedValueOnce(new Error("sem conexão"));
  press("Instalar 2 pacotes", review);
  expect((await within(review).findByRole("alert")).textContent).toContain("Commits não entrou: sem conexão");
  press("Instalar 1 pacote", review);
  const done = await screen.findByRole("dialog", { name: "2 pacotes instalados" });
  expect(vi.mocked(api.installPackage).mock.calls.map(([wanted]) => wanted.id)).toEqual(["git-plugin", "commits-skill", "commits-skill"]);
  expect(within(await within(done).findByRole("listitem", { name: "Git" })).getByText("Confira as permissões e ligue.")).toBeTruthy();
  expect(await within(within(done).getByRole("listitem", { name: "Git" })).findByRole("button")).toBeTruthy();
  press("Escolher onde vale", within(done).getByRole("listitem", { name: "Commits" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "2 pacotes instalados" })).toBeNull());
  expect(await screen.findByRole("dialog", { name: "Configurações" })).toBeTruthy();
});

test("a coleção que só muda a aparência se experimenta junta, e manter instala os que faltam", async () => {
  here = [{ ...snow, installed_at: "2026-12-31T00:00:00Z", placed: [] }];
  store.collections = [collection("terras", "Terras", "snow-theme", "desert-theme")];
  open("/store?collection=terras");
  await screen.findByRole("heading", { level: 1, name: "Terras" });
  expect((screen.getByRole("checkbox", { name: "Incluir Neve" }) as HTMLButtonElement).getAttribute("aria-disabled") ?? String((screen.getByRole("checkbox", { name: "Incluir Neve" }) as HTMLButtonElement).disabled)).toBe("true");
  press("Experimentar");
  const bar = await screen.findByRole("region", { name: "Prévia da loja" });
  expect(bar.textContent).toContain("Experimentando Deserto.");
  press("Manter", bar);
  await waitFor(() => expect(saved().preset).toBe("pkg:desert-theme/um"));
  expect(vi.mocked(api.installPackage).mock.calls.map(([wanted]) => wanted.id)).toEqual(["desert-theme"]);
});

test.each([
  ["o mesmo", {}, "Pede o mesmo que antes", false],
  ["algo a mais", { scopes: ["projects:read", "tasks:write"] }, "Esta versão pede algo a mais, e só roda depois que você aprovar.", true],
] as const)("a versão nova de um plugin que pede %s conta o que mudou antes de entrar", async (_, extra, text, shows) => {
  here = [{ ...git, items: [gitItem()], installed_at: "2026-12-31T00:00:00Z", placed: [] }];
  const changes = [["1.10.0", "Ficou mais rápido."], ["1.2.0", "Ganhou busca."], ["1.0.0", "Nasceu."]].map(([version, note]) => ({ version: version!, date: "2026-12-31", notes: [both(note!)] }));
  store.packages = [{ ...git, version: "1.10.0", sha256: "g2", update: true, items: [gitItem({ ...extra, scopes: [...((extra as { scopes?: readonly string[] }).scopes ?? asks.scopes)] })], page: page({ changes }) }];
  open("/store?tab=installed");
  press("Atualizar", await screen.findByRole("listitem", { name: "Git" }));
  const dialog = await screen.findByRole("dialog", { name: "Atualizar Git para a 1.10.0?" });
  const changed = within(dialog).getByRole("region", { name: "O que mudou" });
  expect(changed.textContent).toContain("Ficou mais rápido.");
  expect(changed.textContent).toContain("Ganhou busca.");
  expect(changed.textContent).not.toContain("Nasceu.");
  expect(dialog.textContent).toContain(text);
  expect(within(dialog).queryByRole("region", { name: "O que ele pede" }) !== null).toBe(shows);
  expect(api.installPackage).not.toHaveBeenCalled();
  press("Atualizar", dialog);
  await waitFor(() => expect(api.installPackage).toHaveBeenCalledWith({ id: "git-plugin", sha256: "g2", language: "pt", replace: [] }));
});
