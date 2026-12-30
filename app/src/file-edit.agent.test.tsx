import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { api, ApiError } from "@/api";
import { CenterEditorSplit } from "@/components/CenterEditorSplit";
import { useShortcutDispatcher } from "@/lib/actions";
import "@/lib/app-actions";
import i18n from "@/lib/i18n";
import { DRAFTS_KEY, resetFileDrafts } from "@/lib/file-drafts";
import { openCenterFile, TaskWorkspaceProvider, useWorkspaceStore } from "@/lib/task-workspace";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const PATH = "src/a.ts";
let disk: { text: string; revision: string } | null;
let save: ReturnType<typeof vi.spyOn>;
let client: QueryClient;

function Open() {
  const store = useWorkspaceStore();
  useShortcutDispatcher();
  return <button onClick={() => openCenterFile(store, "p1", PATH, "view")}>abrir</button>;
}

function show() {
  client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <TaskWorkspaceProvider><CenterEditorSplit><Open /></CenterEditorSplit></TaskWorkspaceProvider>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "abrir" }));
}

const editor = (name = `Editar ${PATH}`) => screen.findByRole<HTMLTextAreaElement>("textbox", { name });
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const reread = () => client.invalidateQueries({ queryKey: ["project-file"] });
async function edit(text: string) {
  fireEvent.click(await screen.findByRole("button", { name: "Editar" }));
  fireEvent.change(await editor(), { target: { value: text } });
}

beforeEach(async () => {
  await i18n.changeLanguage("pt-BR");
  disk = { text: "um\n", revision: "r1" };
  vi.spyOn(api, "projects").mockResolvedValue([{ id: "p1", name: "app", path: "/dev/app", created_at: "2026-01-01T00:00:00Z" }] as never);
  vi.spyOn(api, "projectChanges").mockResolvedValue(null);
  vi.spyOn(api, "projectFile").mockImplementation(async () => {
    if (!disk) throw new ApiError("arquivo indisponível", 404);
    return disk;
  });
  save = vi.spyOn(api, "saveProjectFile").mockImplementation(async (_id, _path, file) => {
    if (file.revision !== disk?.revision) throw new ApiError("o arquivo mudou no disco", 409);
    disk = { text: file.text, revision: `r${Number(disk?.revision.slice(1) ?? 8) + 1}` };
    return { revision: disk.revision };
  });
});

test("abre em leitura, edita pelo botão e salva com Ctrl+S sobre a versão lida", async () => {
  show();
  expect((await editor(`Ver ${PATH}`)).readOnly).toBe(true);
  await edit("dois\n");
  const field = await editor();
  expect(screen.getByRole("img", { name: "Alterações por salvar" })).toBeTruthy();
  field.focus();
  fireEvent.keyDown(field, { key: "s", code: "KeyS", ctrlKey: true });
  expect(await screen.findByText("Arquivo salvo")).toBeTruthy();
  expect(save.mock.calls).toEqual([["p1", PATH, { text: "dois\n", revision: "r1" }]]);
  expect(screen.queryByRole("img", { name: "Alterações por salvar" })).toBeNull();

  // Sem nada mudado, a tecla não grava de novo; desfazer tudo também deixa de ser edição.
  fireEvent.keyDown(field, { key: "s", code: "KeyS", ctrlKey: true });
  fireEvent.change(field, { target: { value: "três" } });
  fireEvent.change(field, { target: { value: "dois\n" } });
  expect(button("Salvar").disabled).toBe(true);
  expect(save).toHaveBeenCalledTimes(1);
  fireEvent.click(button("Parar de editar"));
  expect((await editor(`Ver ${PATH}`)).readOnly).toBe(true);
});

test("a mudança de outro programa aparece ao lado da edição, e só a escolha do usuário a sobrescreve", async () => {
  show();
  await edit("minha\n");
  disk = { text: "do agent\n", revision: "r5" };
  // Salvar antes da releitura: o daemon recusa e a tela mostra as duas versões.
  fireEvent.click(button("Salvar"));
  expect(await screen.findByText(/mudou no disco enquanto você editava/)).toBeTruthy();
  expect((await screen.findByTestId("diff-original")).textContent).toBe("do agent\n");
  expect(button("Salvar").disabled).toBe(true);
  fireEvent.click(button("Manter a minha"));
  expect((await editor()).value).toBe("minha\n");
  fireEvent.click(button("Salvar"));
  await screen.findByText("Arquivo salvo");
  expect(save.mock.calls.at(-1)).toEqual(["p1", PATH, { text: "minha\n", revision: "r5" }]);

  await edit("outra\n").catch(() => fireEvent.change(screen.getByRole("textbox"), { target: { value: "outra\n" } }));
  disk = { text: "de novo\n", revision: "r9" };
  await reread();
  fireEvent.click(await screen.findByRole("button", { name: "Usar a versão do disco" }));
  await waitFor(async () => expect((await editor()).value).toBe("de novo\n"));
});

test("sem edição, o arquivo aberto para editar acompanha o disco", async () => {
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Editar" }));
  await editor();
  disk = { text: "do agent\n", revision: "r2" };
  await reread();
  await waitFor(async () => expect((await editor()).value).toBe("do agent\n"));
  expect(screen.queryByRole("alert")).toBeNull();
});

test("o arquivo excluído do disco é criado de novo ao salvar", async () => {
  show();
  await edit("minha\n");
  disk = null;
  await reread();
  await screen.findByText(/excluído do disco/);
  save.mockResolvedValueOnce({ revision: "r2" });
  fireEvent.click(button("Salvar"));
  await waitFor(() => expect(save.mock.calls).toEqual([["p1", PATH, { text: "minha\n" }]]));
});

test("a edição volta ao reabrir o app, e fechar a aba pergunta antes de perdê-la", async () => {
  show();
  await edit("minha\n");
  window.dispatchEvent(new Event("pagehide"));
  cleanup();
  resetFileDrafts();
  show();
  expect((await editor()).value).toBe("minha\n");

  const tabs = screen.getByRole("tablist", { name: "Arquivos abertos" });
  fireEvent.click(within(tabs).getByRole("button", { name: "Fechar a.ts" }));
  const dialog = await screen.findByRole("alertdialog", { name: "Fechar com alterações por salvar?" });
  disk = { text: "do agent\n", revision: "r7" };
  fireEvent.click(within(dialog).getByRole("button", { name: "Salvar" }));
  expect(await within(dialog).findByText(/Volte ao arquivo para comparar/)).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Descartar" }));
  await waitFor(() => expect(screen.queryByRole("region", { name: "Arquivos abertos" })).toBeNull());
  window.dispatchEvent(new Event("pagehide"));
  expect(localStorage.getItem(DRAFTS_KEY)).toBeNull();
  expect(disk.text).toBe("do agent\n");
});
