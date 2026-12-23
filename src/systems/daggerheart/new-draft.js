// Ficha nova no site a partir de um Ator de Daggerheart. Vai quase vazia de
// propósito: ao vincular, a primeira sincronização a preenche com o Ator. Sem o
// bloco `live`, nada dela volta para o Ator antes disso.
export function newDaggerheartDraft(actor) {
  return {
    id: globalThis.crypto.randomUUID(),
    title: actor.name,
    gameSystem: 'daggerheart',
    contentVersion: '1',
    concept: { name: actor.name },
  };
}
