# 0036. Coordenação de trabalho entre projetos de um workspace

- **Estado:** proposta
- **Data:** 2026-12-14

## Contexto

A [0025](0025-workspaces-agrupam-projetos.md) resolve qual configuração uma tarefa recebe.
Considere agora o pedido “adicione login no app e na API e atualize o manual”. A API pode
publicar um contrato antes de o app começar, o manual pode falhar sozinho e uma revisão pode
acontecer depois que um projeto mudou de workspace. Uma conversa única precisa representar
esses resultados sem misturar pastas, permissões ou custos.

A delegação atual herda o diretório do pai. Subtarefas também têm regras próprias de pausa,
gasto e entrega. Permitir que o modelo troque o projeto de uma subtarefa abriria um caminho
para trabalhar num destino pausado ou com o teto atingido. Uma tarefa com várias raízes exigiria
isolamento, edição e recuperação diferentes em cada CLI.

## Decisão proposta

O daemon guarda um plano aprovado pelo usuário e coordena **tarefas raiz independentes**, uma
por etapa e com um único projeto de destino. A conversa do workspace apresenta o plano e seus
resultados. Cada execução segue o fluxo normal de envio do projeto escolhido.

## Consequências

### Relação com o que já existe

- A [0018](0018-feature-executada-por-um-coordenador.md) continua responsável por executar
  os itens de uma feature dentro do projeto. Vincular uma etapa a um item exige validar o
  projeto desse item. Concluir o plano não aceita automaticamente o trabalho do quadro.
- Os vínculos entre origem e destino da [0034](0034-bots-genericos-vinculos-e-agendamentos.md)
  têm finalidade e alcance próprios. Agrupar dois projetos não cria um vínculo de bot,
  e um vínculo de bot não aprova uma transferência do plano. A exclusão do espaço não apaga
  esses vínculos nem cancela agendamentos de projeto.
- Uma correspondência de nome ou caminho vinda do modelo não resolve referências. Seguir o
  precedente da [0033](0033-bot-de-documentacao.md) e conferir a evidência contra uma revisão
  fixada no servidor. Conteúdo recebido de outra etapa entra como dado, sem autoridade para
  alterar o plano, conceder ferramentas ou publicar mudanças.

### Do pedido à execução

1. O usuário seleciona projetos e descreve a entrega. O rascunho pode ser manual. Se um agent
   sugerir etapas, a sugestão é dado sem autoridade para executar.
2. A revisão mostra, por etapa, projeto e pasta, objetivo, dependências, agent, preset,
   autonomia, isolamento, ferramentas efetivas, limites e dados que sairão do projeto.
   A primeira versão exige aprovação pelo usuário com token mestre. Não há disparo por
   bot, agenda, plugin ou ferramenta MCP nessa fase.
3. O daemon valida IDs, pertencimento, dependências sem ciclos e permissões. Aprovar fixa
   a versão do plano. Editar o destino, o conteúdo a compartilhar ou as permissões exige
   nova revisão das etapas afetadas. A aprovação do plano não responde a pedidos de
   permissão de uma CLI.
4. Antes de cada envio, o daemon confere novamente o destino e a configuração efetiva.
   Uma mudança relevante suspende a etapa para revisão. Projeto removido ou movido
   não é substituído por outro de mesmo nome. Para execução sem usuário na frente,
   respeitar as regras de autonomia da [0028](0028-sessao-viva-do-claude-code.md).
5. Cada tarefa usa o projeto de destino, inclusive no cálculo de gasto e na fila. As
   subtarefas internas continuam no projeto da tarefa raiz. O plano não cria um processo
   comum com acesso às pastas de todos os participantes.

### Exemplo de entrega

| Etapa | Destino | Depende de | O que libera a próxima etapa |
| --- | --- | --- | --- |
| A | API | — | Contrato de login revisado, com versão e campos autorizados |
| B | App | A | Testes do cliente e referência ao commit |
| C | Manual | A | Exemplo de uso sem dados reais |
| D | App | B e C | Parecer sobre os resultados compartilhados |

B e C podem avançar em paralelo. A conclusão de A só libera o **tipo** de entrega previsto.
Quando o conteúdo ainda não existia na aprovação, o usuário revê o trecho concreto antes de
compartilhá-lo. O destino recebe uma cópia identificada pela etapa, versão e origem.
Arquivos arbitrários, histórico completo, segredos, variáveis e ferramentas não acompanham a
entrega. Uma referência a um commit não dá acesso a outro repositório. Se D precisar ler a API,
cria-se uma revisão também na API. Dados restritos a processamento local não podem ser
encaminhados por uma etapa com provedor externo. Em caso de dúvida, bloquear a transferência.

### Recuperação e efeitos parciais

- **Persistência.** O plano tem ID, versão, workspace e etapas com IDs estáveis. Cada tentativa
  guarda destino, dependências, referência de envio e ID da tarefa. O estado de execução vem
  das tarefas. O plano guarda aprovações, bloqueios e entregas, sem duplicar logs ou somar
  novamente o custo das tarefas.
- **Queda.** Registrar a intenção antes do envio. Usar uma referência idempotente por plano,
  etapa e tentativa, reservada ao daemon. Após reiniciar, conciliar com a tarefa existente
  antes de reenviar. Se a referência tiver expirado ou a tarefa tiver sido apagada e não
  houver comprovação do resultado, pedir revisão em vez de executar de novo.
- **Falha.** Se C falhar, preservar B, bloquear D e permitir nova tentativa de C. Cada nova
  tentativa passa pelos limites atuais. Um resultado substituído invalida a aprovação de
  transferência correspondente. Uma etapa dependente já concluída fica marcada para revisão.
- **Pausa e cancelamento.** Pausar o plano impede novos envios. Tarefas já enviadas seguem
  as regras do projeto e do workspace. Cancelar interrompe novos envios e oferece cancelar
  as tarefas ainda ativas. Uma corrida com o envio exige reconciliar o ID antes de anunciar
  o cancelamento. Preservar commits, worktrees e PRs existentes.
- **Conclusão.** Uma tarefa aguardando entrega ou revisão não libera dependentes. Usar
  `is_settled` e `succeeded` e conferir a entrega aprovada. Exibir o resultado de cada
  repositório, inclusive pendências de merge. Não há transação Git entre repositórios.

### Condições para aceitar a proposta

Demonstrar com CLIs falsas que duas aprovações simultâneas e uma queda entre envio e
gravação do ID produzem uma única tarefa por tentativa. Testar também ciclo no plano,
destino movido, teto atingido, conexão revogada, transferência recusada, falha parcial e
cancelamento durante o envio. Validar que nenhuma etapa consegue escolher a pasta de outra.

Ainda exigem decisão o prazo de retenção de entregas, a política para dados que atravessam
provedores e o comportamento de planos incompletos ao excluir o workspace. Até resolver esses
pontos, o [recorte inicial](../workspaces.md) pode ser entregue sem execução entre projetos.
