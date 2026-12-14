# Workspaces no agent-vision — plano de implantação e validação

Revisão de 2026-12-14 sobre `a009357`. A [ADR 0025](decisoes/0025-workspaces-agrupam-projetos.md)
define a origem e o agrupamento. Este plano detalha como verificar a implementação e propõe
extensões que ainda precisam de aprovação. A [ADR 0036](decisoes/0036-coordenacao-entre-projetos.md)
trata separadamente da execução entre projetos. As novas telas e rotas ainda não estão disponíveis.

## O que o usuário vê

Considere uma equipe com três projetos e uma pasta pessoal. A lateral inicial pode ser assim:

```text
▾ Loja                                      2 em execução
    API                                     1 em execução
    Aplicativo                              1 em execução
    Manual                                  pausado
▾ Sem espaço de trabalho
    Experimentos
```

**Primeiro acesso.** Sem workspaces, preservar a lista atual e oferecer “Criar espaço de trabalho”.
Permitir criar um espaço vazio ou agrupar projetos já cadastrados. Exibir o caminho quando nomes
coincidirem. Uma pasta aninhada precisa de escolha própria. Não mover diretórios nem criar repositórios.

**Configuração.** A página do espaço reúne membros, instruções, padrões, ferramentas, pausa e gasto.
A página do projeto mostra, para cada valor, sua origem e a ação “Usar padrão do espaço”.
Remover uma escolha local é diferente de desligar uma opção. Para listas combinadas, mostrar a
origem de cada item e onde removê-lo. Para restrições, explicar qual regra impede a ação.

**Transferência.** Ao mover API de Loja para Equipe, comparar antes e depois. Mostrar conexões
e skills adicionadas ou perdidas, instruções, autonomia, restrições do diário, pausa, gastos e
tarefas na fila. Destacar quando a troca liberar uma fila ou permitir resumo externo.
Oferecer cancelar sem efeito. Ao excluir Loja, listar os projetos que ficarão soltos e as
restrições que deixarão de valer. Manter os históricos, as pastas e os terminais existentes.

**Exemplo.** Loja sugere isolamento e fornece a skill de revisão. API escolhe explicitamente
trabalhar sem isolamento. O formulário mostra a escolha de API e a skill herdada de Loja.
Limpar a escolha de API restaura o isolamento na próxima delegação. Pausar Loja mantém o
trabalho em execução e segura novas tarefas raiz na fila. Retomar Loja mantém Manual pausado.

## Fronteiras da implementação

| Dado | Responsável | Regra de atualização |
| --- | --- | --- |
| Workspace e vínculo do projeto | SQLite pelo Manager | Gravar a mudança inteira antes de publicar os eventos |
| Origem da tarefa | Daemon | Calcular na criação e conservar na tarefa |
| Instruções e ferramentas selecionadas | Preparação da tarefa | Copiar no envio, preservando a origem dos blocos para não duplicá-los no reenvio |
| Pausa, teto e restrição do diário | Daemon | Consultar no ponto de aplicação da regra |
| Listas, contadores e formulários | TanStack Query | Invalidar as consultas afetadas e reler após reconexão |
| Abas e rascunhos locais | Editor existente | Preservar a chave `av.workspace` e os IDs de tarefa e projeto |

### Origem e tarefas antigas

1. Unificar a seleção do projeto mais específico. Aplicar as regras de `av_core::paths`
   e seus equivalentes no app. Cobrir separadores, raízes e caminhos equivalentes no Windows
   e no Linux. `/loja/api2` não é filha de `/loja/api`.
2. Resolver a origem no servidor. Rejeitar tentativas de fornecê-la pelo cliente. Em worktrees
   encadeadas, validar cada raiz gravada, preservar o caminho relativo e detectar repetição
   e profundidade excessiva. Uma coincidência de prefixo de UUID não basta. Na ausência de
   vínculo comprovado, conservar o caminho de entrada para classificação, sem conceder
   permissões por suposição. Para abrir arquivos, manter as verificações reais de diretório.
3. Migrar com escritas idempotentes por `upsert_task`, respeitando `task_changes`. Na ausência de
   `origin_dir`, ler `cwd` pela expressão JSON exata da ADR no SQLite.
   Testar retomada depois de interrupção e o caso de worktree apagada com registro preservado.
   Só marcar a migração completa depois do último lote. Não reatribuir o histórico durável.
4. Comparar o resultado do resolvedor com filtros SQL, lateral, uso, webhook e terminal para
   as mesmas entradas. Verificar os índices com `EXPLAIN QUERY PLAN` em uma base grande.
   Não gravar durante operações normais de leitura.

### Vínculo, concorrência e autorização

Proposta para o contrato de atualização parcial de `PUT /api/projects/{id}`:

| Entrada | Efeito |
| --- | --- |
| Campo `workspace_id` ausente | Manter vínculo, inclusive em clientes antigos |
| `workspace_id: null` | Desvincular explicitamente |
| UUID existente | Vincular ou mover em uma única transação |
| UUID inexistente ou inválido | Recusar sem apagar o vínculo anterior |

Preservar a diferença entre ausente e nulo na desserialização. Exigir token mestre para alteração
explícita do vínculo, inclusive no cadastro, em lote e na importação. Para mutações concorrentes,
propor uma revisão esperada dos registros afetados. Se a prévia tiver envelhecido, responder com
conflito e mostrar a nova comparação. Uma edição de nome não pode regravar uma lista antiga de membros.

Um envio simultâneo à transferência deve enxergar integralmente a configuração anterior ou a nova.
Validar a revisão antes de persistir a tarefa. Não manter a trava do banco durante chamadas a CLIs,
Git ou rede. Seguir a ordem de travas do Manager. Publicar `ProjectsChanged` e, se o cadastro do
espaço mudou, `WorkspacesChanged` depois do commit. Acordar as esperas e reavaliar entregas também
ao mover o último projeto de um espaço pausado. Se houver falha, não publicar sucesso parcial.

**Revisão de permissões antes de habilitar escrita.** Além das rotas da ADR, verificar remoção e
recadastro de projeto, criação de pasta aninhada, importação e alteração de preset. Um cliente com
`projects:write` pode hoje remover projetos. Testar se ele consegue assim contornar um vínculo
protegido ou a política de resumo local. Se conseguir, bloquear a entrega dessa operação até decidir
a restrição correspondente e documentar o impacto nos clientes antigos. Nunca permitir que uma
consulta de projetos devolva tarefas, custos ou logs sem verificar os escopos desses dados.

### Como contar gastos sem duplicar

O teto atual considera as últimas 24 horas, pelo instante de criação da tarefa, somando
`cost_usd`, `api_equivalent_usd` e os lançamentos elegíveis do diário. O cálculo existente
de `cost_since_in` inclui subpastas. Somar o retorno dessa função para cada membro é incorreto.

| Origem | Projeto mais específico | Tarefas, incluindo equivalente | Diário | Total em US$ |
| --- | --- | ---: | ---: | ---: |
| `/loja` | Loja | 2 | 0 | 2 |
| `/loja/api` | API | 4 | 1 | 5 |
| `/manual` | Manual | 3 | 0 | 3 |

Com os três membros, o espaço consumiu **US$ 10**. A soma ingênua dos três totais por pasta
daria US$ 15. Classificar cada lançamento uma única vez pelo projeto mais específico entre
**todos** os cadastrados antes de filtrar membros. Se API estiver em outro espaço, Loja e
Manual juntos representam US$ 5. O teste deve cobrir também API sem workspace.

**Decisão pendente antes de ativar o teto.** Para o limite operacional, propõe-se usar os
membros atuais na janela móvel. Uma transferência de API levaria seus US$ 5 para o novo espaço
imediatamente. Mostrar esse efeito na prévia. Para relatórios históricos, preservar os registros
de uso já gravados e indicar quando o agrupamento usa a composição atual. Reconstruir composição
passada exigiria registrar o vínculo no momento do uso. Outra opção é cobrar cada tarefa ao
espaço do envio, que exige persistir essa atribuição também para o diário.

O limite de projeto hoje inclui subpastas. Alterá-lo para excluir projetos aninhados mudaria
o comportamento existente e exige decisão própria. A checagem no envio impede nova admissão
quando o valor já foi atingido. Duas tarefas em curso ainda podem ultrapassá-lo. Garantir um
máximo absoluto exigiria reservar saldo e reconciliar o consumo. Não prometer essa garantia.

## Extensões propostas para a interface

| Recurso | Comportamento e limite |
| --- | --- |
| Seletor | Todos, um espaço ou sem espaço. Nome, cor e ícone opcionais. Favoritos e recentes por dispositivo. Trocar a seleção só muda a visualização. |
| Visão geral | Mostrar tarefas ativas, espera, gasto e alertas por projeto. Exibir falhas parciais em vez de substituir dados ausentes por zero. |
| Busca, quadro e conversas | Filtrar antes da paginação, das contagens e da ordenação. Cada resultado identifica o projeto. Manter a visão e o item na URL. |
| Git e serviços | Mostrar repositório, branch, worktree e serviço de origem. Uma ação sempre indica o projeto alvo. Sem merge ou reinício em massa implícito. |
| Terminais e editor | Restaurar referências de abas. Reconectar somente a terminais existentes. Se faltar a pasta, indicar indisponibilidade sem abrir outro shell. |
| Delegar | Agrupar projetos no seletor e exigir destino inequívoco. Para mais de um, seguir a proposta 0036. |
| Portabilidade | Vincular pelo caminho no bundle, rever conflitos e omitir caminhos ausentes com aviso. Manter conexões importadas desligadas e skills sem ativação automática. |

Para o seletor, propor um filtro do daemon com estados distintos para todos, sem workspace e
um ID específico. “Sem workspace” reúne projetos cadastrados sem vínculo. Tarefas sem projeto
continuam identificadas separadamente. Um ID desconhecido não pode ampliar a busca para todos.
Incluir o filtro na chave do Query, cancelar ou ignorar respostas atrasadas e preservar o
`Outlet` do workbench. Um link direto para outro projeto deve identificar o destino e oferecer
trocar o filtro. Nunca descartar um rascunho nessa troca.

## Sequência de entrega e critérios de saída

| Etapa | Entrega | Evidência exigida antes da próxima etapa |
| --- | --- | --- |
| 1 | Resolvedor comum, sem mudança de comportamento | Mesmos projetos em filtros, terminal e app, inclusive caminhos aninhados |
| 2 | Origem, migração, índices e tipos gerados | Banco antigo abre, interrupção e segunda abertura não duplicam gravações, revisão e filha isolada recebem o projeto correto |
| 3 | Cadastro, vínculo e políticas no daemon | Troca e exclusão atômicas, escopos verificados, limites decididos, nenhuma rota exposta com herança parcial |
| 4 | API, CLI, bundle e eventos | Clientes antigos preservam vínculos, importação não ativa ferramentas, prévia e envio concordam, reconexão recupera mudanças |
| 5 | Lateral e configuração inicial | Criar, mover, pausar, retomar e excluir por teclado em pt e en, sem perder abas nem dados |
| 6 | Seletor e visões agregadas, após aprovação | Paginação e contagens corretas, respostas fora de ordem e projeto removido testados |
| 7 | Coordenação, se a 0036 for aceita | Falha parcial, aprovação, isolamento e retomada demonstrados com CLIs falsas |

Em cada etapa, testar os módulos alterados e atualizar os guias correspondentes. Usar
`cargo bindings` quando mudar tipos exportados. Cobrir chamadas autenticadas no daemon, integração
do Manager com CLI falsa e testes do app com `createAgent`, além do typecheck.

**Reversão.** Antes de migrar, ensaiar numa cópia consistente do SQLite com WAL. Comparar IDs,
quantidade de tarefas, custos e rascunhos antes e depois. Se falhar a interface agregada,
voltar à lista por projeto mantendo as políticas no daemon. Um binário anterior pode ignorar
campos novos, perder vínculos ao regravar projetos e deixar de aplicar restrições. Não fazer
downgrade com espaços ativos sem interromper novos envios e verificar as políticas equivalentes.
Restaurar uma cópia antiga exige reconciliar o trabalho feito depois dela.
