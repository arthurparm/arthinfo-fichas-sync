// O que o sincronizador precisa saber do Daggerheart, num lugar só.
import { applyDaggerheartDraft } from './apply-draft.js';
import { readDaggerheartMessage } from './chat-reader.js';
import { applyDeathMove, deathImagePaths, forgetSplit, readDeath } from './death.js';
import { applyDaggerheartEquip, applyItemCommand } from './item-command.js';
import { DAGGERHEART_PATCH_PATHS } from './patch-paths.js';
import { applyDaggerheartRest, readRest, restImagePaths } from './rest.js';
import { extraImagePaths, largeImagePaths, readDaggerheartLive, readDaggerheartSheet } from './sheet-mapper.js';
import { postDaggerheartRoll } from './site-roll.js';

export const daggerheart = {
  patchPaths: DAGGERHEART_PATCH_PATHS,
  apply: applyDaggerheartDraft,
  postRoll: postDaggerheartRoll,
  readMessage: readDaggerheartMessage,
  itemCommand: applyItemCommand,
  equip: applyDaggerheartEquip,
  rest: applyDaggerheartRest,
  deathMove: applyDeathMove,
  actorUpdated: forgetSplit,
  /** Configuração do mundo que muda o que a ficha mostra (movimentos de descanso, limite de cartas). */
  isWorldRule: (key) => key === `daggerheart.${CONFIG.DH?.SETTINGS?.gameSettings?.Homebrew}`,
  extraImagePaths: (actor) => [...extraImagePaths(actor), ...restImagePaths(), ...deathImagePaths()],
  largeImagePaths,
  overlay(actor, base, imgOf) {
    base.concept = { ...base.concept, name: actor.name };
    base.daggerheart = {
      sheet: { ...readDaggerheartSheet(actor, imgOf), rest: readRest(actor, imgOf), death: readDeath(actor, imgOf) },
      live: readDaggerheartLive(actor),
    };
  },
};
