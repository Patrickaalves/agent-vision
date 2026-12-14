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

### Como se usa

Na lateral, o usuário cria o espaço **Loja** e reúne os projetos **App**, **API** e **Manual**.
Pode recolher o grupo ou abrir qualquer projeto diretamente. Os demais continuam disponíveis
em **Sem espaço de trabalho**. Quem não criar espaços mantém a lista atual.

Na página de Loja, o usuário pode definir uma instrução comum, como “escreva a documentação
em português”. Na página de API, pode acrescentar “atualize o OpenAPI”. Uma tarefa nova em
API recebe as duas instruções. Uma tarefa em App recebe apenas a primeira.

A página do projeto mostra o que veio do espaço e permite voltar a usar um padrão herdado.
Mover um projeto muda o vínculo sem mover arquivos. Excluir o espaço deixa os projetos
independentes e preserva pastas, tarefas e histórico.

### O que se compartilha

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

A primeira entrega reúne a lateral, o cadastro e os padrões compartilhados. O usuário
continua escolhendo em qual projeto trabalhar. O espaço não executa tarefas, não coordena
agents nem cria uma fila própria. O editor mantém as abas e os rascunhos em `av.workspace`.
