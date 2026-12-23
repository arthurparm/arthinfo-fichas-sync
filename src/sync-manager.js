// foundry-module/src/sync-manager.js
import {
  ATTR_MAP,
  ONE_WAY_FOUNDRY_TO_SITE,
  NON_BLANK_FOUNDRY_PATHS,
  ABILITY_KEYS,
  SKILL_KEY_MAP,
  readActorTraits,
  readFoundryBiography,
  mergeFoundryBiography,
  readFoundryIdentity,
  readItemComputedCombat,
  foundrySkillValueToProficiencyLevel,
  proficiencyLevelToFoundrySkillValue,
} from './systems/dnd5e/data-mapper.js';
import { DND_PATCH_PATHS } from './systems/dnd5e/patch-paths.js';
import { UNSUPPORTED, applyPatchLocally, buildPatch, deepEqual } from './draft-diff.js';
import { findItemsByCatalogKeys, compendiumImg } from './compendium-sync.js';
import { postSiteRollToChat } from './chat-roll.js';
import { consumeSiteHitDieRoll } from './systems/dnd5e/consume-hit-die.js';
import { getDraftIdsLinkedToOtherActors } from './draft-selector.js';
import { applyItemEquip } from './systems/dnd5e/apply-item-equip.js';
import { applyItemCast } from './systems/dnd5e/apply-item-cast.js';
import { applyRest } from './systems/dnd5e/apply-rest.js';
import { applySpellSlot } from './systems/dnd5e/apply-spell-slot.js';
import { isCachedSpell } from './systems/dnd5e/cached-spell.js';
import {
  draftFeatIdsToLocalIds,
  forgetDeletedFeatIds,
  localFeatIdsToDraftIds,
  rememberCreatedFeats,
  rewriteItemAdvancementOrigin,
} from './systems/dnd5e/origin-link.js';
import { LEGACY_MODULE_ID, MODULE_ID, adoptLegacyModuleFlags, legacyModuleFlagDeletions, readFlag } from './module-id.js';
import { clearFirstSyncPending, shouldSeedDraftFromActor } from './first-link.js';
import { encodePortrait } from './portrait.js';
import { ImageStore, isImageRef } from './image-store.js';
import { actorHasNoMaxHp, repairClassHitPoints, startAtFullHitPoints } from './systems/dnd5e/class-hit-points.js';
import { SyncStatusTracker } from './sync-status.js';
import { draftBlockReason, worldGameSystem } from './game-system.js';
import { daggerheart } from './systems/daggerheart/index.js';

// Mundo de outro sistema tem o próprio adaptador; sem um, vale o D&D deste arquivo.
const ADAPTERS = { daggerheart };
export const worldAdapter = () => ADAPTERS[worldGameSystem()] ?? null;
const patchPaths = () => worldAdapter()?.patchPaths ?? DND_PATCH_PATHS;

// Debounce por Ator (o primeiro argumento): agrupa edições rápidas do mesmo
// Ator. Um timer único para todos fazia a edição de um Ator cancelar a de
// outro editado no mesmo segundo, e a primeira nunca era enviada (FDD-75: o
// painel mostraria "pendente" para sempre).
//
// `maxWait` limita o adiamento: edição contínua (arrastar um slider, digitar)
// reiniciava o timer sem parar e o envio só saía depois que o Ator sossegava.
export function debounceByActor(func, wait, maxWait = 10_000) {
  const pending = new Map();
  return function(actor, ...rest) {
    const key = actor?.id;
    const now = Date.now();
    const startedAt = pending.get(key)?.startedAt ?? now;
    clearTimeout(pending.get(key)?.timer);
    const delay = Math.max(0, Math.min(wait, startedAt + maxWait - now));
    pending.set(key, {
      startedAt,
      timer: setTimeout(() => {
        pending.delete(key);
        func.call(this, actor, ...rest);
      }, delay),
    });
  };
}

// Sem a cópia da ficha vinda da API, nenhuma escrita sai (PUT sem base apaga
// campos do site). O painel mostra isso como erro, não como "pendente".
const NO_BASE_DRAFT_MESSAGE = 'Sem a cópia da ficha vinda da API: as edições deste Ator não são enviadas. Recarregue quando a API voltar.';

// A versão mais nova do servidor entre duas fichas (pelo updatedAt, ISO).
// Evento SSE atrasado não pode fazer a base voltar no tempo (FDD-162).
export function newerDraft(known, incoming) {
  if (!known) return incoming;
  if (!incoming) return known;
  const a = Date.parse(known.updatedAt);
  const b = Date.parse(incoming.updatedAt);
  // Sem data comparável, fica a que chegou (comportamento anterior).
  return Number.isFinite(a) && Number.isFinite(b) && a > b ? known : incoming;
}

const KEEP_LOCAL_ADVANCEMENT_TYPES = new Set(['class', 'subclass', 'race', 'background']);

// Limpa metadados do Foundry para evitar falsos positivos no diffing
function cleanItemData(itemData) {
  const cleaned = foundry.utils.deepClone(itemData);
  delete cleaned._stats;
  delete cleaned.sort;
  delete cleaned.ownership;
  delete cleaned.folder;
  // computed é Foundry -> site só (FDD-54): toObject() local não tem labels e o
  // Foundry rejeitaria o campo extra no schema do Item.
  delete cleaned.computed;
  // flags.runarcana-sync vira flags.arthinfo-fichas-sync. O sourceId não some:
  // muda de escopo. Sem isso o draft e o próximo update regravavam o id antigo.
  adoptLegacyModuleFlags(cleaned);
  if (cleaned.flags) {
    delete cleaned.flags.core;
    delete cleaned.flags.exportSource;
  }
  return cleaned;
}

// Diff de item já existente. A origem do dote entra traduzida pro id local,
// senão todo sync veria "<id do draft>.<adv>" contra "<id do Ator>.<adv>".
function preparedItemUpdate(lItem, sanitizedRemoteItem, remoteId) {
  const lItemClean = cleanItemData(lItem.toObject());
  const rItemClean = cleanItemData(sanitizedRemoteItem);
  // O avanço de classe/raça/antecedente é do Foundry: o site só manda o de PV
  // na criação. Comparar ou reescrever aqui apagaria o avanço real do Ator.
  if (KEEP_LOCAL_ADVANCEMENT_TYPES.has(lItemClean.type)) {
    if (lItemClean.system) delete lItemClean.system.advancement;
    if (rItemClean.system) delete rItemClean.system.advancement;
  }

  rItemClean._id = lItemClean._id;
  for (const scope of [MODULE_ID, LEGACY_MODULE_ID]) {
    if (lItemClean.flags?.[scope]) delete lItemClean.flags[scope];
    if (rItemClean.flags?.[scope]) delete rItemClean.flags[scope];
  }

  // deepEqual não depende da ordem das chaves (JSON.stringify dependia).
  const changed = !deepEqual(lItemClean, rItemClean);
  const flagFix = legacyModuleFlagDeletions(lItem);
  if (!changed && !flagFix) return null;
  if (!changed) return { flagFix };

  const updatePayload = sanitizedRemoteItem;
  updatePayload._id = lItem.id;
  if (KEEP_LOCAL_ADVANCEMENT_TYPES.has(lItemClean.type) && updatePayload.system) {
    delete updatePayload.system.advancement;
  }
  foundry.utils.setProperty(updatePayload, `flags.${MODULE_ID}.sourceId`, remoteId);
  // O escopo antigo sai num update só com "-=", sem misturar no item inteiro.
  return { content: updatePayload, flagFix };
}

/**
 * Garante que a estrutura de "Activities" de magias complexas (como Marca da Presa)
 * seja formatada e preservada corretamente para o D&D 5e v3+.
 */
function sanitizeActivities(itemData) {
  // Se não tem activities, não faz nada
  if (!itemData.system || !itemData.system.activities) return itemData;

  const activities = itemData.system.activities;

  // O Foundry D&D 5e v3+ espera que as activities sejam um dicionário de objetos
  // Se o backend enviar como array por engano, convertemos para objeto (dicionário)
  if (Array.isArray(activities)) {
    const dict = {};
    activities.forEach((act) => {
      // Gera um ID ou usa o existente
      const actId = act._id || foundry.utils.randomID();
      act._id = actId;
      dict[actId] = act;
    });
    itemData.system.activities = dict;
  } else if (typeof activities === 'object') {
    // Garante que cada atividade dentro do objeto tenha seu próprio _id correspondente à chave
    for (const [key, act] of Object.entries(activities)) {
      if (!act._id) act._id = key;
    }
  }

  return itemData;
}

function isDraftClaimedByAnotherActor(actor, draftId) {
  if (typeof game === 'undefined' || !game.actors) return false;
  return getDraftIdsLinkedToOtherActors(game.actors, actor.id).has(draftId);
}

function statusList(effect) {
  const statuses = effect.statuses;
  if (!statuses) return [];
  if (typeof statuses.size === 'number') return [...statuses].map(String);
  if (Array.isArray(statuses)) return statuses.map(String);
  if (typeof statuses === 'object') return Object.keys(statuses);
  return [];
}

function collectApplicableEffects(actor) {
  if (typeof actor.allApplicableEffects === 'function') {
    return [...actor.allApplicableEffects()];
  }
  const collection = actor.effects;
  return collection?.contents ?? (Array.isArray(collection) ? collection : []);
}

function isEnchantmentEffect(effect) {
  return effect.type === 'enchantment' || effect.isAppliedEnchantment === true;
}

function effectDurationLabel(effect) {
  const label = effect.duration?.label;
  if (!label) return '';
  const normalized = String(label).trim();
  if (!normalized) return '';
  if (/^(none|nenhum|permanent|permanente|indefinid)/i.test(normalized)) return '';
  return normalized;
}

function effectSourceName(effect, actor) {
  const parent = effect.parent;
  if (parent && parent !== actor && parent.name) return parent.name;
  return '';
}

function serializeEffectEntry(effect, actor, imgOf = compendiumImg) {
  const entry = { name: effect.name };
  const img = imgOf(effect.img || effect.icon);
  if (img) entry.img = img;
  if (effect.disabled) entry.disabled = true;
  if (effect.isSuppressed) entry.isSuppressed = true;
  if (effect.isTemporary) entry.isTemporary = true;
  const statuses = statusList(effect);
  if (statuses.length) entry.statuses = statuses;
  const durationLabel = effectDurationLabel(effect);
  if (durationLabel) entry.durationLabel = durationLabel;
  const source = effectSourceName(effect, actor);
  if (source) entry.source = source;
  return entry;
}

// Condição de status de verdade (enfeitiçado, envenenado, etc.) tem
// effect.statuses preenchido. Efeitos passivos de item (Defesa Desarmada)
// também vêm com disabled: false, mas statuses vazio — não entram aqui.
function serializeActorConditions(actor, imgOf) {
  return collectApplicableEffects(actor)
    .filter((effect) => !effect.disabled && !effect.isSuppressed && effect.name && !isEnchantmentEffect(effect))
    .map((effect) => serializeEffectEntry(effect, actor, imgOf))
    .filter((entry) => {
      const statuses = entry.statuses ?? [];
      if (statuses.length === 0) return false;
      return !statuses.every((status) => status === 'exhaustion');
    })
    .map((entry) => {
      const condition = { name: entry.name, statuses: entry.statuses };
      if (entry.img) condition.img = entry.img;
      return condition;
    });
}

// Aba Efeitos do Foundry: passivos, inativos, temporários e suprimidos.
function serializeActorEffects(actor, imgOf) {
  return collectApplicableEffects(actor)
    .filter((effect) => effect?.name && !isEnchantmentEffect(effect))
    .map((effect) => serializeEffectEntry(effect, actor, imgOf));
}

// Passos 1 a 2c de aplicar a ficha do site no Ator: o que mudou nos campos
// mapeados, nas características e nas proficiências. Devolve o objeto do
// `actor.update` (vazio se nada mudou). `changedOnSite(path)` diz se o site mexeu
// no campo desde a última ficha aplicada (FDD-162).
function collectRemoteActorUpdates(actor, data, { seedFromActor, changedOnSite }) {
  const updateData = {};
  const remoteMaxHp = foundry.utils.getProperty(data, 'derivedStats.maxHp');
  const siteHasNoHp = typeof remoteMaxHp === 'number' && remoteMaxHp <= 0;

  // 1. Processamento dinâmico de todos os atributos mapeados
  for (const [foundryPath, firebasePath] of (seedFromActor ? [] : Object.entries(ATTR_MAP))) {
    if (foundryPath.startsWith('system.abilities')) continue;
    if (ONE_WAY_FOUNDRY_TO_SITE.has(foundryPath)) continue;
    // Ficha sem PV máximo (0 herdado de Ator sem classe): o hp.value dela
    // não é um PV real e não pode zerar o Ator ao reconectar (FDD-90).
    if (siteHasNoHp && foundryPath.startsWith('system.attributes.hp.')) continue;
    if (!changedOnSite(firebasePath)) continue;
    const remoteValue = foundry.utils.getProperty(data, firebasePath);
    if (NON_BLANK_FOUNDRY_PATHS.has(foundryPath) && (typeof remoteValue !== 'string' || !remoteValue.trim())) continue;
    const localValue = foundry.utils.getProperty(actor, foundryPath);
    if (remoteValue !== undefined && remoteValue !== null && remoteValue !== localValue) {
      updateData[foundryPath] = remoteValue;
    }
  }

  // 2. Processamento Específico: Atributos com Bônus Racial
  (seedFromActor ? [] : ABILITY_KEYS).forEach(({ foundry: ab, firebase: fbKey }) => {
    if (!changedOnSite(`attributes.scores.${fbKey}`) && !changedOnSite(`attributes.originBonuses.${fbKey}`)) return;
    const currentVal = actor.system.abilities?.[ab]?.value || 0;
    const baseScore = foundry.utils.getProperty(data, `attributes.scores.${fbKey}`) || 10;
    const racialBonus = foundry.utils.getProperty(data, `attributes.originBonuses.${fbKey}`) || 0;

    const remoteVal = baseScore + racialBonus;
    if (currentVal !== remoteVal) {
      updateData[`system.abilities.${ab}.value`] = remoteVal;
    }
  });

  // 2b. Proficiência de resistência (0/1 no Foundry, booleano no site)
  (seedFromActor ? [] : ABILITY_KEYS).forEach(({ foundry: ab, firebase: fbKey }) => {
    if (!changedOnSite(`proficiencies.savingThrows.${fbKey}`)) return;
    const remoteProficient = foundry.utils.getProperty(data, `proficiencies.savingThrows.${fbKey}`);
    if (remoteProficient === undefined) return;
    const remoteVal = remoteProficient ? 1 : 0;
    const currentVal = actor.system.abilities?.[ab]?.proficient ?? 0;
    if (currentVal !== remoteVal) {
      updateData[`system.abilities.${ab}.proficient`] = remoteVal;
    }
  });

  // 2c. Proficiência de perícia (0/0.5/1/2 no Foundry <-> false/'half'/true/'expertise' no site, FDD-10)
  (seedFromActor ? [] : SKILL_KEY_MAP).forEach(({ foundry: sk, id }) => {
    if (!changedOnSite(`proficiencies.skills.${id}`)) return;
    const remoteLevel = foundry.utils.getProperty(data, `proficiencies.skills.${id}`);
    if (remoteLevel === undefined) return;
    const remoteVal = proficiencyLevelToFoundrySkillValue(remoteLevel);
    const currentVal = actor.system.skills?.[sk]?.value ?? 0;
    if (currentVal !== remoteVal) {
      updateData[`system.skills.${sk}.value`] = remoteVal;
    }
  });
  return updateData;
}

export class SyncManager {
  constructor(apiClient) {
    this.apiClient = apiClient;
    this.streams = new Map();
    // Atores vinculados a uma ficha que não existe mais (apagada no site,
    // FDD-155): o index.js pergunta uma vez se o mestre quer desvincular.
    this.missingDrafts = new Map();
    // Atores ligados a uma ficha de outro sistema de jogo (FDD-170): nada sai
    // nem entra enquanto o vínculo existir.
    this.blockedActors = new Set();
    this.activeSyncs = new Set();
    // Última ficha completa conhecida por ator, pra poder mesclar os campos
    // que o Foundry não conhece (concept, identity, equipment, etc.) ao
    // gravar via PUT, que substitui o registro inteiro no backend.
    this.lastKnownDraft = new Map();
    // Ficha que o Ator de fato reflete (FDD-162): a última aplicada nele com
    // sucesso, mais o que este cliente gravou. É a base do "o que mudou no
    // site". Separada de lastKnownDraft porque esta também recebe a ficha de
    // um 409 (error.current) que o Ator ainda não recebeu.
    this.lastAppliedDraft = new Map();
    // Fila por Ator para as fichas vindas do SSE: o EventSource não espera o
    // handler, e duas aplicações em paralelo se atropelavam (itens órfãos).
    this.applyQueues = new Map();
    // Escritas deste cliente concluídas enquanto uma aplicação da fila estava
    // em andamento: reaplicadas sobre o alvo dela no fim (FDD-162).
    this.ownWritesDuringApply = new Map();
    // Última biografia do Ator vista por sync (FDD-50) — ver mergeFoundryBiography.
    this.lastBiography = new Map();
    // Cauda de PUTs por ator: o debounce do Ator e o de itens são separados,
    // então dois PUT full-replace podem disparar juntos (FDD-36). Cada um
    // clonaria a mesma base e o mais lento sobrescreveria o mais rápido.
    // Serializar garante que o segundo parta do draft que o primeiro salvou.
    this.saveQueues = new Map();
    // Retrato embutido por ator (FDD-71): { img, dataUrl }. Gerado fora do overlay
    // (que é síncrono) e reaproveitado enquanto o img do Ator não muda.
    this.portraits = new Map();
    // Imagens do Foundry guardadas na API por hash; o draft leva só a referência.
    this.images = new ImageStore(apiClient);
    this._imgOf = (path) => this.images.get(path) ?? compendiumImg(path);

    // Estado por Ator para o painel do mestre (FDD-75).
    this.status = new SyncStatusTracker();

    this.debouncedActorUpdate = debounceByActor(this._executeActorUpdate.bind(this), 1000);
    this.debouncedItemUpdate = debounceByActor(this._executeItemUpdate.bind(this), 1000);
  }

  notifyApiError(action, error, actor) {
    console.error(`Arthinfo Fichas | Falha ao ${action} a ficha ${actor?.name || actor?.id || 'desconhecida'}:`, error);
    ui.notifications.error(`Arthinfo Fichas: erro ao ${action} a ficha ${actor?.name || actor?.id || ''}: ${error?.message || 'erro desconhecido'}`);
  }

  async startListening(actor) {
    const draftId = readFlag(actor, 'draftId');
    if (!draftId || this.streams.has(actor.id)) return;
    if (isDraftClaimedByAnotherActor(actor, draftId)) {
      console.warn(
        `Arthinfo Fichas | ${actor.name} não inicia sync: a ficha ${draftId} já está vinculada a outro Ator.`,
      );
      return;
    }
    // Marca a vaga antes de qualquer await, pra uma segunda chamada concorrente
    // (ex: duplo clique) não abrir dois streams pro mesmo ator. Removida no
    // catch caso a inicialização falhe (ex: chave inválida), pra uma
    // próxima tentativa não ficar travada indefinidamente.
    this.streams.set(actor.id, { close() {} });
    this.status.track(actor, draftId);

    try {
      try {
        const initialDraft = await this.apiClient.getDraft(draftId);
        if (initialDraft === null) {
          // 404: a ficha foi apagada no site. Abrir o stream só geraria um
          // erro por Ator a cada carga (FDD-155).
          if (await this._draftIsReallyMissing(draftId)) {
            this.streams.delete(actor.id);
            this.missingDrafts.set(actor.id, actor);
            this.status.setStream(actor.id, 'closed');
            this.status.markMissing(actor.id);
            return;
          }
          // O 404 não veio da API (outro servidor na porta, rota errada): não
          // trata como ficha apagada, o mestre não pode desvincular por isso.
          throw new Error('A API respondeu 404 para a ficha, mas não confirmou a lista de fichas. Confira o endereço do backend.');
        }
        this.missingDrafts.delete(actor.id);
        const blockReason = initialDraft ? draftBlockReason(initialDraft) : null;
        if (blockReason) {
          this.streams.delete(actor.id);
          this.blockedActors.add(actor.id);
          this.status.setStream(actor.id, 'closed');
          this.status.markError(actor.id, `Não sincroniza: ${blockReason}`);
          ui.notifications.warn(`Arthinfo Fichas: ${actor.name} não sincroniza: ${blockReason}`);
          return;
        }
        this.blockedActors.delete(actor.id);
        if (initialDraft) {
          this.lastKnownDraft.set(actor.id, initialDraft);
          // FDD-60: primeiro vínculo de um Ator que já é personagem: o Ator
          // semeia a ficha (o _executeActorUpdate abaixo), não o contrário.
          const loadCheckpoint = this.status.checkpoint();
          const seedFromActor = shouldSeedDraftFromActor(actor);
          await this._applyRemoteDraft(actor, initialDraft, { seedFromActor });
          this.lastAppliedDraft.set(actor.id, initialDraft);
          // Publica campos só-Foundry (retrato, death saves, condições)
          // e os itens do Ator (classe/raça/feats) que o draft remoto
          // ainda não tem — sem isso o cabeçalho da ficha fica com a
          // classe/origem da wiki e a aba Características perde a Fúria.
          await this._executeActorUpdate(actor, draftId);
          await this._executeItemUpdate(actor, draftId);
          await clearFirstSyncPending(actor);
          this.status.markSynced(actor.id, loadCheckpoint);
        }
      } catch (error) {
        this.status.markError(actor.id, error);
        this.notifyApiError('carregar', error, actor);
      }

      const handle = await this.apiClient.openStream(
        draftId,
        async (message) => {
          const adapter = worldAdapter();
          if (message.roll) {
            if (adapter) {
              await adapter.postRoll(actor, message.roll);
              return;
            }
            await postSiteRollToChat(actor, message.roll);
            await consumeSiteHitDieRoll(actor, message.roll);
            return;
          }
          if (message.itemEquip) {
            await (adapter?.equip ?? applyItemEquip)(actor, message.itemEquip);
            return;
          }
          if (message.itemCommand) {
            await adapter?.itemCommand?.(actor, message.itemCommand);
            return;
          }
          if (message.itemCast) {
            await applyItemCast(actor, message.itemCast);
            return;
          }
          if (message.rest) {
            await (adapter?.rest ?? applyRest)(actor, message.rest);
            return;
          }
          if (message.deathMove) {
            await adapter?.deathMove?.(actor, message.deathMove);
            return;
          }
          if (message.spellSlot) {
            await applySpellSlot(actor, message.spellSlot);
            return;
          }
          this.lastKnownDraft.set(actor.id, newerDraft(this.lastKnownDraft.get(actor.id), message.data));
          if (message.sourceClientId === this.apiClient.clientId) {
            // Eco da própria escrita deste cliente: já refletido localmente
            // (e projetado em lastAppliedDraft no save).
            return;
          }
          // Falha já vai para o log da fila; o EventSource não espera esta promise.
          await this._queueRemoteApply(actor).catch(() => {});
        },
        (error) => {
          if (error?.status === 404) {
            // Ficha apagada com o Foundry aberto: o stream já não reconecta.
            this.status.markMissing(actor.id);
            if (!this.missingDrafts.has(actor.id)) {
              this.missingDrafts.set(actor.id, actor);
              ui.notifications.warn(
                `Arthinfo Fichas: a ficha de ${actor.name} foi apagada no site. Desvincule o Ator pelo menu da ficha: as edições dele no Foundry não têm para onde ir.`,
              );
            }
            return;
          }
          if (error?.status === 401) {
            // Chave revogada ou trocada: o ticket não sai mais e o retry não resolve.
            this.status.markError(actor.id, 'A API recusou a chave da mesa ao reconectar (revogada?).');
          }
          console.warn('Arthinfo Fichas | Stream desconectado, tentando reconectar automaticamente:', error);
        },
        { onStatus: (state) => this.status.setStream(actor.id, state) },
      );

      this.streams.set(actor.id, handle);
    } catch (error) {
      this.streams.delete(actor.id);
      this.status.setStream(actor.id, 'closed');
      this.status.markError(actor.id, error);
      this.notifyApiError('conectar ao stream de', error, actor);
    }
  }

  // Confirma a ausência: só a API devolve a lista de fichas (200 com array).
  // Quem não é a API (ou erro de rede) lança, e quem chama vira erro normal.
  async _draftIsReallyMissing(draftId) {
    const drafts = await this.apiClient.listDrafts();
    if (!Array.isArray(drafts)) return false;
    return !drafts.some((draft) => draft?.id === draftId);
  }

  stopListening(actor) {
    const handle = this.streams.get(actor.id);
    if (handle) {
      handle.close();
      this.streams.delete(actor.id);
    }
    this.lastKnownDraft.delete(actor.id);
    this.lastAppliedDraft.delete(actor.id);
    this.applyQueues.delete(actor.id);
    this.lastBiography.delete(actor.id);
    this.portraits.delete(actor.id);
    this.missingDrafts.delete(actor.id);
    this.blockedActors.delete(actor.id);
    this.status.forget(actor.id);
  }

  /**
   * Aplica no Ator a ficha mais nova conhecida, uma de cada vez por Ator.
   * Só o que mudou no site em relação a lastAppliedDraft vai para o Ator
   * (FDD-162): uma edição do Foundry ainda não enviada não é desfeita por uma
   * ficha que trouxe o valor antigo desse campo.
   */
  _queueRemoteApply(actor) {
    const previousRun = this.applyQueues.get(actor.id) ?? Promise.resolve();
    const run = previousRun.then(async () => {
      const target = this.lastKnownDraft.get(actor.id);
      if (!target) return;
      const previous = this.lastAppliedDraft.get(actor.id) ?? null;
      const ownWrites = [];
      this.ownWritesDuringApply.set(actor.id, ownWrites);
      this.activeSyncs.add(actor.id);
      try {
        await this._applyRemoteDraft(actor, target, { previous });
        // Só depois de aplicar: se falhar no meio, a próxima ficha reaplica.
        // O que este cliente gravou durante a aplicação continua valendo.
        let applied = target;
        for (const patch of ownWrites) {
          if (patch === UNSUPPORTED) {
            applied = null;
            break;
          }
          applied = applyPatchLocally(applied, patch);
        }
        if (applied) this.lastAppliedDraft.set(actor.id, applied);
        else this.lastAppliedDraft.delete(actor.id);
        this.status.markRemoteApplied(actor.id);
      } finally {
        this.activeSyncs.delete(actor.id);
        this.ownWritesDuringApply.delete(actor.id);
      }
      // Os ganchos ficam mudos durante a aplicação: o que o sistema mudou por conta
      // própria (ex.: condição ao encher a Fadiga) sai agora. Sem diferença, nada é enviado.
      // Só o GM ativo: no outro o Ator ainda não recebeu a mudança e pareceria tê-la desfeito.
      if (worldAdapter() && game.user?.id === game.users?.activeGM?.id) this.handleActorUpdate(actor);
    });
    const tail = run.catch((error) => {
      console.error(`Arthinfo Fichas | Falha ao aplicar a ficha do site em ${actor.name}:`, error);
    });
    this.applyQueues.set(actor.id, tail);
    tail.then(() => {
      if (this.applyQueues.get(actor.id) === tail) this.applyQueues.delete(actor.id);
    });
    return run;
  }

  /**
   * O que o Ator mudou em relação à ficha que ele reflete (FDD-162). É isso, e
   * só isso, que um save manda: um campo que o Ator não mexeu não leva o valor
   * velho por cima do que o site gravou e o Ator ainda não recebeu.
   * Devolve { patch, target } (target = a base aplicada com o Ator por cima),
   * ou null sem base aplicada.
   */
  _localChanges(actor, overlay) {
    const applied = this.lastAppliedDraft.get(actor.id);
    if (!applied) return null;
    const target = foundry.utils.deepClone(applied);
    overlay(actor, target);
    return { patch: buildPatch(applied, target, patchPaths()), target, applied };
  }

  // O que este cliente acabou de gravar já está no Ator: entra em
  // lastAppliedDraft para a próxima ficha do site não "devolver" esse valor
  // por cima de uma edição mais nova ainda na fila (FDD-162).
  _recordOwnWrite(actorId, local) {
    if (!local || local.patch === null) return;
    this.ownWritesDuringApply.get(actorId)?.push(local.patch);
    const current = this.lastAppliedDraft.get(actorId);
    if (!current) return;
    if (local.patch === UNSUPPORTED) {
      // Sem patch: a projeção do Ator só vale se a base não andou desde o envio.
      if (current === local.applied) this.lastAppliedDraft.set(actorId, local.target);
      else this.lastAppliedDraft.delete(actorId);
      return;
    }
    this.lastAppliedDraft.set(actorId, applyPatchLocally(current, local.patch));
  }

  /**
   * @param {object} [options]
   * @param {boolean} [options.seedFromActor] primeiro vínculo: o Ator semeia a ficha (FDD-60).
   * @param {object|null} [options.previous] ficha que o Ator já reflete (lastAppliedDraft). Com ela,
   *   só o que mudou no site entre as duas é aplicado no Ator (FDD-162): o valor
   *   que o site não mexeu não desfaz uma edição do Foundry que ainda está na
   *   fila. Sem ela (carga inicial), a ficha inteira é aplicada.
   */
  async _applyRemoteDraft(actor, data, { seedFromActor = false, previous = null } = {}) {
    const adapter = worldAdapter();
    if (adapter) {
      if (!seedFromActor) await adapter.apply(actor, data, previous);
      return;
    }
    const changedOnSite = (path) =>
      !previous || !deepEqual(foundry.utils.getProperty(previous, path), foundry.utils.getProperty(data, path));
    // Antes de criar/atualizar itens: se o Ator ainda não tem PV máximo, quem
    // der PV a ele (classe nova ou reparada) também o deixa com a vida cheia.
    const hadNoMaxHp = actorHasNoMaxHp(actor);
    const updateData = collectRemoteActorUpdates(actor, data, { seedFromActor, changedOnSite });

    if (Object.keys(updateData).length > 0) {
      await actor.update(updateData);
    }

    // 3. Deep Sync Inteligente de Itens (Garantindo suporte a Magias Complexas)
    if (Array.isArray(data.items)) await this._applyRemoteItems(actor, data.items, previous);

    // 3b. Classe sem avanço de PV (Ator criado por versão antiga do builder):
    // sem isso hp.max fica 0 e o personagem aparece caído.
    try {
      await repairClassHitPoints(actor);
    } catch (error) {
      console.warn('Arthinfo Fichas | Não foi possível reparar o PV da classe:', error);
    }
    try {
      await startAtFullHitPoints(actor, hadNoMaxHp);
    } catch (error) {
      console.warn('Arthinfo Fichas | Não foi possível encher o PV do Ator:', error);
    }

    // 4. Equipar itens reais do compêndio local, quando o equipamento do
    // draft (armorId/weaponIds/gearIds) bater com a flag catalogKey de um
    // item de compêndio já sincronizado. Sem correspondência, não faz nada
    // (comportamento passivo, sem regressão).
    if (data.equipment && changedOnSite('equipment')) {
      await this._applyEquipmentFromCompendium(actor, data.equipment);
    }
  }

  // Passo 3: cria, atualiza e apaga no Ator os itens da ficha do site. Com
  // `previous` (FDD-162), só o que o site mexeu desde a ficha anterior.
  async _applyRemoteItems(actor, items, previous) {
    // Cache de magia do dnd5e é estado do Foundry: nunca vem do site (FDD-117).
    const remoteItems = items.filter((item) => !isCachedSpell(item));
    const localItems = actor.items.contents;
    // Com a ficha anterior (FDD-162): item que o site não mexeu não é
    // recriado nem revertido no Ator, e só sai do Ator o item que o site
    // apagou (estava na anterior e sumiu). Sem ela, vale a ficha inteira.
    const previousItems = previous && Array.isArray(previous.items)
      ? new Map(previous.items.map((item) => [item._id, item]))
      : null;
    const unchangedOnSite = (rItem) =>
      previousItems !== null && previousItems.has(rItem._id) && deepEqual(previousItems.get(rItem._id), rItem);

    // Dote já no Ator: _id do draft → id local. Classe não entra.
    // "<compendiumId>.adv" (o que o site grava hoje) não é _id de dote e fica.
    const draftFeatToLocal = draftFeatIdsToLocalIds(localItems);
    const toCreateFeats = [];
    const toCreateRest = [];
    const pendingUpdates = [];
    const toDelete = [];

    // Índices por sourceId e por id local: evita varrer os itens do Ator a cada
    // item do site. Vale o primeiro item do Ator que casa por qualquer um dos dois.
    const localBySourceId = new Map();
    const localById = new Map();
    localItems.forEach((item, index) => {
      const sourceId = readFlag(item, 'sourceId');
      if (sourceId && !localBySourceId.has(sourceId)) localBySourceId.set(sourceId, index);
      if (!localById.has(item.id)) localById.set(item.id, index);
    });
    const findLocalItem = (remoteId) => {
      const bySource = localBySourceId.get(remoteId);
      const byId = localById.get(remoteId);
      if (bySource === undefined && byId === undefined) return undefined;
      return localItems[Math.min(bySource ?? Infinity, byId ?? Infinity)];
    };
    const remoteIds = new Set(remoteItems.map((item) => item._id));

    for (const rItem of remoteItems) {
      if (unchangedOnSite(rItem)) continue;
      // Busca pelo ID original salvo nas flags, ou pelo ID direto
      const lItem = findLocalItem(rItem._id);

      // Sanitiza e formata o item (Especialmente as Activities de magias como Marca da Presa)
      const sanitizedRemoteItem = sanitizeActivities(foundry.utils.deepClone(rItem));
      delete sanitizedRemoteItem.computed;
      adoptLegacyModuleFlags(sanitizedRemoteItem);
      // img:<hash> é referência do site: o Ator guarda sempre o caminho do Foundry.
      if (isImageRef(sanitizedRemoteItem.img)) {
        const known = this.images.pathOf(sanitizedRemoteItem.img);
        if (lItem) sanitizedRemoteItem.img = lItem.img;
        else if (known) sanitizedRemoteItem.img = known;
        else delete sanitizedRemoteItem.img;
      }

      if (!lItem) {
        // Criação de novo item vindo do backend
        const newItem = sanitizedRemoteItem;
        foundry.utils.setProperty(newItem, `flags.${MODULE_ID}.sourceId`, rItem._id);
        delete newItem._id; // O Foundry DEVE gerar o _id local
        if (newItem.type === 'feat') toCreateFeats.push(newItem);
        else toCreateRest.push(newItem);
      } else {
        pendingUpdates.push({ sanitizedRemoteItem, lItem, remoteId: rItem._id });
      }
    }

    // Só apaga o que o sync criou a partir do draft (tem sourceId).
    // Itens nativos do Foundry (classe, raça, Fúria...) não têm essa
    // flag — se o site ainda não os conhece, não podem sumir do Ator.
    for (const lItem of localItems) {
      if (isCachedSpell(lItem)) continue; // cache do dnd5e fica como está (FDD-117)
      const sourceId = readFlag(lItem, 'sourceId');
      if (!sourceId) continue;
      const existsRemote = remoteIds.has(sourceId);
      const deletedOnSite = previousItems === null || previousItems.has(sourceId);
      if (!existsRemote && deletedOnSite) {
        toDelete.push(lItem.id);
      }
    }

    // Dote que este passe apaga não pode emprestar o id local pra uma magia.
    forgetDeletedFeatIds(draftFeatToLocal, toDelete);
    if (toDelete.length > 0) await actor.deleteEmbeddedDocuments("Item", toDelete);

    // Duas fases (FDD-140): o dote precisa existir antes da magia, porque
    // advancementOrigin novo é "<_id do dote no draft>.<advId>" e o dnd5e
    // exige o id local. Origem desconhecida não é reescrita.
    for (const item of toCreateFeats) rewriteItemAdvancementOrigin(item, draftFeatToLocal);
    if (toCreateFeats.length > 0) {
      const createdFeats = await actor.createEmbeddedDocuments("Item", toCreateFeats);
      rememberCreatedFeats(createdFeats, draftFeatToLocal);
    }
    for (const item of toCreateRest) rewriteItemAdvancementOrigin(item, draftFeatToLocal);
    const toUpdate = [];
    const flagFixes = [];
    for (const pending of pendingUpdates) {
      rewriteItemAdvancementOrigin(pending.sanitizedRemoteItem, draftFeatToLocal);
      const prepared = preparedItemUpdate(pending.lItem, pending.sanitizedRemoteItem, pending.remoteId);
      if (!prepared) continue;
      if (prepared.content) toUpdate.push(prepared.content);
      if (prepared.flagFix) flagFixes.push({ _id: pending.lItem.id, ...prepared.flagFix });
    }
    if (toCreateRest.length > 0) await actor.createEmbeddedDocuments("Item", toCreateRest);
    if (toUpdate.length > 0) await actor.updateEmbeddedDocuments("Item", toUpdate);
    if (flagFixes.length > 0) await actor.updateEmbeddedDocuments("Item", flagFixes);
  }

  async _applyEquipmentFromCompendium(actor, equipment) {
    const wantedIds = [
      equipment.armorId,
      ...(equipment.weaponIds || []),
      ...(equipment.gearIds || []),
    ].filter(Boolean);
    if (wantedIds.length === 0) return;

    let matches;
    try {
      matches = await findItemsByCatalogKeys(wantedIds);
    } catch (error) {
      console.warn('Arthinfo Fichas | Falha ao procurar itens de equipamento no compêndio:', error);
      return;
    }
    if (matches.size === 0) return;

    const localItems = actor.items.contents;
    const toCreate = [];

    for (const [catalogKey, ref] of matches) {
      const alreadyEquipped = localItems.some(
        (item) => readFlag(item, 'catalogKey') === catalogKey
      );
      if (alreadyEquipped) continue;

      const pack = game.packs.get(ref.packId);
      const sourceDoc = pack ? await pack.getDocument(ref.foundryId) : null;
      if (!sourceDoc) continue;

      const itemData = sourceDoc.toObject();
      delete itemData._id;
      foundry.utils.setProperty(itemData, `flags.${MODULE_ID}.catalogKey`, catalogKey);
      toCreate.push(itemData);
    }

    if (toCreate.length > 0) {
      await actor.createEmbeddedDocuments('Item', toCreate);
    }
  }

  async handleActorUpdate(actor, _changes) {
    if (this.activeSyncs.has(actor.id) || this.blockedActors.has(actor.id)) return;

    const draftId = readFlag(actor, 'draftId');
    if (!draftId) return;
    if (isDraftClaimedByAnotherActor(actor, draftId)) return;

    worldAdapter()?.actorUpdated?.(actor)?.catch((error) => console.warn('Arthinfo Fichas | Falha ao atualizar o Ator:', error));
    this.status.markPending(actor.id, 'actor');
    this.debouncedActorUpdate(actor, draftId);
  }

  _overlayPortrait(actor, base) {
    // Retrato: só Foundry -> site. A ficha não deve alterar o img do Ator.
    // Enquanto o retrato não foi gerado, mantém o que a ficha já tem.
    // Preferência: referência por hash (API guarda a imagem); reserva: cópia
    // embutida na ficha.
    const portrait = this.portraits.get(actor.id);
    let portraitValue;
    const portraitRef = this.images.get(actor.img);
    if (portraitRef) portraitValue = portraitRef;
    else if (portrait && portrait.img === actor.img) portraitValue = portrait.dataUrl;
    if (portraitValue !== undefined) {
      // Ator sem retrato utilizável só limpa o que a ficha tinha (caminho/URL
      // antiga); não inventa um campo vazio onde não havia nada.
      const current = foundry.utils.getProperty(base, 'concept.portraitUrl');
      if (portraitValue || current) {
        foundry.utils.setProperty(base, 'concept.portraitUrl', portraitValue);
      }
    }
  }

  _overlayActorOntoDraft(actor, base) {
    const adapter = worldAdapter();
    if (adapter) {
      adapter.overlay(actor, base, this._imgOf);
      this._overlayPortrait(actor, base);
      return;
    }
    // Ator sem classe/PV aplicado (hp.max 0) ainda não tem PV de verdade:
    // não envia hp.* pro site, que senão mostra 0/0 e "caído" (FDD-90).
    const actorHasNoHp = !(foundry.utils.getProperty(actor, 'system.attributes.hp.max') > 0);
    for (const [foundryPath, firebasePath] of Object.entries(ATTR_MAP)) {
      if (foundryPath.startsWith('system.abilities')) continue;
      if (actorHasNoHp && foundryPath.startsWith('system.attributes.hp.')) continue;
      const currentValue = foundry.utils.getProperty(actor, foundryPath);
      if (currentValue !== undefined) {
        foundry.utils.setProperty(base, firebasePath, currentValue);
      }
    }

    ABILITY_KEYS.forEach(({ foundry: ab, firebase: fbKey }) => {
      const currentVal = actor.system.abilities?.[ab]?.value;
      if (currentVal === undefined) return;
      const racialBonus = foundry.utils.getProperty(base, `attributes.originBonuses.${fbKey}`) || 0;
      foundry.utils.setProperty(base, `attributes.scores.${fbKey}`, currentVal - racialBonus);
    });

    // Proficiência de resistência: Foundry manda (0/1 -> booleano do site)
    ABILITY_KEYS.forEach(({ foundry: ab, firebase: fbKey }) => {
      const proficient = actor.system.abilities?.[ab]?.proficient;
      if (proficient === undefined) return;
      foundry.utils.setProperty(base, `proficiencies.savingThrows.${fbKey}`, proficient >= 1);
    });

    // Proficiência de perícia: Foundry manda (0/0.5/1/2 -> ProficiencyLevel
    // do site, incluindo 'half' pra meia-proficiência, FDD-10)
    SKILL_KEY_MAP.forEach(({ foundry: sk, id }) => {
      const value = actor.system.skills?.[sk]?.value;
      if (value === undefined) return;
      foundry.utils.setProperty(base, `proficiencies.skills.${id}`, foundrySkillValueToProficiencyLevel(value));
    });

    // Habilidade de conjuração: só Foundry -> site (não editável na ficha).
    // Cobre só a classe conjuradora principal (system.attributes.spellcasting
    // é um campo único no ator, dnd5e não separa por classe em multiclasse).
    const spellcastingAbility = actor.system.attributes?.spellcasting;
    if (spellcastingAbility) {
      const match = ABILITY_KEYS.find(({ foundry: ab }) => ab === spellcastingAbility);
      if (match) {
        foundry.utils.setProperty(base, 'spellcasting.ability', match.firebase);
      }
    }

    this._overlayPortrait(actor, base);
    base.conditions = serializeActorConditions(actor, this._imgOf);
    base.effects = serializeActorEffects(actor, this._imgOf);
    // Sentidos, resistências, proficiências de armadura/arma e idiomas —
    // listas/objetos, só Foundry -> site (evita eco de Set vs array).
    base.traits = readActorTraits(actor);
    base.foundryIdentity = readFoundryIdentity(actor);
    // FDD-50: biografia do Foundry só entra quando mudou lá (ou preenche vazio na
    // primeira leitura); nunca reescreve a cada PUT o texto que o site editou.
    const biography = readFoundryBiography(actor);
    const seen = this.lastBiography.get(actor.id);
    this.lastBiography.set(actor.id, biography);
    base.identity = mergeFoundryBiography(base.identity, biography.identity, seen?.identity);
    base.description = mergeFoundryBiography(base.description, biography.description, seen?.description);
    // Ataque/CD de item dependem de atributo, efeito e estilo de luta: mudança no
    // Ator (não no item) refresca computed sem re-serializar o array inteiro.
    this._refreshItemComputedOntoDraft(actor, base);
  }

  // Copia labels já resolvidos do item vivo pros itens que já estão no draft (FDD-54).
  _refreshItemComputedOntoDraft(actor, base) {
    if (!Array.isArray(base.items) || !actor.items) return;
    const liveById = new Map();
    for (const item of actor.items) {
      const id = readFlag(item, 'sourceId') || item.id;
      if (id) liveById.set(id, item);
    }
    for (const draftItem of base.items) {
      const live = liveById.get(draftItem._id);
      if (!live) continue;
      const computed = readItemComputedCombat(live);
      if (computed) draftItem.computed = computed;
      else delete draftItem.computed;
    }
  }

  _overlayItemsOntoDraft(actor, base) {
    // Item muda número do Ator (armadura, arma equipada): o adaptador relê tudo.
    if (worldAdapter()) {
      this._overlayActorOntoDraft(actor, base);
      return;
    }
    const itemsData = [];
    // Id local do dote → _id no draft. Prefixo que não é dote nosso fica como está.
    const localFeatToDraft = localFeatIdsToDraftIds(actor.items);
    for (const item of actor.items) {
      if (isCachedSpell(item)) continue; // cache do dnd5e não é item da ficha (FDD-117)
      try {
        const data = item.toObject();
        data._id = readFlag(item, 'sourceId') || data._id;
        data.img = this._imgOf(data.img);
        rewriteItemAdvancementOrigin(data, localFeatToDraft);
        const cleaned = cleanItemData(data);
        // advancement de classe/raça é enorme e não é lido pela ficha —
        // sem isso o PUT às vezes falha e o item de classe some do draft.
        if (['class', 'subclass', 'race', 'background'].includes(cleaned.type) && cleaned.system) {
          delete cleaned.system.advancement;
        }
        const computed = readItemComputedCombat(item);
        if (computed) cleaned.computed = computed;
        itemsData.push(cleaned);
      } catch (error) {
        console.warn(`Arthinfo Fichas | Não foi possível serializar ${item.name} (${item.type}):`, error);
        const stub = {
          _id: readFlag(item, 'sourceId') || item.id,
          name: item.name,
          type: item.type,
          img: this._imgOf(item.img),
          system: item.type === 'class' ? { levels: item.system?.levels } : {},
        };
        const stubComputed = readItemComputedCombat(item);
        if (stubComputed) stub.computed = stubComputed;
        itemsData.push(stub);
      }
    }

    base.items = itemsData;
    base.foundryIdentity = readFoundryIdentity(actor);
    base.conditions = serializeActorConditions(actor, this._imgOf);
    base.effects = serializeActorEffects(actor, this._imgOf);
  }

  // kind ('actor' | 'items'): qual parte da ficha este save escreve, para o
  // painel de status (FDD-75) separar pendência e falha de cada uma.
  _saveDraftFromActor(actor, draftId, overlay, errorAction, prepare, kind) {
    const previous = this.saveQueues.get(actor.id) ?? Promise.resolve();
    const run = previous.then(async () => {
      // Preparo assíncrono (ex.: retrato) roda já dentro da fila, pra não mudar a ordem dos saves.
      await prepare?.();
      return this._saveDraftFromActorNow(actor, draftId, overlay, errorAction, kind);
    });
    // A fila segue mesmo se este save falhar; quem chamou ainda recebe o erro.
    const tail = run.catch(() => {});
    this.saveQueues.set(actor.id, tail);
    tail.then(() => {
      if (this.saveQueues.get(actor.id) === tail) this.saveQueues.delete(actor.id);
    });
    return run;
  }

  // Grava só o que mudou (PATCH, FDD-78). Cai no PUT inteiro quando o diff sai
  // da allowlist da API ou quando a API é antiga e não tem PATCH. Devolve o
  // draft salvo, ou null se nada mudou (não chama a API).
  async _persistDraft(draftId, before, next) {
    if (this.patchSupported === false) return this.apiClient.saveDraft(draftId, next);

    const patch = buildPatch(before, next, patchPaths());
    if (patch === null) return null;
    if (patch === UNSUPPORTED) return this.apiClient.saveDraft(draftId, next);

    try {
      return await this.apiClient.patchDraft(draftId, patch, before.updatedAt);
    } catch (error) {
      // Ficha apagada (404 com code) e 409/401/403... sobem; só "API sem PATCH"
      // (404/405 genérico) ou patch recusado (400/413) viram PUT.
      const apiWithoutPatch =
        (error?.status === 404 && error.code !== 'DRAFT_NOT_FOUND') || error?.status === 405;
      if (apiWithoutPatch) this.patchSupported = false;
      if (apiWithoutPatch || error?.status === 400 || error?.status === 413) {
        console.warn(`Arthinfo Fichas | PATCH recusado (HTTP ${error.status}); enviando a ficha inteira por PUT.`);
        return this.apiClient.saveDraft(draftId, next);
      }
      throw error;
    }
  }

  async _saveDraftFromActorNow(actor, draftId, overlay, errorAction, kind = null) {
    let checkpoint = null;
    let local = null;
    const writeOnce = async () => {
      if (!this.lastKnownDraft.has(actor.id)) {
        console.warn(`Arthinfo Fichas | Ignorando atualização de ${actor.name}: ainda não temos uma cópia da ficha vinda do backend.`);
        this.status.markError(actor.id, NO_BASE_DRAFT_MESSAGE, kind);
        return null;
      }
      // O overlay lê o Ator a partir daqui: edição anterior entra neste envio.
      checkpoint = this.status.checkpoint();
      const before = this.lastKnownDraft.get(actor.id);
      // O overlay marca a biografia do Ator como "vista" (mergeFoundryBiography):
      // guardar o estado antes, para o overlay do fallback não perder a edição.
      const hadBiography = this.lastBiography.has(actor.id);
      const seenBiography = this.lastBiography.get(actor.id);
      local = this._localChanges(actor, overlay);
      if (local && local.patch === null) return null; // o Ator não mudou nada
      // Com base aplicada e patch calculável: só a mudança do Ator, por cima da
      // versão do servidor. Sem isso, o overlay inteiro (comportamento antigo).
      let next;
      if (local && local.patch !== UNSUPPORTED) {
        next = applyPatchLocally(before, local.patch);
      } else {
        if (local) {
          if (hadBiography) this.lastBiography.set(actor.id, seenBiography);
          else this.lastBiography.delete(actor.id);
        }
        next = foundry.utils.deepClone(before);
        overlay(actor, next);
      }
      return this._persistDraft(draftId, before, next);
    };

    try {
      const saved = await writeOnce();
      if (saved) {
        this.lastKnownDraft.set(actor.id, newerDraft(this.lastKnownDraft.get(actor.id), saved));
        this._recordOwnWrite(actor.id, local);
      }
      if (checkpoint !== null) this.status.markSynced(actor.id, checkpoint, kind);
    } catch (error) {
      // 409: o site (ou outro Ator) escreveu por cima. Não descarta a mudança
      // do Ator — troca a base pela cópia atual do servidor e reaplica HP/itens.
      if (error?.status === 409 && error.current) {
        this.lastKnownDraft.set(actor.id, newerDraft(this.lastKnownDraft.get(actor.id), error.current));
        try {
          const saved = await writeOnce();
          if (saved) {
            this.lastKnownDraft.set(actor.id, newerDraft(this.lastKnownDraft.get(actor.id), saved));
            this._recordOwnWrite(actor.id, local);
          }
          if (checkpoint !== null) this.status.markSynced(actor.id, checkpoint, kind);
          return;
        } catch (retryError) {
          this._markSaveFailure(actor.id, retryError, kind);
          this.notifyApiError(errorAction, retryError, actor);
          throw retryError;
        }
      }
      this._markSaveFailure(actor.id, error, kind);
      this.notifyApiError(errorAction, error, actor);
      throw error;
    }
  }

  _markSaveFailure(actorId, error, kind) {
    if (error?.code === 'DRAFT_NOT_FOUND') this.status.markMissing(actorId);
    else if (error?.status === 409) this.status.markConflict(actorId, error, kind);
    else this.status.markError(actorId, error, kind);
  }

  async _executeActorUpdate(actor, draftId) {
    // O PUT substitui a ficha inteira no backend, então partimos da última
    // ficha conhecida (preserva campos só-Web como concept/identity/equipment)
    // e sobrepomos só os campos que o Foundry conhece, com o valor atual do ator.
    // Sem uma ficha base conhecida (ex: falha na carga inicial), NÃO salvamos —
    // um PUT sem base apagaria concept/identity/equipment no backend.
    if (!this.lastKnownDraft.has(actor.id)) {
      console.warn(`Arthinfo Fichas | Ignorando atualização de ${actor.name}: ainda não temos uma cópia da ficha vinda do backend.`);
      this.status.markError(actor.id, NO_BASE_DRAFT_MESSAGE, 'actor');
      return;
    }
    await this._saveDraftFromActor(actor, draftId, (currentActor, base) => {
      this._overlayActorOntoDraft(currentActor, base);
    }, 'salvar', () => this._ensureImages(actor), 'actor');
  }

  // Garante as imagens do Ator na API (retrato, itens, condições, efeitos) e,
  // quando o retrato não pôde ir por hash (API sem /api/images), gera a cópia
  // embutida de reserva (FDD-71).
  async _ensureImages(actor) {
    const paths = new Set();
    if (actor.img) paths.add(actor.img);
    for (const item of actor.items ?? []) {
      if (item?.img) paths.add(item.img);
    }
    for (const effect of collectApplicableEffects(actor)) {
      const path = effect?.img || effect?.icon;
      if (path) paths.add(path);
    }
    for (const path of worldAdapter()?.extraImagePaths(actor) ?? []) paths.add(path);
    await this.images.ensure(paths, new Set([actor.img, ...(worldAdapter()?.largeImagePaths(actor) ?? [])]));

    if (this.images.get(actor.img)) {
      this.portraits.delete(actor.id);
      return;
    }
    if (this.portraits.get(actor.id)?.img === actor.img) return;
    this.portraits.set(actor.id, { img: actor.img, dataUrl: await encodePortrait(actor.img) });
  }

  async handleItemUpdate(actor) {
    if (this.activeSyncs.has(actor.id) || this.blockedActors.has(actor.id)) return;
    const draftId = readFlag(actor, 'draftId');
    if (!draftId) return;
    if (isDraftClaimedByAnotherActor(actor, draftId)) return;

    this.status.markPending(actor.id, 'items');
    this.debouncedItemUpdate(actor, draftId);
  }

  async _executeItemUpdate(actor, draftId) {
    // Mesmo motivo do guard em _executeActorUpdate: sem uma ficha base
    // conhecida, um PUT aqui apagaria concept/identity/equipment no backend.
    if (!this.lastKnownDraft.has(actor.id)) {
      console.warn(`Arthinfo Fichas | Ignorando atualização de itens de ${actor.name}: ainda não temos uma cópia da ficha vinda do backend.`);
      this.status.markError(actor.id, NO_BASE_DRAFT_MESSAGE, 'items');
      return;
    }

    await this._saveDraftFromActor(actor, draftId, (currentActor, base) => {
      this._overlayItemsOntoDraft(currentActor, base);
    }, 'salvar os itens de', () => this._ensureImages(actor), 'items');
  }
}
