# AWS Logs

Liga o conector da AWS de Ambientes: grupos e eventos do CloudWatch Logs pela CLI `aws`, só leitura, com os perfis que a CLI já tem.

Este é um plugin **ponte** (ADR 0065): o código da integração está no daemon do agent-vision, e instalar e aprovar
este pacote é o que a liga no Linux. Desligar o plugin desliga a integração. O pacote não recebe credenciais, não
roda comandos e não abre rede; o daemon só atende a cópia idêntica à do catálogo oficial. No Windows, sem sandbox
para plugins, a integração continua nativa.

Precisa da CLI `aws` com um perfil de SSO (`aws sso login --profile <perfil>`). O perfil de cada ambiente fica em Configurações → Ambientes.

Veja docs/guias/app/chamados.md no repositório do agent-vision.
