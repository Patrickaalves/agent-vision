# 0036. Um projeto pode participar de vários espaços de trabalho

- **Estado:** aceita para o vínculo múltiplo, com política de herança proposta
- **Data:** 2026-12-14
- Substitui a restrição de um espaço por projeto da [0025](0025-workspaces-agrupam-projetos.md).

## Contexto

Loja e Admin usam o mesmo Front. O usuário quer abrir Front nos dois espaços sem mover
a pasta, duplicar o cadastro ou escolher um espaço antes de cada tarefa. Uma CLI aberta
na pasta também precisa de uma resposta previsível quando os padrões divergem.

## Decisão

Vincular o mesmo UUID de projeto a quantos espaços forem necessários. Adicionar Front
a Admin preserva Loja. A seleção na lateral só filtra a visualização.

## Consequências

**Herança proposta.** O primeiro vínculo fornece os padrões automaticamente. Em Front,
“Usar padrões de” permite trocar a origem ou escolher “Somente projeto”. Outros vínculos
não acrescentam instruções, conexões ou skills. Guardar a escolha pelo UUID do espaço
e exigir que ele seja membro do conjunto de vínculos do projeto. Se a origem for removida,
voltar a “Somente projeto” e avisar, sem adotar ferramentas de outro espaço. Trocar essa
origem exige o token mestre.

**Restrições propostas.** Respeitar pausa, teto financeiro e exigência de resumos locais
de todos os espaços vinculados. Mostrar o motivo antes de adicionar o projeto e quando
uma restrição bloquear uma ação. Um gasto de US$ 2 em Front conta US$ 2 em Loja e US$ 2
em Admin. O total global continua US$ 2. Não somar subtotais de espaços sobrepostos.

**Contexto direto.** Front pode citar pelo `@` arquivos de API-Loja e API-Admin. API-Loja
não pode citar API-Admin só porque ambas compartilham Front. A referência exige um espaço
em comum entre origem e destino. Remover um vínculo mantém a referência válida enquanto
restar outro espaço comum.
