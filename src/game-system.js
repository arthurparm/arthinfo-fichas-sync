// Sistema de jogo do mundo x sistema da ficha (FDD-170). Cada sistema tem o seu
// mapeamento de campos (src/systems/): num mundo sem mapeamento o módulo leria e
// escreveria caminhos que não existem no Ator, então nada sincroniza ali.
export const DEFAULT_GAME_SYSTEM = 'dnd5e';

// Sistemas que o módulo sabe sincronizar.
export const SYNCABLE_SYSTEMS = new Set(['dnd5e', 'daggerheart']);

const LABELS = { dnd5e: 'D&D 5e', daggerheart: 'Daggerheart' };

export function gameSystemLabel(id) {
  return LABELS[id] ?? id;
}

// Ficha de API anterior ao FDD-170 não traz o campo: todas eram D&D.
export function draftGameSystem(draft) {
  return draft?.gameSystem ?? DEFAULT_GAME_SYSTEM;
}

export function worldGameSystem() {
  const id = globalThis.game?.system?.id;
  return typeof id === 'string' && id ? id : DEFAULT_GAME_SYSTEM;
}

/** Motivo para o módulo não sincronizar neste mundo, ou null. */
export function worldBlockReason(world = worldGameSystem()) {
  if (SYNCABLE_SYSTEMS.has(world)) return null;
  return `este mundo usa ${gameSystemLabel(world)}, que o módulo ainda não sincroniza. Nenhuma ficha é lida nem enviada.`;
}

/** Motivo para esta ficha não ser ligada a um Ator deste mundo, ou null. */
export function draftBlockReason(draft, world = worldGameSystem()) {
  const system = draftGameSystem(draft);
  if (system === world) return null;
  return `a ficha é de ${gameSystemLabel(system)} e este mundo usa ${gameSystemLabel(world)}.`;
}
