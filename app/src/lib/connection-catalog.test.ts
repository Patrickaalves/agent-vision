import { expect, test } from "vitest";
import type { PluginInfo } from "@/api";
import { connectionCatalog } from "@/lib/connection-catalog";

const plugin = (id: string, enabled: boolean) => ({
  id, enabled, status: enabled ? "enabled" : "disabled",
  manifest: { contributes: { connections: [{ label: id, name: id, transport: { kind: "http", url: `https://${id}.com/mcp` } }] } },
}) as unknown as PluginInfo;

test("o catálogo tem as sugestões dos plugins ligados", () => {
  const labels = (plugins?: PluginInfo[]) => connectionCatalog(plugins).map((e) => e.label);
  expect(labels()).toEqual([]);
  expect(labels([plugin("GitHub", true), plugin("Jira", false)])).toEqual(["GitHub"]);
  expect(connectionCatalog([plugin("GitHub", true)]).find((e) => e.label === "GitHub")).toMatchObject({
    id: "GitHub:GitHub", input: { name: "GitHub", enabled: true, transport: { url: "https://GitHub.com/mcp" } },
  });
});
