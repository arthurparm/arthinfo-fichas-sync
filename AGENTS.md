# arthinfo-fichas-sync

Módulo do Foundry VTT que vincula um Ator a uma ficha do **Arthinfo
Fichas** e mantém os dois sincronizados em tempo real (atributos, HP,
itens, condições, efeitos). JS puro, roda dentro do Foundry. Nome da
pasta e `module.json` agora usam `arthinfo-fichas-sync`. O id antigo `runarcana-sync`
ainda aparece de propósito em `src/module-id.js` e `src/legacy-migration.js`: é a
migração de flags/configurações de mundos que já usavam o módulo antigo. Ecossistema e regras de trabalho:
`../AGENTS.md` e `../.agents/` (direção de sync e `lastKnownDraft`).

## Comandos

- `npm run dev` — Vite em modo watch.
- `npm run build` — gera `dist/module.js` (versão publicada no
  `module.json`/Foundry).
- `npm run lint` — ESLint, sem nenhum aviso permitido
  (`--max-warnings 0`). CI em
  `.github/workflows/ci.yml` roda lint, testes e build.
- `npm run test` — Vitest (`*.spec.js` ao lado de cada arquivo fonte).
  Isso não substitui verificação in-world no Foundry.

## Estrutura

- `src/sync-manager.js` — o coração do módulo. `handleActorUpdate` escuta
  mudança no Ator do Foundry, parte da última cópia conhecida do draft
  (`lastKnownDraft`, nunca faz PUT sem essa base) e sobrescreve só os
  campos mapeados antes de mandar pro backend. Quais campos entram no
  sync se conferem aqui — não assumir `actor.name` nem qualquer outro
  campo sem ler o mapper.
- `src/systems/dnd5e/` — tudo que lê ou escreve campo do D&D (mapa de campos,
  PV, descanso, slots, magias). O resto de `src/` não conhece sistema; só
  `index.js`, `sync-manager.js` e `compendium-sync.js` fazem a ligação (o
  ESLint barra os outros). `src/game-system.js` trava mundo e ficha de
  sistemas diferentes (FDD-170).
- `src/systems/daggerheart/` — o mesmo para o Daggerheart. `sheet-mapper.js` lê o Ator
  em dois blocos: `sheet` (calculado ou nomeado pelo Foundry, só Foundry → site) e
  `live` (PV, Fadiga, Esperança, armadura, cofre e quantidades, nos dois sentidos).
  `apply-draft.js` é o único que escreve no Ator, e só o `live`. O `sync-manager.js`
  escolhe o adaptador pelo sistema do mundo aberto.
- `src/systems/dnd5e/data-mapper.js` — `ATTR_MAP` (de/para Foundry ↔ site) e
  `ONE_WAY_FOUNDRY_TO_SITE` (campos que só vão de Foundry pro site, nunca
  voltam — ver comentário no arquivo sobre o motivo de `hp.max` estar
  aqui). Ao adicionar um campo novo ao mapa, decidir explicitamente a
  direção — não assumir bidirecional por padrão. Pra valor que o `dnd5e`
  já calcula (bônus de ataque, CD de magia etc.), preferir puxar o dado
  **derivado** do Foundry (`item.labels`, activity já resolvida) em vez
  de só `item.toObject()` — isso serializa a fonte, não o resultado
  depois de efeito ativo/estilo de luta/bônus mágico — e mandar pro site
  como campo one-way, no lugar de deixar o site reimplementar a fórmula.
  Ver `../AGENTS.md` (Arquitetura que atravessa os repos).
- `src/draft-selector.js` — diálogo de vincular um Ator a um draft
  existente (`actor.setFlag(MODULE_ID, 'draftId', ...)` — esse flag
  no Ator é a fonte da verdade de "qual draft está vinculado", não o
  draft em si).
- `src/api-client.js` — chamadas HTTP pro `arthinfo-fichas-api`.
- `src/compendium-sync.js` / `compendium-sync-dialog.js` — sincronização
  de itens do compêndio (usa a chave da mesa, nunca `COMPENDIUM_SYNC_KEY` — FDD-74; o diálogo
  também tem "Limpar compêndio", que apaga só o compêndio da mesa).
- `src/index.js` — hooks do Foundry (`Hooks.on(...)`), ponto de entrada.

Login Firebase é no site, não neste módulo. Não reintroduzir cliente
Firebase aqui sem pedido explícito.

## Issues

Antes de tratar “campo não sincroniza” como bug, ler `data-mapper.js` /
`sync-manager.js` e `gh issue list` neste repo. Remote é público: push na
branch default só com confirmação.
