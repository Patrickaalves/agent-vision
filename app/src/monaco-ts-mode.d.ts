// O Monaco publica este módulo sem tipos. Ele liga a análise de TypeScript, que `CodeEditor.tsx` adia até a primeira edição.
declare module "monaco-editor/languages/features/typescript/tsMode" {
  import type { typescript } from "monaco-editor";
  export function setupTypeScript(defaults: typescript.LanguageServiceDefaults): void;
  export function setupJavaScript(defaults: typescript.LanguageServiceDefaults): void;
}
