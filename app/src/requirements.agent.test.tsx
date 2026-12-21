import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import { api, type RequirementsReport } from "@/api";
import { Requirements } from "@/components/Requirements";
import i18n from "@/lib/i18n";

const show = (props: Parameters<typeof Requirements>[0]) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><Requirements {...props} /></QueryClientProvider>);

afterEach(() => vi.restoreAllMocks());

const report: RequirementsReport = {
  os: "linux",
  problems: [],
  programs: [
    {
      program: "postman", found: false, why: ["Roda as coleções da pasta do chamado."],
      install: "npm install -g postman-cli", docs: "https://learning.postman.com/docs/postman-cli/postman-cli-installation/",
      needed_by: [{ kind: "skill", name: "teste-api-postman" }, { kind: "workflow", name: "chamado-validar-api" }],
    },
    { program: "gh", found: true, path: "/usr/bin/gh", why: [], needed_by: [{ kind: "skill", name: "github-cli" }] },
  ],
};

test("o programa que falta aparece com quem pede, o comando para copiar e o guia", async () => {
  await i18n.changeLanguage("pt-BR");
  const check = vi.spyOn(api, "checkRequirements").mockResolvedValue(report);
  show({ skills: ["teste-api-postman", "github-cli"], workflows: ["chamado-validar-api"], project: "p1" });
  expect(await screen.findByText("Falta 1 programa")).toBeTruthy();
  expect(check).toHaveBeenCalledWith({ skills: ["github-cli", "teste-api-postman"], workflows: ["chamado-validar-api"], project: "p1" });
  expect(screen.getByText("skill teste-api-postman · workflow chamado-validar-api")).toBeTruthy();
  expect(screen.getByText("npm install -g postman-cli")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Copiar o comando de instalação do postman" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Guia de instalação" })).toBeTruthy();
  // O instalado não ocupa espaço: só o que falta vira linha.
  expect(screen.queryByText("/usr/bin/gh")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Conferir de novo" }));
  await waitFor(() => expect(check).toHaveBeenCalledTimes(2));
});

test("com tudo instalado, uma linha só; sem skill nem workflow, nada pergunta ao daemon", async () => {
  await i18n.changeLanguage("pt-BR");
  const check = vi.spyOn(api, "checkRequirements").mockResolvedValue({ ...report, programs: [report.programs[1]] });
  const { unmount } = show({ skills: ["github-cli"] });
  expect(await screen.findByText("Instalados: gh")).toBeTruthy();
  unmount();
  show({});
  expect(check).toHaveBeenCalledTimes(1);
});
