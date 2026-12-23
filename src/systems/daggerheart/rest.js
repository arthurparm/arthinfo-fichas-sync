// Descanso da ficha do site (FDD-172). O mundo diz quantos movimentos cabem, quais
// são e quanto cada um recupera; quem renova usos, recursos e efeitos é a própria
// janela de descanso do sistema, sem copiar a regra dela aqui.
import { privateRecipients } from '../../chat-roll.js';
import { MODULE_ID } from '../../module-id.js';
import { MARKS, plainText, resolvedFormula } from './sheet-mapper.js';

const KINDS = { short: 'shortRest', long: 'longRest' };
const list = (collection) => (typeof collection?.values === 'function' ? [...collection.values()] : Object.values(collection ?? {}));
const worldRest = () => game.system?.settings?.homebrew?.restMoves;

/** O mundo guarda o nome no idioma de quando foi criado: em inglês ou no atual, ainda é o padrão. */
function isDefaultText(value, path) {
  const key = `DAGGERHEART.APPLICATIONS.Downtime.${path}`;
  const english = key.split('.').reduce((node, part) => node?.[part], game.i18n._fallback);
  return value === game.i18n.localize(key) || value === english;
}

// A mesma conta que o servidor aceita (parseFormula em roll-rules.js da API): dados e números.
const SUMMABLE = /^[+-]?(\d*d\d+|\d+)([+-](\d*d\d+|\d+))*$/i;

/** O que a ação recupera. null: tem custo, uso, efeito, teste ou outra conta, e quem resolve é o Foundry. */
function healsOf(action, rollData) {
  const resources = list(action.damage?.resources);
  const needsFoundry = list(action.cost).length || list(action.effects).length || action.uses?.max || action.roll?.type;
  if (action.type !== 'healing' || !resources.length || needsFoundry) return null;
  const heals = resources.map((entry) => ({
    resource: entry.applyTo,
    ...(entry.fullRestore ? { full: true } : { formula: resolvedFormula(entry.value, rollData) }),
  }));
  const known = resources.every((entry) => !entry.resultBased) && heals.every(({ resource, full, formula }) => MARKS.includes(resource) && (full || SUMMABLE.test(formula.replace(/\s+/g, ''))));
  return known ? heals : null;
}

function rowsOf(kind, moves, rollData, imgOf) {
  return Object.entries(moves ?? {}).flatMap(([key, move]) => {
    const actions = list(move.actions);
    const several = actions.length > 1;
    return (actions.length ? actions : [null]).map((action, index) => {
      const name = (several && action.name) || move.name;
      const standard = [key, ...(key === 'prepare' && index ? ['prepareWithFriends'] : [])].at(-1);
      const heals = action && !list(move.effects).length ? healsOf(action, rollData) : null;
      return {
        id: `${kind}.${key}.${action?._id ?? action?.id ?? ''}`,
        ...(isDefaultText(name, `${KINDS[kind]}.${standard}.name`)
          ? { key: standard }
          : { name: game.i18n.localize(name), img: imgOf(move.img), text: plainText(move.description) }),
        ...(heals ? { heals } : {}),
      };
    });
  });
}

export function readRest(actor, imgOf) {
  const world = worldRest();
  if (!world) return undefined;
  const rollData = actor.getRollData?.() ?? {};
  const bonuses = actor.system.bonuses?.rest;
  const choices = (kind, category) =>
    Math.max(0, (kind === category ? Number(world[KINDS[kind]]?.nrChoices) || 0 : 0) + (Number(bonuses?.[KINDS[kind]]?.[`${category}Moves`]) || 0));
  return {
    choices: {
      short: { short: choices('short', 'short'), long: choices('short', 'long') },
      long: { short: choices('long', 'short'), long: choices('long', 'long') },
    },
    moves: Object.fromEntries(Object.keys(KINDS).map((kind) => [kind, rowsOf(kind, world[KINDS[kind]]?.moves, rollData, imgOf)])),
  };
}

export const restImagePaths = () =>
  Object.values(KINDS).flatMap((kind) => Object.values(worldRest()?.[kind]?.moves ?? {}).map((move) => move.img)).filter(Boolean);

/**
 * O descanso já foi escolhido e somado na ficha. Aqui o sistema publica o cartão
 * dele e renova o que este descanso renova. Movimento que a ficha não resolve vai
 * com o botão dele, para alguém concluir no Foundry.
 */
export async function applyDaggerheartRest(actor, { type, moves = [], restId, private: hidden, gmOnly }) {
  if (game.user?.id !== game.users?.activeGM?.id || !KINDS[type]) return;
  const Downtime = game.system.api?.applications?.dialogs?.Downtime;
  if (!Downtime) throw new Error('Esta versão do Daggerheart não tem a janela de descanso que o módulo conhece.');
  const downtime = new Downtime(actor, type === 'short');
  const rows = Object.values(readRest(actor, (path) => path)?.moves ?? {}).flat();
  const taken = { shortRest: {}, longRest: {} };
  for (const id of moves) {
    const row = rows.find((entry) => entry.id === id);
    if (!row) continue;
    const [kind, key] = id.split('.');
    const move = worldRest()[KINDS[kind]].moves[key];
    // Uma linha por escolha: "Preparar-se" e "em grupo" são o mesmo movimento no mundo.
    const localized = (field) => game.i18n.localize(`DAGGERHEART.APPLICATIONS.Downtime.${KINDS[kind]}.${row.key}.${field}`);
    const chosen = (taken[KINDS[kind]][id] ??= {
      name: row.key ? localized('name') : row.name,
      // O mestre pode mudar só o texto, e aí vale o dele.
      description: row.key && (row.key !== key || isDefaultText(move.description, `${KINDS[kind]}.${key}.description`)) ? localized('description') : move.description,
      img: move.img, icon: move.icon, effects: move.effects, selected: 0,
      actions: row.heals ? [] : list(move.actions).filter((action) => id.endsWith(`.${action._id ?? action.id}`)),
    });
    chosen.selected += 1;
  }
  downtime.moveData = { shortRest: { moves: taken.shortRest }, longRest: { moves: taken.longRest } };
  // Sem movimentos a esperar: o sistema fecha o descanso e renova.
  downtime.nrChoices = { shortRest: { taken: 0, max: 0 }, longRest: { taken: 0, max: 0 } };

  const hook = Hooks.on('preCreateChatMessage', (message, data) => {
    if (data.system?.actor !== actor.uuid || !Array.isArray(data.system?.moves)) return;
    Hooks.off('preCreateChatMessage', hook);
    message.updateSource({
      speaker: ChatMessage.getSpeaker({ actor }),
      ...(hidden ? { whisper: privateRecipients(actor, gmOnly === true) } : {}),
      flags: { [MODULE_ID]: { restId, ...(gmOnly ? { gmOnly: true } : {}) } },
    });
  });
  try {
    await Downtime.DEFAULT_OPTIONS.actions.takeDowntime.call(downtime);
  } catch (error) {
    Hooks.off('preCreateChatMessage', hook);
    throw error;
  }
}
