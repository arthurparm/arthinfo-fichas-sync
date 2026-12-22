// O que o sincronizador precisa saber do Daggerheart, num lugar só.
import { applyDaggerheartDraft } from './apply-draft.js';
import { DAGGERHEART_PATCH_PATHS } from './patch-paths.js';
import { extraImagePaths, largeImagePaths, readDaggerheartLive, readDaggerheartSheet } from './sheet-mapper.js';
import { postDaggerheartRoll } from './site-roll.js';

export const daggerheart = {
  patchPaths: DAGGERHEART_PATCH_PATHS,
  apply: applyDaggerheartDraft,
  postRoll: postDaggerheartRoll,
  extraImagePaths,
  largeImagePaths,
  overlay(actor, base, imgOf) {
    base.concept = { ...base.concept, name: actor.name };
    base.daggerheart = { sheet: readDaggerheartSheet(actor, imgOf), live: readDaggerheartLive(actor) };
  },
};
