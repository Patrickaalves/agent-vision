import { PluginError, run } from "./av-plugin-sdk.ts";
import { catalog, SearchView, UI_URI } from "./tools.ts";

let view: SearchView;

void run({
  initialize(_, init) {
    view = new SearchView(init.data_dir);
    return { name: "Pesquisar" };
  },
  panel(_, request, screen) {
    if (!screen || request.id !== "search") throw PluginError.invalidParams("Ação desconhecida.");
    return { text: "", blocks: [{ type: "mcp_app", uri: UI_URI, title: "Pesquisar", full_bleed: true }] };
  },
  readResource(_, uri) {
    if (uri !== UI_URI) throw PluginError.invalidParams(`Recurso desconhecido: ${uri}`);
    return { contents: [{ uri: UI_URI, mimeType: "text/html;profile=mcp-app", file: "ui/search.html" }] };
  },
  tools: () => ({ tools: catalog() }),
  callTool: (ctx, name, args) => view.invoke(ctx, name, args),
});
