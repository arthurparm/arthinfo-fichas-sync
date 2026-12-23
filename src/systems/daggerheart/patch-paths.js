// Caminhos da ficha de Daggerheart que saem por PATCH: a mesma lista de
// arthinfo-fichas-api/src/systems/daggerheart/patch-rules.js.
export const DAGGERHEART_PATCH_PATHS = {
  scalar: [
    'concept.name',
    'concept.portraitUrl',
    'daggerheart.sheet',
    ...['hitPoints', 'stress', 'hope', 'armor'].map((key) => `daggerheart.live.marks.${key}`),
    'daggerheart.live.vault',
  ],
  // Um item por vez: a quantidade que o site mudou em outro não volta atrás.
  maps: ['daggerheart.live.stock'],
  whole: [],
};
