// Isolamento com o ai-jail (seção 5.8 do roteiro do agents-hub): o cartão «Isolamento» das Configurações e o campo
// «Isolar com ai-jail» do formulário do preset.
export const en = {
  "isolation.title": "Isolation",
  "isolation.description":
    "ai-jail runs a preset's tasks in a sandbox: private home folder, network only to the agent's API, secret files of the project hidden. Linux only.",
  "isolation.loading": "Checking ai-jail…",
  "isolation.loadError": "Could not check ai-jail: {{error}}",
  "isolation.stateLabel": "State",
  "isolation.state.unsupported": "Unavailable on this system",
  "isolation.state.not_installed": "Not installed",
  "isolation.state.no_bwrap": "Missing bubblewrap",
  "isolation.state.blocked": "Blocked",
  "isolation.state.ready": "Ready",
  "isolation.next.unsupported": "ai-jail only runs on Linux. To isolate tasks, run agent-vision inside WSL.",
  "isolation.next.not_installed": "Install ai-jail (2.4.2 or newer) or set its path in AV_AI_JAIL_BIN, then check again.",
  "isolation.next.no_bwrap": "Install the bubblewrap package with your package manager, then check again.",
  "isolation.next.blocked": "Fix what the reason above says, then check again.",
  "isolation.next.ready": "Turn on «Isolate with ai-jail» in a preset: its tasks start inside the sandbox.",
  "isolation.version": "Version",
  "isolation.path": "Program",
  "isolation.check": "Check again",
  "isolation.smoke": "Run the real test",
  "isolation.smokeHint": "Opens a sandbox with `ai-jail -- true` (up to 15 s), without saving anything in the project.",
  "isolation.field": "Isolate with ai-jail",
  "isolation.fieldHint":
    "Tasks start inside ai-jail: private home, network only to the API, .env, *.pem and *.key hidden, no secret variables. If ai-jail is unavailable, the task does not start. The task terminal stays closed.",
  "isolation.fieldUnavailable": "Unavailable: {{reason}}",
  "isolation.fieldOnButUnavailable": "Isolation is on, but ai-jail is unavailable: tasks of this preset will not start. {{reason}}",
};

export const pt: Record<keyof typeof en, string> & Record<string, string> = {
  "isolation.title": "Isolamento",
  "isolation.description":
    "O ai-jail roda as tarefas de um preset num sandbox: pasta pessoal privada, rede só para a API do agent e os arquivos de segredo do projeto escondidos. Só no Linux.",
  "isolation.loading": "Conferindo o ai-jail…",
  "isolation.loadError": "Não deu para conferir o ai-jail: {{error}}",
  "isolation.stateLabel": "Estado",
  "isolation.state.unsupported": "Indisponível neste sistema",
  "isolation.state.not_installed": "Não instalado",
  "isolation.state.no_bwrap": "Falta o bubblewrap",
  "isolation.state.blocked": "Bloqueado",
  "isolation.state.ready": "Pronto",
  "isolation.next.unsupported": "O ai-jail só roda no Linux. Para isolar tarefas, rode o agent-vision dentro do WSL.",
  "isolation.next.not_installed": "Instale o ai-jail (2.4.2 ou mais novo) ou informe o caminho em AV_AI_JAIL_BIN e confira de novo.",
  "isolation.next.no_bwrap": "Instale o pacote bubblewrap pelo gerenciador de pacotes e confira de novo.",
  "isolation.next.blocked": "Resolva o que o motivo acima diz e confira de novo.",
  "isolation.next.ready": "Ligue «Isolar com ai-jail» num preset: as tarefas dele começam dentro do sandbox.",
  "isolation.version": "Versão",
  "isolation.path": "Programa",
  "isolation.check": "Conferir de novo",
  "isolation.smoke": "Fazer o teste real",
  "isolation.smokeHint": "Abre um sandbox com `ai-jail -- true` (até 15 s), sem gravar nada no projeto.",
  "isolation.field": "Isolar com ai-jail",
  "isolation.fieldHint":
    "As tarefas começam dentro do ai-jail: pasta pessoal privada, rede só para a API, .env, *.pem e *.key escondidos e nenhuma variável de segredo. Sem o ai-jail disponível, a tarefa não começa. O terminal da tarefa fica fechado.",
  "isolation.fieldUnavailable": "Indisponível: {{reason}}",
  "isolation.fieldOnButUnavailable": "O isolamento está ligado, mas o ai-jail está indisponível: as tarefas deste preset não vão começar. {{reason}}",
};
