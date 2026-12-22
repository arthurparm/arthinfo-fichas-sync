# Arthinfo Fichas Sync (módulo Foundry)

Módulo do Foundry VTT que vincula um Ator a uma ficha do Arthinfo Fichas e mantém
os dois sincronizados (atributos, HP, itens) em tempo real.

O mundo Foundry é a mesa do mestre. A identidade desse mundo é a **chave da
mesa** gerada no site (prefixo `ra_mesa_`). Jogadores não entram no Foundry
neste produto — eles jogam no site.

O módulo **não usa Firebase**. Ele fala só com o
[arthinfo-fichas-api](../arthinfo-fichas-api) para ler/gravar fichas e para receber
atualizações ao vivo (via SSE).

## Configuração

1. Instale o módulo no Foundry.
2. Nas configurações do módulo (Configurações do Jogo → Arthinfo Fichas Sync),
   cole a **Chave da mesa**. Ela é gerada no site, na página da mesa.
3. Recarregue o mundo.
4. No cabeçalho da ficha de um Ator, use o botão **Arthinfo Fichas Sync** para
   vincular o Ator a uma ficha da mesa.

A URL do backend (`https://arthinfo-api.arthur-paraiso-mar.workers.dev`) vem embutida no módulo e não é
configurável. Quem hospeda o próprio backend recompila o módulo com `BACKEND_URL=https://seu.backend npm run build`.

Sem a chave da mesa, o botão avisa para colá-la nas configurações. Não há
login Google nem configuração de Firebase.

## Sincronizar itens de compêndio

O seletor de equipamento do site pode mostrar itens reais do Foundry (com
dano/`activities` corretos) em vez de só o catálogo narrativo da wiki. Pra
isso funcionar:

1. No Foundry, crie (ou use um que já tenha) um compêndio de **Itens** com
   só o que você libera na sua mesa — pode arrastar itens de qualquer
   sourcebook pra dentro dele, não precisa criar do zero.
2. Opcional, mas recomendado pros itens que você quer que apareçam
   corretamente vinculados no site: em cada item, adicione a flag
   `arthinfo-fichas-sync.catalogKey` com o mesmo id que o item já usa no catálogo
   do site (ex: `adaga`) — pela aba "Detalhes/Flags" do próprio item no
   Foundry, ou via macro:
   ```js
   await item.setFlag('arthinfo-fichas-sync', 'catalogKey', 'adaga');
   ```
   Sem essa flag, o site ainda tenta casar pelo nome do item
   automaticamente, mas o Foundry não consegue equipar o item real
   automaticamente num Ator vinculado sem essa flag.
3. A sincronização usa a **Chave da mesa** (a mesma do passo anterior): os
   itens ficam no compêndio da sua mesa, atribuídos ao mestre. O catálogo
   público do site (SRD) é mantido pelo projeto e não recebe itens daqui.
4. Abra **Configurações do Jogo → Arthinfo Fichas Sync → Sincronizar Compêndio
   de Itens** (ou rode o macro abaixo, se o botão não aparecer na sua
   versão do Foundry):
   ```js
   game.modules.get('arthinfo-fichas-sync').api.openCompendiumSync();
   ```
5. Marque os compêndios que quer sincronizar (os compêndios do sistema dnd5e não aparecem: o SRD já está no catálogo público do site) e confirme. A sincronização
   usa a chave da mesa, roda em lotes (útil se o compêndio for grande) e
   mostra o progresso via notificação.

Rodar de novo mais tarde atualiza os itens já sincronizados (não duplica).

Para remover o que você enviou, use **Limpar compêndio** no mesmo diálogo: mostra
quantos itens saem (tudo ou um pack), pede confirmação e só apaga o compêndio da
sua mesa — nunca o catálogo público. Não dá para desfazer; só sincronizando de novo.

## Como funciona

- Ao vincular, o módulo guarda o `draftId` como flag do Ator
  (`arthinfo-fichas-sync.draftId`) e abre um stream ao vivo com o backend.
- Mudanças no Ator/itens no Foundry são enviadas ao backend (debounced, 1s)
  via `PUT`, que por sua vez distribui a mudança para quem mais estiver
  ouvindo aquele `draftId` (por exemplo, o site do jogador).
- Mudanças vindas do backend (feitas pelo site, ou por outra sessão do
  Foundry) chegam pelo stream e são aplicadas ao Ator/itens automaticamente,
  incluindo a lógica de preservar `system.activities` (ver
  [`src/sync-manager.js`](src/sync-manager.js)).
- Alguns campos são sincronizados **numa direção só** (ex: `hp.max`, só
  Foundry → site) — ver `ONE_WAY_FOUNDRY_TO_SITE` em `src/systems/dnd5e/data-mapper.js`
  e o `AGENTS.md` deste repo antes de "corrigir" uma sincronização que
  parece faltar num sentido.

## Gaps conhecidos

- **`actor.name` nunca é sincronizado** — renomear o Ator no Foundry não
  atualiza o nome exibido no site (issue #7).

## Migração do módulo antigo (`runarcana-sync`)

O id do módulo mudou de `runarcana-sync` para `arthinfo-fichas-sync`. No primeiro
`ready` do GM com o módulo novo, ele:

- copia o vínculo Ator ↔ ficha (`flags.runarcana-sync.draftId` → `flags.arthinfo-fichas-sync.draftId`);
- copia as configurações (chave da mesa, chave de compêndio) quando as do módulo novo ainda estão vazias.

Flags de itens (`sourceId`), de mensagens de chat e do compêndio (`catalogKey`) **não** são
reescritas: o módulo lê o escopo novo e, se vazio, o antigo. Antes de usar em produção:
desinstale o módulo antigo (ele e o novo no mesmo mundo disputariam os mesmos Atores), instale o novo
e confira se os Atores continuam vinculados. Macros que usavam
`game.modules.get('runarcana-sync')` precisam apontar para `'arthinfo-fichas-sync'`.
