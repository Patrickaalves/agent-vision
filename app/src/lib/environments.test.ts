import { expect, test } from "vitest";
import type { Builds, EnvironmentSettings } from "@/api";
import { EMPTY_ENVIRONMENT, hasCommit, headIsBuilt, logEnvironments, logText, mergeEnvironments, versionOrigin } from "./environments";

const head = "8a8baa59894a722d1cadcab2ac2b8dd0e9931208";
const old = "cedefa41894a722d1cadcab2ac2b8dd0e9931208";
const run = (sha: string, conclusion = "success") => ({ id: 1, title: "", status: "completed", conclusion, sha, url: "", created_at: null, tag: null });
const builds: Builds = { head, snapshots: [run(old)], deploys: [], errors: [] };

test("a versão é ligada ao commit pelo SHA da tag", () => {
  expect(hasCommit("6.0.1-x-8A8BAA59-SNAPSHOT", head)).toBe(true);
  expect(hasCommit("6.0.1-8a8b", head)).toBe(false);
  expect(versionOrigin("6-8a8baa59", builds)).toBe("head");
  expect(versionOrigin("6-cedefa41", builds)).toBe("branch");
  expect(versionOrigin("6.0.1", builds)).toBeNull();
  expect(headIsBuilt(builds)).toBe(false);
  expect(headIsBuilt({ ...builds, snapshots: [run(head)] })).toBe(true);
  expect(headIsBuilt({ ...builds, snapshots: [run(head, "failure")] })).toBe(false);
});

test("só ambientes com o campo da fonte, e só com o conector ligado", () => {
  const settings = { argocd: true, aws: false, opensearch: true, environments: [{ ...EMPTY_ENVIRONMENT, name: "a", argocd_project: "p", aws_profile: "x" }, { ...EMPTY_ENVIRONMENT, name: "b", log_index: "i" }] } as EnvironmentSettings;
  expect(logEnvironments(settings, "argocd").map((e) => e.name)).toEqual(["a"]);
  expect(logEnvironments(settings, "opensearch").map((e) => e.name)).toEqual(["b"]);
  expect(logEnvironments(settings, "aws")).toEqual([]);
});

test("a evidência começa pela consulta", () => {
  expect(logText({ command: "argocd app logs a", more: false, lines: [{ at: null, level: "error", origin: "pod", text: "caiu" }] })).toBe("argocd app logs a\n\nerror pod caiu");
});

test("o detectado completa o que falta sem mudar o que o usuário preencheu", () => {
  const env = (over: Partial<typeof EMPTY_ENVIRONMENT>) => ({ ...EMPTY_ENVIRONMENT, ...over });
  const merged = mergeEnvironments(
    [env({ name: "QA", argocd_project: "meu", deploy_value: "qa-1" }), env({})],
    [env({ name: "qa", argocd_project: "qa-{product}", aws_profile: "time-qa" }), env({ name: "prod", production: true })],
  );
  expect(merged).toEqual([env({ name: "QA", argocd_project: "meu", deploy_value: "qa-1", aws_profile: "time-qa" }), env({ name: "prod", production: true })]);
});
