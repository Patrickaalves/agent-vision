# ArgoCD

Liga o conector ArgoCD de Ambientes: versões, apps e logs dos serviços de um chamado pela CLI `argocd`, só leitura. Enviar a um ambiente é sempre clique do usuário e nunca em produção.

Este é um plugin **ponte** (ADR 0065): o código da integração está no daemon do agent-vision, e instalar e aprovar
este pacote é o que a liga no Linux. Desligar o plugin desliga a integração. O pacote não recebe credenciais, não
roda comandos e não abre rede; o daemon só atende a cópia idêntica à do catálogo oficial. No Windows, sem sandbox
para plugins, a integração continua nativa.

Precisa da CLI `argocd` com a sessão aberta (`argocd login <servidor> --grpc-web --sso`). O servidor e os projetos ficam em Configurações → Ambientes.

Veja docs/guias/app/chamados.md no repositório do agent-vision.
