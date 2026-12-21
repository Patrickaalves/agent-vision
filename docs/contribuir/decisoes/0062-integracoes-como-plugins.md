# 0062. Integrações nativas ligadas por plugins oficiais (pontes)

- **Estado:** aceita
- **Data:** 2026-12-21
- **Origem:** generaliza a [0040](0040-integracoes-opcionais.md) ("Integrações externas opcionais no catálogo"), do
  repositório `pedroluizmossi/agent-vision`, que fez isso para ai-memory e Code Index.

## Contexto

O agent-vision foi ganhando integrações embutidas: ai-memory, Code Index, GitHub, Azure DevOps, Dify, Local Hub e os
conectores de Ambientes (ArgoCD, AWS, OpenSearch e Postman). Todas ficavam ligadas para todo mundo, com o código e as
configurações no daemon e no app. No repositório de origem, ai-memory e Code Index viraram plugins oficiais "ponte",
com os ids escritos à mão em vários pontos (catálogo, aprovação, hospedeiro e MCP). Fazer o mesmo para as outras
integrações repetindo os ids em cada ponto não escala.

As integrações não cabem num plugin comum: precisam do login do usuário (`gh`, `az`, `argocd`, `aws`), do cofre, de
rede e de shell, e o sandbox dos plugins não dá nada disso, de propósito.

## Decisão

Esta decisão estende a [0040](0040-integracoes-opcionais.md): o modelo é o mesmo, um plugin oficial que só liga a
integração quando o pacote instalado é idêntico ao embutido, com o trabalho feito pelo daemon. O que muda é o
alcance: em vez de dois ids tratados um a um (ai-memory e Code Index), uma lista de pontes que cobre todas as
integrações nativas.

Cada integração nativa vira uma **ponte**: um plugin do catálogo oficial cujo trabalho de verdade o daemon faz.

- **Uma lista só.** `plugins::bridges::BRIDGES` diz quais ids são pontes. Catálogo, aprovação, hospedeiro, portão e
  MCP perguntam ali, nunca por um id escrito no código.
- **Instalar e aprovar o pacote liga a integração; desligar o plugin a desliga.** No Linux, sem o plugin aprovado a
  integração some: a fonte de work items não aparece, a rota responde que o plugin está desligado e a ferramenta não
  entra no catálogo da tarefa. A configuração salva continua guardada.
- **Só o pacote idêntico ao embutido.** O resumo SHA-256 da pasta tem que ser o do pacote do catálogo compilado,
  inclusive os modos dos arquivos (`plugins::bridges::official`). Um id igual não basta, e toda ponte pede aprovação
  de novo quando o conteúdo muda.
- **O portão é uma foto em memória** (`bridges::Gate`), refeita a cada reconciliação do hospedeiro: o código nativo
  consulta sem ir ao banco. Sem sandbox nenhum plugin roda, e nenhuma ponte vale.
- **Dois tipos de ponte.** As que têm mais de um caminho até o serviço (ai-memory e Code Index: servidor ou CLI)
  respondem `integration/resolve` com o plano: ordem dos transportes, instruções e catálogo da CLI
  (`plugins/integration.rs`). As outras só ligam: o processo do plugin nem é aberto. Em nenhum caso a resposta do
  plugin escolhe executável, URL, diretório, projeto ou credencial.
- **Pontos de corte, um por integração:**
  - GitHub e Azure DevOps: `Integrations::set_builtin_gate` no core (`require` e `sources`), e o `gh` do docbot, do
    PR das tarefas e da esteira de Ambientes pelo mesmo portão;
  - ArgoCD, AWS, OpenSearch e Postman: `Environments::allow`, na saída para a CLI ou para a rede;
  - Dify: `Dify::ready` (API, ferramentas, passos `dify` dos workflows) e o listener dos gatilhos;
  - Local Hub: `Manager::bridge_enabled` nas sugestões de serviço;
  - ai-memory: `ai_memory_status::effective` (chamados, handoff, `{{ memory.brief }}`) e as ferramentas pela ponte;
  - Code Index: as rotas do índice e as ferramentas pela ponte.
- **Windows fica no nativo** (`Config::native_bridges`): sem sandbox, plugins não rodam lá, e as integrações seguem
  como sempre. Os testes do roteador também usam o nativo; os da ponte desligam essa opção.
- **Presets e tarefas antigos continuam legíveis.** No Linux, o acesso antigo a ai-memory ou Code Index de um preset
  vira a seleção do plugin oficial, se ele estiver aprovado, sem mudar o histórico. Presets novos usam `plugin_tools`.

## Consequências

- Desligar uma ponte para de gastar: as vigias periódicas dela (os pull requests das tarefas e dos bots, o
  acompanhamento das importações no Dify) só rodam com a ponte ligada (`bridges::supervise`). O código continua no
  binário; tirá-lo exigiria features de compilação por integração, fora desta decisão.
- Integração nova é uma linha em `BRIDGES`, a pasta em `plugins/<id>` e a checagem do portão no código dela
  (`docs/contribuir/adicionar-ponte.md`).
- Quem atualiza para esta versão no Linux precisa instalar e aprovar os plugins das integrações que usa. A aba
  Sistema mostra quais pontes estão ligadas (`GET /api/system`, campo `bridges`).
- As configurações de cada integração continuam nas telas de hoje. Elas só passam para o `settings.schema.json` do
  plugin quando forem escolhas do caminho (como o transporte do ai-memory), nunca segredos.
