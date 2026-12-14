import { expect, test } from "vitest";
import { exportSettings, importSettings } from "@/lib/settings-profiles";
import { DEFAULT_SETTINGS } from "@/lib/user-settings";

test("o JSON transfere as preferências sem código de shader nem conta local", () => {
  const settings = { ...DEFAULT_SETTINGS, titleCounts: false, claudeAccount: "conta-local", terminalShaderCode: "glsl-local" };
  const file = exportSettings(settings);
  expect(file).not.toMatch(/conta-local|glsl-local/);
  const patch = importSettings(file);
  expect({ ...settings, titleCounts: true, ...patch }).toEqual(settings);
  const data = JSON.parse(file);
  data.settings.terminalShaderCode = "glsl-externo";
  data.settings.claudeAccount = "outra";
  expect(importSettings(JSON.stringify(data))).toEqual(patch);
});

test("importação rejeita arquivos desconhecidos e não aplica parcialmente valores inválidos", () => {
  for (const data of [null, {}, { format: "av.settings", version: 1, settings: { theme: "dark", autonomy: "x" } }]) {
    expect(() => importSettings(JSON.stringify(data))).toThrow();
  }
});
