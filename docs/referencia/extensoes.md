# Extensões de plugins

Com o token mestre, leia a política em `/api/plugins/{id}/extensions` e envie o objeto completo por PUT. Campos ausentes voltam ao padrão. Mudanças reiniciam o processo. Para revogar tudo, envie `{}`.

## Credenciais

Exemplo de política para um plugin de confiança que precisa autenticar no GitHub.

```json
{"credentials":{"github":{"from":"env","var":"GITHUB_TOKEN"}}}
```

Também aceita `{"from":"command","command":["pass","show","github"]}`. O comando roda como o usuário do daemon, fora do sandbox. Só cadastre comandos confiáveis. Até oito referências. O daemon entrega cada valor em `initialize.credentials` pelo stdin, pois o bubblewrap expõe os argumentos de ambiente. O plugin recebe o segredo em claro e pode copiá-lo ou transmiti-lo. Confira o código inclusive ao atualizar. Não devolva segredos em resultados ou logs.

## Ferramentas

O daemon inclui em `tools/call.context` os campos `task_id`, `agent`, `project_id` e `preset_id`. Os dois últimos podem ser nulos. Argumentos do modelo ficam separados em `arguments`.

## Eventos ao vivo

Com `live_events: true` e contribuição `events`, a notificação `event` traz `event.kind`. Com `tasks:read`, chegam `turn_result` (custo, duração, erro), `permission_request` e `permission_decision` com `task_id` e `seq`. Com `work_items:read`, chega `work_items_changed` com a contagem. `services_changed` sinaliza mudança sem detalhes. Entrega ao vivo sem replay, independente de `changes`.

## Projetos

`projects` associa o UUID de cada projeto a `{"enabled":true,"config":{}}`. Use `only_listed_projects:true` para excluir projetos sem regra e tarefas sem projeto. A regra vale no catálogo e chamada das ferramentas e nas fontes de work items. As chaves locais sobrepõem as globais em `context.config` das ferramentas e `config` de work items. Com uma regra de projeto ou lista fechada, o daemon filtra o feed, os eventos, as ações de tarefa e os ganchos por projeto. Sem projeto identificável, omite os eventos, inclusive exclusões sem tarefa disponível. Notificações globais de serviços ficam de fora. A ponte REST restrita aceita somente GET de tarefa pelo UUID e GET de `health`, `git` ou `commits` do projeto, ainda sujeitos aos escopos do manifesto.

Com restrição de projeto, coloque as referências de credenciais dentro do projeto e use um único projeto habilitado em lista fechada. Cada instalação usa um processo e uma pasta de dados. Para separar segredos de equipes diferentes, use instalações com IDs distintos. Não compartilhe a mesma pasta de dados entre equipes.

```json
{
  "only_listed_projects": true,
  "projects": {
    "11111111-1111-4111-8111-111111111111": {
      "enabled": true,
      "credentials": {"github":{"from":"env","var":"GITHUB_TOKEN"}},
      "read_files": ["README.md"]
    }
  }
}
```

## Ações

Registre até 24 entradas em `actions`, por exemplo `[{"id":"revisar","label":"Revisar","location":"task"}]`. Use `palette` para a paleta e `task` para o menu Mais de tarefas encerradas. O plugin recebe `ui/action` com `id` e `task_id` opcional e responde com `{"text":"Concluído"}`.

O resultado da ação abre um painel de texto simples. O objeto opcional `fields` aceita até 32 pares de rótulo e texto. HTML e scripts nunca são interpretados.

## Telas

A localização `screen` registra uma tela na paleta e na rota `/plugins/$pluginId/$screenId`. O app pede `screen:true` e o daemon chama `ui/render`, que devolve o mesmo formato do painel. A leitura pode se repetir, portanto o plugin deve renderizar sem efeitos colaterais.

## Interceptação

`hooks:["before_submit","before_merge"]` consulta o plugin antes de gravar novas tarefas no daemon, inclusive nas delegações, reenvios e envios internos, e antes de mesclar uma worktree. O pedido `hook` contém `kind` e `input` com agent, preset, autonomia efetiva, `project_id`, `parent_id` na delegação e `task_id` no merge. Não há veto de novas mensagens numa tarefa existente. Responda `{"allow":true}` ou `{"allow":false,"reason":"..."}`. Falha, resposta sem aprovação ou prazo vencido interrompem a operação. O prazo é de 5 s por resposta e 15 s no total. A ponte `api` do plugin fica bloqueada durante o gancho para evitar recursão.

## Arquivos

Em cada projeto habilitado, `read_files:["README.md","src/main.rs"]` concede leitura de até 64 arquivos específicos. O plugin chama `project/read` com `project_id` e `path` e recebe `text` em UTF-8 (64 KiB). Sem links, pastas ocultas, caminhos absolutos ou escrita. Escolha apenas arquivos que o plugin pode receber integralmente.

## Agenda

`interval_secs` de 60 a 604800 mantém o plugin ativo. O primeiro aviso `schedule` com `at` em UTC chega após um intervalo completo de sessão. Reiniciar recomeça o intervalo. Não há recuperação dos avisos perdidos.

## Itens

`work_items/list` pode devolver `next_cursor`. A próxima página recebe `cursor` (até 512 bytes). Até cinco páginas de 50 itens em 30 segundos. `work_items/create` e `work_items/update` recebem `project`, `title`, `body` e `id` na atualização. Devolvem `{item}` como em `work_items/get`.

## Limites e HTTPS

A política `{"limits":{"cpu_secs":120,"address_space_mib":1024,"file_mib":32,"https_hosts":["api.github.com"]}}` limita no Linux o tempo de CPU acumulado por processo, o espaço de endereçamento virtual por processo e o tamanho de cada arquivo. São limites opcionais. Eles não representam cotas agregadas da árvore nem do volume.

Uma lista de domínios não vazia desliga a rede direta no sandbox mesmo quando aprovada e autoriza `https/get` com `url` nos nomes exatos da lista. Só HTTPS público na porta padrão, sem redirecionamento, credenciais ou proxy. Resposta `{status,text}` até 64 KiB em 10 s. Lista vazia mantém a permissão de rede original do manifesto.
