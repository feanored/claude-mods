# claude-mods

Mods para o Claude Code.

## plan-progress

Um painel que acompanha o trabalho do Claude em tarefas de vários passos ou com `/goal`:

- o objetivo (o `/goal`, ou o pedido que começou a lista de tarefas)
- a fase atual: pesquisando, planejando, construindo, testando ou auditando
- uma checklist montada a partir da lista de tarefas do Claude, que vai marcando os passos concluídos
- barra de progresso com porcentagem e tempo decorrido
- aba **All tasks** com as outras sessões que estão rodando um plano ou objetivo
- um som curto quando o Claude termina um turno

### Instalar

No prompt de uma sessão do Claude Code no terminal:

```
/plugin install plan-progress --marketplace feanored/claude-mods
```

Responda `y` para adicionar o marketplace e escolha o escopo de usuário para o mod carregar em todas as sessões.

Pelo shell:

```
claude plugin install plan-progress --marketplace feanored/claude-mods
```

No app desktop, onde `/plugin` não funciona: clique em **+** ao lado da caixa de prompt, depois **Plugins**, **Add marketplace** com `feanored/claude-mods` e então **Add plugin**.

Este repositório é privado: a instalação só funciona para quem tem acesso a ele no GitHub e já tem uma credencial do git para o github.com na máquina (uma chave SSH, ou `gh auth login` seguido de `gh auth setup-git`). A instalação não pede senha.

Para atualizar depois de uma mudança: `claude plugin update plan-progress` e, numa sessão aberta, `/reload-plugins`.

### Usar

O painel abre sozinho quando o Claude cria dois ou mais passos ou quando um `/goal` é definido (num terminal com pelo menos 144 colunas; em um mais estreito, use `/plan-progress`).

| Comando | O que faz |
| --- | --- |
| `/plan-progress` | abre o painel |
| `/plan-progress all` | abre na aba All tasks |
| `/plan-progress close` | fecha o painel até o próximo plano |
| `/plan-progress mute` / `unmute` | desliga / liga o som de fim de turno |
| `/plan-progress reset` | limpa o plano atual |

A fase é uma estimativa feita a partir do que o Claude está fazendo (ler arquivos, editar, rodar testes, revisar). A aba All tasks só mostra sessões que também têm este mod; cada sessão grava seu progresso em `~/.claude/plan-progress/sessions/`.
