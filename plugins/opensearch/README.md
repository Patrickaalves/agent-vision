# OpenSearch

Liga o conector OpenSearch de Ambientes: logs pelo proxy do OpenSearch Dashboards, só `_search` e `_cat`.

Este é um plugin **ponte** (ADR 0055): o código da integração está no daemon do agent-vision, e instalar e aprovar
este pacote é o que a liga no Linux. Desligar o plugin desliga a integração. O pacote não recebe credenciais, não
roda comandos e não abre rede; o daemon só atende a cópia idêntica à do catálogo oficial. No Windows, sem sandbox
para plugins, a integração continua nativa.

Precisa do endereço do OpenSearch Dashboards alcançável desta máquina (VPN, se for o caso). O endereço e os índices ficam em Configurações → Ambientes.

Veja docs/guias/app/chamados.md no repositório do agent-vision.
