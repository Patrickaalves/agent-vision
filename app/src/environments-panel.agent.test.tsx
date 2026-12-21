import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import { api, type Connector, type EnvironmentSettings } from "@/api";
import { EnvironmentsPanel } from "@/components/settings/EnvironmentsPanel";
import { EMPTY_ENVIRONMENT } from "@/lib/environments";
import i18n from "@/lib/i18n";

const settings: EnvironmentSettings = {
  argocd: false, argocd_server: "", aws: true, opensearch: false, opensearch_url: "", postman: false,
  pipeline: { snapshot_workflow: "", deploy_workflow: "", deploy_input: "" },
  environments: [{ ...EMPTY_ENVIRONMENT, name: "teste", aws_profile: "antigo" }],
};

const show = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><EnvironmentsPanel /></QueryClientProvider>);

afterEach(() => vi.restoreAllMocks());

test("o perfil da AWS é escolhido entre os da CLI, sem perder o que já estava salvo", async () => {
  await i18n.changeLanguage("pt-BR");
  const view = { settings, connectors: [{ connector: "aws" as Connector, binary: "aws", path: "/usr/bin/aws" }] };
  vi.spyOn(api, "environments").mockResolvedValue(view);
  vi.spyOn(api, "awsProfiles").mockResolvedValue(["time-dev", "time-prod"]);
  const save = vi.spyOn(api, "saveEnvironments").mockImplementation(async (value) => ({ ...view, settings: value }));
  show();
  fireEvent.click(await screen.findByRole("combobox", { name: "Perfil da AWS" }));
  expect(await screen.findByRole("option", { name: "antigo" })).toBeTruthy();
  fireEvent.click(screen.getByRole("option", { name: "time-dev" }));
  fireEvent.click(screen.getByRole("button", { name: "Salvar ambientes" }));
  await waitFor(() => expect(save).toHaveBeenCalledWith({ ...settings, environments: [{ ...settings.environments[0], aws_profile: "time-dev" }] }));
});

test("detectar preenche o rascunho, e só salvar grava", async () => {
  await i18n.changeLanguage("pt-BR");
  const view = { settings: { ...settings, environments: [] }, connectors: [{ connector: "aws" as Connector, binary: "aws", path: null }] };
  vi.spyOn(api, "environments").mockResolvedValue(view);
  const found = { ...EMPTY_ENVIRONMENT, name: "qa", argocd_project: "qa-{product}" };
  vi.spyOn(api, "detectEnvironments").mockResolvedValue({ environments: [found], errors: ["o OpenSearch não respondeu"] });
  const save = vi.spyOn(api, "saveEnvironments").mockImplementation(async (value) => ({ ...view, settings: value }));
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Detectar ambientes" }));
  expect(await screen.findByRole("group", { name: "qa" })).toBeTruthy();
  expect(screen.getByRole("status").textContent).toContain("1 ambiente encontrado");
  expect(screen.getByRole("alert").textContent).toContain("OpenSearch");
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Salvar ambientes" }));
  await waitFor(() => expect(save).toHaveBeenCalledWith({ ...view.settings, environments: [found] }));
});

test("sem a lista de perfis, o nome é digitado", async () => {
  await i18n.changeLanguage("pt-BR");
  vi.spyOn(api, "environments").mockResolvedValue({ settings, connectors: [{ connector: "aws", binary: "aws", path: null }] });
  const list = vi.spyOn(api, "awsProfiles");
  show();
  expect(((await screen.findByRole("textbox", { name: "Perfil da AWS" })) as HTMLInputElement).value).toBe("antigo");
  expect(list).not.toHaveBeenCalled();
});
