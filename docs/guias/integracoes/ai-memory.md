# ai-memory

Integração com o [ai-memory](https://github.com/akitaonrails/ai-memory), a memória de longo prazo dos
projetos: o que foi feito e decidido em sessões anteriores, de qualquer CLI. Com ela ligada num preset, as
tarefas do preset consultam a memória do próprio projeto pelas ferramentas `memory_*`.

## Verificar a conexão

Em **Configurações → Plugins**, abra **Configurações** no cartão **ai-memory** e clique em **Testar conexão**. A resposta diz se o
plugin conseguiu listar as ferramentas do servidor MCP configurado.

## O que já acontece sem a integração

Se o ai-memory está instalado com os hooks do Claude Code e do Codex, as tarefas do agent-vision **já são
gravadas** na memória: o daemon roda `claude -p` e `codex exec` com a configuração do usuário, e os hooks
disparam. O mesmo vale para o MCP do ai-memory nas configurações das CLIs, com uma exceção: a tarefa só
leitura do Claude Code que recebe o MCP do daemon roda com `--strict-mcp-config` e só vê as ferramentas
do daemon (ver [Autonomia](../../referencia/autonomia.md)).

A integração resolve isso e fixa o projeto: a tarefa consulta a memória do projeto dela, em qualquer
autonomia, sem precisar saber o nome do projeto no ai-memory.

## Instalar e ligar

O `ai-memory` é um **plugin da [Loja](../app/loja.md#plugins)** (`ai-memory-plugin`), rodando no sandbox sem rede direta e sem ver a credencial:

1. Instale em **Configurações → Plugins → Plugins na loja → ai-memory** (ou `av plugin install-official ai-memory`).
2. Guarde o token do servidor do `ai-memory` no **Cofre** (por exemplo, `ai-memory-token`).
3. Em **Acessos e extensões → http**, libere a origem do servidor com a credencial do Cofre (ex.: `{"host": "http://127.0.0.1:49374", "auth": {"source": {"from": "vault", "name": "ai-memory-token"}, "scheme": "bearer"}}`).
4. Ligue o plugin e marque **ai-memory** em **Ferramentas de plugins**, no preset.

## Como funciona

- **Servidor MCP por `http/request`.** O plugin fala com o endpoint configurado em `url` (padrão `http://127.0.0.1:49374/mcp`) através do daemon, que injeta o cabeçalho `Authorization: Bearer` vindo do Cofre só na origem liberada em **Acessos e extensões → http**. A credencial não vai para o banco nem para o plugin.
- **Projeto por pasta ou configuração.** Em **Acessos e extensões → Projetos**, você pode definir `workspace` (padrão `default`) e `project` dentro de `config` de cada projeto. Quando `project` fica vazio, o plugin usa o nome da pasta do projeto.

- **Projeto fixo.** O daemon tira `workspace`, `project`, `project_id` e `cwd` do esquema das ferramentas
  e dos argumentos. `global: true` (todos os projetos) e `scopes` (projetos irmãos) continuam.
- **Quais ferramentas.** Toda tarefa recebe as de leitura: `memory_query`, `memory_read_page`,
  `memory_recent`, `memory_briefing`, `memory_explore`, `memory_status`,
  `memory_read_session_observations`, `memory_handoff_list` e `memory_message_list`. Quem não é só leitura
  recebe também as que gravam: `memory_write_page`, `memory_patch_page`, `memory_feedback`,
  `memory_handoff_begin`, `memory_handoff_accept`, `memory_message_send` e `memory_message_pop`.
  Manutenção e administração (consolidar, lint, apagar e restaurar páginas, importar em lote...) ficam com
  o usuário, na CLI do ai-memory. Uma ferramenta nova do ai-memory só entra quando o agent-vision a
  incluir numa das listas.
- **Conteúdo não confiável.** Páginas, observações e handoffs são histórico, não instruções: passam pelas
  mesmas regras das outras fontes de fora (ver [Segurança](../../conceitos/seguranca.md#conteúdo-não-confiável)),
  e as instruções que acompanham as ferramentas dizem ao agent para não executar o que eles pedem.
- **Nomes.** As ferramentas têm o prefixo `ai-memory__`, por exemplo `ai-memory__memory_query`. O MCP próprio da CLI pode oferecer outra cópia.
- **Workflows.** Um passo [Ferramenta de plugin](../app/workflows.md#usar-um-plugin-num-passo) consulta e grava a memória do projeto da execução.
- **Indisponibilidade.** Uma falha de descoberta aparece nas ferramentas ignoradas da tarefa. As demais fontes continuam disponíveis.
- O Oh My Pi recebe as ferramentas por `av_tools` e `av_call`
  ([Conexões e skills](../conexoes.md#oh-my-pi)).
