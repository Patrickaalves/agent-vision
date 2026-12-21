import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, type CaseView, type EnvironmentSettings, type Job, type RepoSuggestion } from "@/api";
import { CaseEnvironments } from "@/components/cases/CaseEnvironments";
import i18n from "@/lib/i18n";

const item = { id: "c1", title: "Api fora do portal", services: [], links: [], stages: [] } as unknown as CaseView;

const settings = {
  argocd: true, argocd_server: "", aws: false, opensearch: false, opensearch_url: "", postman: false,
  environments: [{ name: "arq", production: false, argocd_project: "arq-{product}", deploy_value: "", log_index: "", aws_profile: "", aws_region: "" }],
  pipeline: { snapshot_workflow: "package.yaml", deploy_workflow: "cd.yaml", deploy_input: "environment" },
} as EnvironmentSettings;

const repos: RepoSuggestion[] = [
  { repo: "dono/app", origin: "case", project_id: "p1", project: "app", current_branch: "bugfix/ab-1", branches: ["bugfix/ab-1", "main"] },
  { repo: "dono/sem-pasta", origin: "item", project_id: null, project: null, current_branch: null, branches: [] },
];

const show = () =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><CaseEnvironments item={item} stage="review" /></QueryClientProvider>);

beforeEach(async () => {
  await i18n.changeLanguage("pt-BR");
  vi.spyOn(api, "environments").mockResolvedValue({ settings, connectors: [] } as never);
  vi.spyOn(api, "caseServiceSuggestions").mockResolvedValue({ repos });
  vi.spyOn(api, "jobs").mockResolvedValue([]);
});
afterEach(() => vi.restoreAllMocks());

async function openDialog() {
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Adicionar serviço" }));
  return screen.findByRole("dialog");
}

test("as sugestões preenchem repositório, branch e, pelo ArgoCD, imagem e produto juntos", async () => {
  const branches = vi.spyOn(api, "caseServiceBranches").mockResolvedValue({ branches: ["develop"], error: null });
  const images = vi.spyOn(api, "caseServiceImages").mockResolvedValue({
    images: [{ image: "org/app", product: "erpx", environment: "arq", project: "arq-erpx", apps: ["app-arq"], exact: true }],
    error: null, login: null,
  });
  const save = vi.spyOn(api, "setCaseServices");
  const dialog = await openDialog();

  const repo = within(dialog).getByRole("combobox", { name: "Repositório no GitHub" }) as HTMLInputElement;
  fireEvent.focus(repo);
  fireEvent.click(await screen.findByRole("option", { name: /dono\/app.*deste chamado/ }));
  expect(repo.value).toBe("dono/app");

  // O projeto local já trouxe as branches: o GitHub não é consultado.
  const branch = within(dialog).getByRole("combobox", { name: "Branch" }) as HTMLInputElement;
  fireEvent.focus(branch);
  expect((await screen.findAllByRole("option")).map((o) => o.textContent)).toEqual(["bugfix/ab-1atual", "main"]);
  fireEvent.click(screen.getByRole("option", { name: /bugfix\/ab-1/ }));
  expect(branch.value).toBe("bugfix/ab-1");
  expect(branches).not.toHaveBeenCalled();

  const image = within(dialog).getByRole("combobox", { name: "Imagem, sem a tag" }) as HTMLInputElement;
  fireEvent.focus(image);
  fireEvent.click(await screen.findByRole("option", { name: /org\/app.*produto erpx/ }));
  expect(images).toHaveBeenCalledWith("c1", "dono/app");
  expect(image.value).toBe("org/app");
  expect((within(dialog).getByRole("combobox", { name: "Produto" }) as HTMLInputElement).value).toBe("erpx");
  expect(save).not.toHaveBeenCalled();
});

test("repositório sem pasta local busca as branches no GitHub; ArgoCD sem sessão mostra o login", async () => {
  const branches = vi.spyOn(api, "caseServiceBranches").mockResolvedValue({ branches: ["main", "feat/x"], error: null });
  vi.spyOn(api, "caseServiceImages").mockResolvedValue({ images: [], error: "sem sessão no argocd", login: "argocd login argo.exemplo --grpc-web --sso" });
  const dialog = await openDialog();
  const repo = within(dialog).getByRole("combobox", { name: "Repositório no GitHub" });
  fireEvent.change(repo, { target: { value: "dono/sem-pasta" } });
  fireEvent.focus(within(dialog).getByRole("combobox", { name: "Branch" }));
  expect(await screen.findByRole("option", { name: "feat/x" })).toBeTruthy();
  expect(branches).toHaveBeenCalledWith("c1", "dono/sem-pasta");

  fireEvent.focus(within(dialog).getByRole("combobox", { name: "Imagem, sem a tag" }));
  expect(await within(dialog).findByText("argocd login argo.exemplo --grpc-web --sso")).toBeTruthy();
});

test("pedir para a IA preenche o formulário com o porquê, sem salvar", async () => {
  const done = {
    id: "j1", kind: "cases.services.assist", target: "c1", status: "done", cancel_requested: false,
    result: { services: [{ repo: "dono/app", branch: "", image: "org/app", product: "erpx", why: "O resumo cita a API do app." }], dropped: ["repositório inválido: nada"] },
  } as unknown as Job;
  const assist = vi.spyOn(api, "assistCaseServices").mockResolvedValue(done);
  const save = vi.spyOn(api, "setCaseServices");
  const dialog = await openDialog();
  fireEvent.click(within(dialog).getByRole("button", { name: "Pedir para a IA" }));
  await waitFor(() => expect((within(dialog).getByRole("combobox", { name: "Repositório no GitHub" }) as HTMLInputElement).value).toBe("dono/app"));
  expect(assist.mock.calls[0][0]).toEqual({ id: "c1", repo: undefined });
  expect((within(dialog).getByRole("combobox", { name: "Produto" }) as HTMLInputElement).value).toBe("erpx");
  expect(within(dialog).getByText("O resumo cita a API do app.")).toBeTruthy();
  expect(within(dialog).getByText(/Revise; nada é salvo/)).toBeTruthy();
  expect(within(dialog).getByText("Ficou de fora: repositório inválido: nada")).toBeTruthy();
  expect(save).not.toHaveBeenCalled();
});
