// ai-memory (ADR 0045): Configurações → Memória, o estado, o servidor em Docker, a ligação das CLIs e o handoff.
export const en = {
  "settings.tab.memory": "Memory",
  "jobs.kind.ai_memory.cli": "ai-memory CLI link",
  "jobs.kind.ai_memory.docker": "ai-memory server",

  "memory.title": "Memory",
  "memory.description":
    "Optional long-term memory for the projects: state, local server, hooks and MCP in each CLI, and the handoff at the end of a task. The daemon never reads the ai-memory token.",
  "memory.loading": "Loading the ai-memory state…",
  "memory.loadError": "Could not read the ai-memory state.",
  "memory.recheck": "Check again",
  "memory.busy": "ai-memory action in progress…",
  "memory.saveError": "Could not save the ai-memory settings.",

  "memory.status.title": "Status",
  "memory.state.off": "Off",
  "memory.state.not_installed": "Not installed",
  "memory.state.server_down": "Server down",
  "memory.state.needs_token": "Needs token",
  "memory.state.ready": "Ready",
  "memory.versionLabel": "Program",
  "memory.serverVersionLabel": "Server",
  "memory.urlLabel": "Address",
  "memory.pathLabel": "Path",
  "memory.countsLabel": "Stored",
  "memory.counts": "{{sessions}} sessions · {{observations}} observations · {{pages}} pages",
  "memory.enable": "Turn on integration",

  "memory.enabled": "Integration on",
  "memory.enabledHint":
    "When off, the daemon does not expose the ai-memory tools, does not probe the server and records no handoff.",
  "memory.handoff": "Handoff at the end of a task",
  "memory.handoffHint":
    "When a project task ends and its CLI has no ai-memory hooks, the daemon leaves a short summary with facts and the changed files.",

  "memory.server.title": "Server",
  "memory.server.description":
    "The ai-memory server can run in a Docker container published only on 127.0.0.1, with the image pinned by digest.",
  "memory.server.loadError": "Could not read the Docker state.",
  "memory.server.dockerVersion": "Docker {{version}}",
  "memory.server.containerStatus": "ai-memory container: {{status}}",
  "memory.server.unpinned":
    "The ai-memory container uses another image ({{image}}); this installation only starts the pinned image.",
  "memory.server.start": "Start server",
  "memory.server.stop": "Stop server",
  "memory.server.startError": "Could not start the server.",
  "memory.server.stopError": "Could not stop the server.",

  "memory.matrix.title": "Link in the CLIs",
  "memory.matrix.description":
    "Whether ai-memory hooks and MCP are linked in each CLI. Linking runs the ai-memory command after a preview and your confirmation.",
  "memory.matrix.list": "CLIs with ai-memory",
  "memory.matrix.loadError": "Could not read the CLI wiring.",
  "memory.kind.mcp": "MCP",
  "memory.kind.hooks": "hooks",
  "memory.linked": "Linked",
  "memory.notLinked": "Not linked",
  "memory.unsupported": "Not supported",
  "memory.link": "Link…",
  "memory.linkFor": "Link {{kind}} in {{agent}}",
  "memory.preview.description":
    "This is the preview: nothing has been changed yet. Confirm to run the same command with --apply.",
  "memory.preview.loading": "Preparing the preview…",
  "memory.preview.command": "Command",
  "memory.preview.output": "Output",
  "memory.preview.apply": "Confirm and link",
  "memory.preview.applying": "Linking…",
  "memory.preview.cancel": "Cancel",
  "memory.preview.applyError": "Could not apply the link.",
};

export const pt = {
  "settings.tab.memory": "Memória",
  "jobs.kind.ai_memory.cli": "Ligação do ai-memory nas CLIs",
  "jobs.kind.ai_memory.docker": "Servidor do ai-memory",

  "memory.title": "Memória",
  "memory.description":
    "Memória de longo prazo opcional dos projetos: estado, servidor local, hooks e MCP em cada CLI, e o handoff no fim da tarefa. O daemon nunca lê o token do ai-memory.",
  "memory.loading": "Carregando o estado do ai-memory…",
  "memory.loadError": "Não foi possível ler o estado do ai-memory.",
  "memory.recheck": "Verificar de novo",
  "memory.busy": "Ação do ai-memory em andamento…",
  "memory.saveError": "Não foi possível salvar as preferências do ai-memory.",

  "memory.status.title": "Estado",
  "memory.state.off": "Desligado",
  "memory.state.not_installed": "Não instalado",
  "memory.state.server_down": "Servidor fora do ar",
  "memory.state.needs_token": "Precisa de token",
  "memory.state.ready": "Pronto",
  "memory.versionLabel": "Programa",
  "memory.serverVersionLabel": "Servidor",
  "memory.urlLabel": "Endereço",
  "memory.pathLabel": "Caminho",
  "memory.countsLabel": "Guardado",
  "memory.counts": "{{sessions}} sessões · {{observations}} observações · {{pages}} páginas",
  "memory.enable": "Ligar integração",

  "memory.enabled": "Integração ligada",
  "memory.enabledHint":
    "Desligada, o daemon não oferece as ferramentas do ai-memory, não sonda o servidor e não grava handoff.",
  "memory.handoff": "Handoff no fim da tarefa",
  "memory.handoffHint":
    "Quando uma tarefa de projeto termina e a CLI dela não tem os hooks do ai-memory, o daemon deixa um resumo curto com fatos e arquivos alterados.",

  "memory.server.title": "Servidor",
  "memory.server.description":
    "O servidor do ai-memory pode rodar num contêiner Docker publicado só em 127.0.0.1, com a imagem fixada por digest.",
  "memory.server.loadError": "Não foi possível ler o estado do Docker.",
  "memory.server.dockerVersion": "Docker {{version}}",
  "memory.server.containerStatus": "Contêiner ai-memory: {{status}}",
  "memory.server.unpinned":
    "O contêiner ai-memory usa outra imagem ({{image}}); esta instalação só inicia a imagem fixada.",
  "memory.server.start": "Iniciar servidor",
  "memory.server.stop": "Parar servidor",
  "memory.server.startError": "Não foi possível iniciar o servidor.",
  "memory.server.stopError": "Não foi possível parar o servidor.",

  "memory.matrix.title": "Ligar nas CLIs",
  "memory.matrix.description":
    "Se os hooks e o MCP do ai-memory estão ligados em cada CLI. Ligar roda o comando do ai-memory depois da prévia e da sua confirmação.",
  "memory.matrix.list": "CLIs com o ai-memory",
  "memory.matrix.loadError": "Não foi possível ler a ligação das CLIs.",
  "memory.kind.mcp": "MCP",
  "memory.kind.hooks": "hooks",
  "memory.linked": "Ligado",
  "memory.notLinked": "Não ligado",
  "memory.unsupported": "Sem suporte",
  "memory.link": "Ligar…",
  "memory.linkFor": "Ligar {{kind}} no {{agent}}",
  "memory.preview.description":
    "Esta é a prévia: nada foi alterado ainda. Confirme para rodar o mesmo comando com --apply.",
  "memory.preview.loading": "Preparando a prévia…",
  "memory.preview.command": "Comando",
  "memory.preview.output": "Saída",
  "memory.preview.apply": "Confirmar e ligar",
  "memory.preview.applying": "Ligando…",
  "memory.preview.cancel": "Cancelar",
  "memory.preview.applyError": "Não foi possível aplicar a ligação.",
};
