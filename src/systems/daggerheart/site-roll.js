// Rolagem do site no chat do Foundry (FDD-172). Sai como rolagem comum, não como a
// rolagem de dualidade do sistema: quem soma Esperança e limpa Fadiga é a ficha do
// site, e a do sistema faria isso de novo.
import { postSiteRollToChat } from '../../chat-roll.js';

function outcome([hope, fear] = []) {
  if (hope === fear) return 'crítico';
  return hope > fear ? 'com Esperança' : 'com Medo';
}

function automatesFear() {
  try {
    return game.settings.get('daggerheart', 'Automation')?.hopeFear?.gm === true;
  } catch {
    return false;
  }
}

// O Medo é da mesa, não da ficha. Segue a opção de automação do mundo.
async function changeFear(amount) {
  if (!automatesFear() || typeof ui.resources?.updateFear !== 'function') return;
  const max = Number(game.system?.settings?.homebrew?.maxFear) || 12;
  const current = Number(game.settings.get('daggerheart', 'ResourcesFear')) || 0;
  await ui.resources.updateFear(Math.max(0, Math.min(max, current + amount)));
}

/** O que o chat da ficha precisa saber, gravado na hora: a arma pode ser vendida depois. */
function sourceFlags(actor, { source }) {
  if (!source) return {};
  if (source.action !== 'attack' && source.action !== 'damage') return { source };
  const item = actor.items?.get?.(source.id);
  const attack = item?.system?.attack ?? (source.id === 'unarmed' ? actor.system?.attack : null);
  const itemImg = item?.img ?? attack?.img;
  return {
    source,
    ...(itemImg ? { itemImg } : {}),
    ...(source.action === 'damage' ? { damageTypes: [...(attack?.damage?.main?.type ?? [])] } : {}),
  };
}

export async function postDaggerheartRoll(actor, roll) {
  const duality = roll?.kind === 'duality' && Array.isArray(roll.dice);
  const detail = duality
    ? [
        `Esperança ${roll.dice[0]}, Medo ${roll.dice[1]}`,
        ...(roll.reaction && roll.dice[0] !== roll.dice[1] ? [] : [`: ${outcome(roll.dice)}`]),
        ...(roll.flipOf ? [' (trocada)'] : []),
        ...(roll.note ? [`. Inclui ${roll.note}`] : []),
      ].join('')
    : '';
  // O chat da ficha monta a rolagem por estas flags, sem ler o texto da mensagem.
  const flags = {
    ...sourceFlags(actor, roll),
    ...(duality ? { dice: roll.dice.slice(0, 2), label: roll.label, reaction: roll.reaction === true } : {}),
    ...(roll.note ? { note: roll.note } : {}),
    ...(roll.flipOf ? { flipOf: roll.flipOf } : {}),
  };
  const posted = await postSiteRollToChat(actor, roll, { detail, flags });
  // Teste de reação não gera Medo.
  if (!posted || !duality || roll.reaction) return;
  try {
    if (roll.flipOf) await changeFear(-1);
    else if (roll.dice[1] > roll.dice[0]) await changeFear(1);
  } catch (error) {
    console.warn('Arthinfo Fichas | Não foi possível atualizar o Medo do mestre:', error);
  }
}
