// Movimento de morte pela ficha do site (FDD-172). A regra inteira (dado, cicatriz,
// condição, cartão no chat) é da janela do próprio sistema: aqui só se escolhe o
// movimento por ela, sem abrir nada na tela do mestre.
import { MODULE_ID, readFlag } from '../../module-id.js';
import { plainText } from './sheet-mapper.js';

const CARD_MS = 5_000;
/** Pontos que "Arriscar Tudo" deixou para dividir entre PV e Fadiga, guardados no Ator. */
const SPLIT = 'riskItAll';

const deathMoves = () => CONFIG.DH?.GENERAL?.deathMoves ?? {};
const splitOf = (actor) => Math.max(0, Math.trunc(Number(readFlag(actor, SPLIT)) || 0));

/** Os movimentos, só enquanto o sistema diz que é hora de escolher um. */
export function readDeath(actor, imgOf) {
  if (!actor.system.deathMoveViable) return undefined;
  const split = splitOf(actor);
  return {
    ...(split ? { split } : {}),
    moves: Object.values(deathMoves()).map(({ id, name, img, description }) => ({
      id, name: game.i18n.localize(name), img: imgOf(img), text: plainText(game.i18n.localize(description)),
    })),
  };
}

export const deathImagePaths = () => Object.values(deathMoves()).map(({ img }) => img).filter(Boolean);

/** O mestre pode dividir pelo botão do Foundry: recuperado o PV, não sobra nada a dividir. */
export async function forgetSplit(actor) {
  if (splitOf(actor) && !actor.system.deathMoveViable) await actor.setFlag(MODULE_ID, SPLIT, 0);
}

async function splitPoints(actor, { hitPoints, stress, deathId }) {
  const marks = actor.system.resources;
  const total = Math.min(splitOf(actor), marks.hitPoints.value + marks.stress.value);
  const valid = total > 0 && hitPoints + stress === total && hitPoints <= marks.hitPoints.value && stress <= marks.stress.value;
  if (!valid) return;
  await actor.update({
    'system.resources.hitPoints.value': marks.hitPoints.value - hitPoints,
    'system.resources.stress.value': marks.stress.value - stress,
    [`flags.${MODULE_ID}.${SPLIT}`]: 0,
  });
  const parts = [hitPoints && `${hitPoints} PV`, stress && `${stress} de Fadiga`].filter(Boolean);
  await ChatMessage.create({
    speaker: ChatMessage.getSpeaker({ actor }),
    flavor: game.i18n.localize(deathMoves().riskItAll.name),
    content: `Recuperou ${parts.join(' e ')}.`,
    flags: { [MODULE_ID]: { deathId } },
  });
}

/**
 * O Daggerheart 2.13.6 rola "Arriscar Tudo" numa cópia do pedido e depois procura o
 * resultado no original, vazio: dá erro e nada se aplica. Aqui o original recebe o
 * resultado, só enquanto o movimento roda e só se ele vier vazio.
 */
function returnRollResult(actor) {
  const { diceRoll } = actor;
  actor.diceRoll = async function rollAndReturn(config, ...rest) {
    const result = await diceRoll.call(this, config, ...rest);
    if (result && result !== config && !config.evaluated) {
      config.evaluated = result.evaluated;
      config.resourceUpdates = result.resourceUpdates;
    }
    return result;
  };
  return () => { delete actor.diceRoll; };
}

async function takeMove(actor, { move, deathId }) {
  const DeathMove = game.system.api?.applications?.dialogs?.DeathMove;
  if (!DeathMove) throw new Error('Esta versão do Daggerheart não tem a janela de movimento de morte que o módulo conhece.');
  const dialog = new DeathMove(actor);
  dialog.selectedMove = deathMoves()[move];

  // Os dados já foram pedidos na ficha: a janela de rolagem não abre para o mestre.
  // O sistema perde o Ator em "Evitar a Morte", então quem identifica a rolagem é o título.
  const title = game.i18n.localize(dialog.selectedMove.name);
  const preRoll = Hooks.on('daggerheart.preRoll', (config) => {
    if (config.title !== title) return;
    Hooks.off('daggerheart.preRoll', preRoll);
    config.dialog = { ...config.dialog, configure: false };
    config.source = { ...config.source, actor: actor.uuid };
  });
  // O sistema não espera o cartão, nem diz nele de quem é.
  let created;
  const card = new Promise((resolve) => { created = resolve; });
  const preCreate = Hooks.on('preCreateChatMessage', (message, data) => {
    if (data.system?.title === title) message.updateSource({ speaker: ChatMessage.getSpeaker({ actor }) });
    if (!String(data.content ?? '').includes('death-move')) return;
    Hooks.off('preCreateChatMessage', preCreate);
    message.updateSource({ speaker: ChatMessage.getSpeaker({ actor }), flags: { [MODULE_ID]: { deathId } } });
    created();
  });
  // O sistema espera o dado 3D parar, e com o Foundry em outra aba ele nem começa.
  const animation = Hooks.on('diceSoNiceMessagePreProcess', (_id, decision) => {
    if (document.hidden) decision.willTrigger3DRoll = false;
  });
  const restore = returnRollResult(actor);
  try {
    await DeathMove.DEFAULT_OPTIONS.actions.takeMove.call(dialog);
    await Promise.race([card, new Promise((resolve) => setTimeout(resolve, CARD_MS))]);
  } finally {
    restore();
    Hooks.off('daggerheart.preRoll', preRoll);
    Hooks.off('preCreateChatMessage', preCreate);
    Hooks.off('diceSoNiceMessagePreProcess', animation);
  }
  if (dialog.showRiskItAllButton && dialog.riskItAllHope > 0) await actor.setFlag(MODULE_ID, SPLIT, dialog.riskItAllHope);
}

// Um por vez: dois pedidos seguidos não rolam a morte duas vezes.
let queue = Promise.resolve();

export function applyDeathMove(actor, command) {
  const run = queue.then(async () => {
    if (game.user?.id !== game.users?.activeGM?.id || !actor.system.deathMoveViable) return;
    if ((game.messages?.contents ?? []).some((message) => readFlag(message, 'deathId') === command.deathId)) return;
    if (command.move === 'split') await splitPoints(actor, command);
    else if (Object.hasOwn(deathMoves(), command.move) && !splitOf(actor)) await takeMove(actor, command);
  });
  queue = run.catch(() => {});
  return run;
}
