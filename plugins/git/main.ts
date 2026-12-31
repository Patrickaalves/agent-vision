import { PluginError, run } from "./av-plugin-sdk.ts";
import { catalog, GitView, UI_URI } from "./tools.ts";

let view: GitView;

void run({
  initialize(_, init) {
    view = new GitView(init.data_dir);
    return { name: "Git" };
  },
  panel(_, request, screen) {
    if (!screen || request.id !== "graph") throw PluginError.invalidParams("Ação desconhecida.");
    return { text: "", blocks: [{ type: "mcp_app", uri: UI_URI, title: "Git", full_bleed: true }] };
  },
  readResource(_, uri) {
    if (uri !== UI_URI) throw PluginError.invalidParams(`Recurso desconhecido: ${uri}`);
    return { contents: [{ uri: UI_URI, mimeType: "text/html;profile=mcp-app", file: "ui/git.html" }] };
  },
  tools: () => ({ tools: catalog() }),
  callTool: (ctx, name, args) => view.invoke(ctx, name, args),
});
