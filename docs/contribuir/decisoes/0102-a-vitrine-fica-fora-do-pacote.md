# 0102. A vitrine da loja vem no catálogo, fora dos pacotes, e só informa

- **Status:** aceita
- **Data:** 2026-12-31

## Contexto

A [loja](0099-loja-com-catalogo-assinado.md) mostrava um pacote por um resumo de uma linha e, fora da aparência, por um ícone cinza. Para decidir, a pessoa quer ver
a tela de um plugin, um exemplo do resultado e, numa atualização, o que mudou. Ela também não descobre sozinha quais pacotes combinam. Um pacote publicado nunca muda, e
seria ruim precisar de uma versão nova só para trocar um print.

## Decisão

- **Os textos, os prints e as coleções moram em `vitrine/`, no agent-vision-store, e entram no índice assinado.** O pacote não os traz, então mudar a vitrine não
  muda nenhuma versão.
- **A vitrine só informa.** O que um pacote pede, roda e faz a tela lê sempre dos itens dele, que o daemon confere ao instalar. Um problema na vitrine tira a página, a
  capa ou a coleção, nunca o pacote. Uma capa de um tipo que o app não conhece some sozinha.
- **Imagem só pelo SHA-256.** O índice cita o resumo e o tamanho. O daemon baixa de `media/`, ao lado do índice, quando a tela pede; confere, guarda e serve por
  `GET /api/store/media/{sha256}`. Só WebP, só o que o catálogo cita. Um catálogo novo apaga as que ele não cita mais.
- **As capas que não são print o app desenha**, com as cores de quem olha: um texto antes e depois, uma folha, uma pergunta e a resposta, os passos de um workflow. Um print vem em
  dois, para o modo claro e o escuro.
- **Uma coleção é uma lista, e não algo que se instala.** A tela lê tudo de uma vez e instala um pacote por vez, pelo caminho de sempre. Se um falha, os que entraram
  ficam. Nada registra que eles vieram juntos: cada um se atualiza e se remove sozinho.
- **Cada versão conta o que mudou.** A loja recusa uma versão sem essa linha, e a pessoa a lê antes de atualizar um plugin.
- **Sem estrelas nem número de downloads.** Não há servidor nosso para contar, e o pedido do app não leva nada sobre quem o faz.

## Alternativas

- **Textos e prints dentro do pacote.** Ficariam cobertos pelo mesmo resumo, mas corrigir uma palavra pediria versão nova, e a loja teria de baixar 8 MB para mostrar a capa do
  Excalidraw.
- **Endereços de imagem no índice, abertos direto pela tela.** A política de segurança do app não deixa carregar imagem de fora, e um endereço mudaria sem a assinatura
  perceber.
- **Coleção como pacote, com versão.** Remover a coleção teria de decidir o que fazer com cada parte, e um plugin já é obrigado a vir sozinho.

## Consequências

- Todo pacote precisa de uma página, com textos em português e inglês, e um plugin, de quatro imagens ou mais.
- A tela da loja pede algumas centenas de KB na primeira abertura. Depois, as imagens vêm do disco, com ou sem internet.
- A 0.42.0 e as anteriores ignoram os campos novos e mostram a loja como antes.
