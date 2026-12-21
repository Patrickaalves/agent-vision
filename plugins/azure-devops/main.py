"""Ponte do Azure DevOps: o daemon faz o trabalho com o login do usuário, fora do sandbox.
O pacote só liga a integração ao ser instalado e aprovado; este processo não é aberto."""
from av_plugin_sdk import Plugin, run


run(Plugin())
