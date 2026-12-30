import { PluginError, run } from "./av-plugin-sdk.ts";
import { catalog, Explorer, UI_URI } from "./tools.ts";

let explorer: Explorer;

void run({
  initialize(_, init) {
    explorer = new Explorer(init.data_dir);
    return { name: "Explorador de arquivos" };
  },
  panel(_, request, screen) {
    if (!screen || request.id !== "files") throw PluginError.invalidParams("Ação desconhecida.");
    return { text: "", blocks: [{ type: "mcp_app", uri: UI_URI, title: "Explorador", full_bleed: true }] };
  },
  readResource(_, uri) {
    if (uri !== UI_URI) throw PluginError.invalidParams(`Recurso desconhecido: ${uri}`);
    return { contents: [{ uri: UI_URI, mimeType: "text/html;profile=mcp-app", file: "ui/explorer.html" }] };
  },
  tools: () => ({ tools: catalog() }),
  callTool: (ctx, name, args) => explorer.invoke(ctx, name, args),
});
