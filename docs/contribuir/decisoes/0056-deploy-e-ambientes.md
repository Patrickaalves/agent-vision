# 0056. Deploy e ambientes pelos chamados

- **Estado:** aceita
- **Data:** 2026-12-17

## Contexto

Depois de pronta, uma correção vira uma versão de teste, vai para um ou mais ambientes e precisa ser conferida pelos
logs. Isso passa por quatro ou cinco ferramentas: a esteira no GitHub, o ArgoCD, o OpenSearch, a AWS e o Postman. A
pergunta mais comum ("a minha correção já está no ambiente X?") pede abrir duas delas e comparar à mão.

## Decisão

O chamado guarda os **serviços** que mudou (repositório, branch, imagem, produto) e a aba **Ambientes** junta a resposta.

- **Conectores como as outras integrações:** o agent-vision chama `argocd`, `aws` e `postman`, que já têm o login, e o
  OpenSearch pela API do painel. Nenhuma credencial é guardada. Sessão vencida vira uma mensagem com o comando de login.
- **Ambientes são configuração.** Nomes, projetos do ArgoCD, índices de log e perfis da AWS são do usuário. A marca
  `{product}` evita repetir o ambiente para cada produto.
- **Produção só consulta.** A recusa está no core, não na tela, e vale também se o ambiente for marcado depois.
- **Gerar versão e enviar é disparar a esteira que já existe** (`gh workflow run`), sempre por clique e com a
  confirmação do alvo. O agent-vision não fala com o cluster para escrever.
- **"Esta versão é a minha?"** compara o commit do fim do nome da versão com o último do branch. Onde o ArgoCD não
  alcança, a versão sai do log mais recente, e a tela diz de onde veio.
- **Agents só consultam** (`environment_versions`, `environment_builds`, `environment_logs`), e só nas tarefas de um
  chamado com serviço. O texto do log passa pelo filtro de segredos.
- **Postman:** roda uma coleção da pasta do chamado num job. O segredo vem do cofre por um arquivo de ambiente
  temporário, nunca no argv, e do relatório só saem nome, método, endereço, código, tempo e testes, porque o original
  traz os cabeçalhos com o token.

## Alternativas

- **Sincronizar pelo ArgoCD:** recusada. Passaria por fora da esteira, que é onde ficam as regras do time.
- **Guardar tokens das ferramentas:** recusada. As CLIs já resolvem login, renovação e SSO.
- **Deixar o agent enviar:** recusada por enquanto. O envio muda um ambiente compartilhado e precisa de alguém olhando.

## Consequências

- A lista do ArgoCD pode ter dezenas de MB: os projetos vão num pedido só, e o resultado reduzido fica em memória por 90 s.
- A leitura da versão depende do formato da imagem (`nome:versão-commit`). Sem o commit no nome, a tela mostra a versão
  e não diz se é a do branch.
