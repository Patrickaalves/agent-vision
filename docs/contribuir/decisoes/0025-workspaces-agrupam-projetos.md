# 0025. Workspaces agrupam projetos, e a tarefa pertence à pasta de origem

- **Estado:** aceita
- **Data:** 2026-12-01

## Contexto

Um produto pode ter o app, a API e o manual em pastas ou repositórios diferentes.
Hoje é preciso procurar cada projeto na lateral e repetir instruções e preferências.

## Decisão

Um **espaço de trabalho** (workspace) agrupa projetos e permite configurar uma vez o que
eles têm em comum. Cada projeto pode pertencer a um espaço ou continuar independente.
Cada tarefa continua rodando em uma única pasta, com as regras do projeto de origem.

## Consequências

Os quatro usos são **organizar**, **navegar**, **compartilhar padrões** e **consultar outro
projeto pelo `@`**. A organização e a herança fazem parte da decisão aceita. O seletor e
o contexto entre projetos são extensões propostas em 2026-12-14.

### 1. Organização

Na lateral, o usuário cria o espaço **Loja** e reúne os projetos **App**, **API** e **Manual**.
Pode recolher o grupo ou abrir qualquer projeto diretamente. Os demais continuam disponíveis
em **Sem espaço de trabalho**. Quem não criar espaços mantém a lista atual.

Mover um projeto muda o vínculo sem mover arquivos. Excluir o espaço deixa os projetos
independentes e preserva pastas, tarefas e histórico.

### 2. Navegação

O seletor no topo da lateral alterna entre **Todos os projetos**, um espaço e **Sem espaço
de trabalho**. Começar pela lateral e pelo seletor de projeto da conversa. Aplicar o mesmo
filtro às telas existentes de busca, quadro, atividade e uso conforme elas ganharem suporte.
Trocar o filtro preserva rascunhos e tarefas em execução. A conversa aberta mantém seu
projeto de destino visível. Nenhuma mensagem muda de destino ao trocar de espaço.

### 3. Compartilhamento de padrões

Na página de Loja, o usuário pode definir uma instrução comum, como “escreva a documentação
em português”. Na página de API, pode acrescentar “atualize o OpenAPI”. Uma tarefa nova em
API recebe as duas instruções. Uma tarefa em App recebe apenas a primeira.

A página do projeto mostra o que veio do espaço e permite restaurar o padrão herdado.

| Configuração | Regra |
| --- | --- |
| Instruções | Copiar no envio, primeiro as do espaço e depois as do projeto. |
| Agent, preset, autonomia e isolamento | Para cada padrão do Delegar, vale a escolha do projeto, depois a do espaço e por fim a do usuário. |
| Conexões e skills | Incluir a camada do espaço na união existente, sem duplicatas. Preservar a seleção explícita da tarefa, inclusive uma lista vazia. |
| Pausa | Basta o projeto ou o espaço estar pausado. Retomar o espaço respeita projetos ainda pausados. Subtarefas seguem a regra atual. |
| Gasto | Aplicar os tetos do projeto e do espaço nas últimas 24 horas. Contar cada lançamento uma vez no grupo, mesmo com pastas aninhadas. |
| Resumos locais | Se o projeto ou o espaço exigir processamento local, o diário recusa provedores externos. |

A escolha de projeto no app não muda o que a CLI ou o terminal recebem. O daemon resolve
o vínculo. Editar o espaço não reescreve instruções de tarefas existentes. Serviços, Git,
itens de trabalho e permissões de delegação do terminal continuam por projeto.

### 4. Contexto de outro projeto pelo `@`

Na conversa de **App**, o usuário escreve “Adapte o formulário ao contrato de `@API`”.
Ao selecionar **API** em **Projetos**, escolhe o README da raiz ou busca um arquivo, por
exemplo `docs/login.md`. O campo mostra **API · docs/login.md**, com o trecho para
revisar ou remover antes do envio. O agent recebe o trecho junto da mensagem e continua
trabalhando em **App**.

- Sugerir apenas outros projetos do mesmo espaço do destino, mesmo em **Todos os projetos**.
  Sem vínculo, manter o `@` atual. Digitar um nome sem selecionar a sugestão é texto comum.
- Reusar o [seletor de contexto](0035-seletor-de-contexto.md) e a rota existente
  `POST /api/projects/{id}/context`. A rota continua exclusiva do token mestre. O ID da rota é
  o destino. A referência guarda o ID da origem e o caminho relativo escolhido. O app
  consulta o índice só ao escolher a origem.
- Na prévia e no envio, o daemon confere os dois vínculos e lê apenas o arquivo de texto
  escolhido, dentro da raiz cadastrada, sem seguir links nem atravessar outro projeto.
  Aplicar o filtro de segredos e os limites atuais de contexto. Identificar a origem,
  sinalizar cortes e tratar o trecho como dado não confiável.
- Se o arquivo mudar após a prévia, mostrar o trecho atualizado antes de enviar. Se faltar
  acesso, o arquivo sumir ou um projeto sair do espaço, conservar o rascunho e explicar
  como remover ou refazer a referência. Uma mensagem já enviada mantém a cópia enviada.

A menção não concede acesso contínuo, escrita, ferramentas ou instruções do projeto
consultado. Tarefas, chats e Git citados pelo `@` mantêm as restrições atuais. Não há
varredura automática do repositório nem necessidade de abrir outra CLI.

### Como identificar o projeto

O daemon guarda na tarefa a pasta de origem (`origin_dir`) e procura o projeto cadastrado
mais específico que a contém. Um projeto aninhado tem vínculo próprio. O cliente não
escolhe a origem.

Por exemplo, se uma revisão roda em `/wt/av-aaaaaaaa/api` e a worktree veio de `/loja`,
a origem é `/loja/api`. Para identificar o projeto, trocar a raiz registrada da worktree
pela do repositório, preservando a subpasta. Repetir em worktrees encadeadas com limite
de profundidade. Para executar comandos e abrir arquivos, continuar usando `run_dir()`.

Aplicar a mesma regra a subtarefas, revisões e ferramentas do terminal. Na migração,
recuperar a origem pelos registros das worktrees quando possível e usar `cwd` nos dados
antigos sem origem conhecida. Preservar o histórico de uso já gravado.

### Persistência e acesso

Guardar os espaços no SQLite e o vínculo opcional em `Project.workspace_id`. Desvincular
os membros e excluir o espaço na mesma transação. Omitir o campo em uma atualização mantém
o vínculo, para que clientes antigos não o apaguem.

Usar os escopos de leitura e escrita de projetos. Exigir o token mestre para mudar o vínculo,
excluir o espaço ou alterar conexões, skills e a política de resumos locais. Agrupar projetos
não concede acesso a arquivos de outras pastas.

### Limite do recurso

Entregar primeiro o cadastro, a lateral e os padrões compartilhados. Assim que o vínculo
estiver disponível, priorizar o `@` na conversa antes de ampliar os filtros das demais telas.
Cada tarefa mantém um projeto principal. A execução e a fila continuam no Manager.
O editor mantém as abas e os rascunhos em `av.workspace`.
