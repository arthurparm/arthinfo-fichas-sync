import { MODULE_ID, readFlag } from './module-id.js';
// Rolagem feita na ficha (POST /api/drafts/:id/rolls) chega aqui via SSE
// `event: roll`. O dado já foi sorteado no servidor — o Foundry só publica
// o resultado no chat, sem re-rolar.

const KIND_LABEL = {
  skill: 'Perícia',
  save: 'Resistência',
  attack: 'Ataque',
  ability: 'Atributo',
  tool: 'Ferramenta',
  initiative: 'Iniciativa',
  'hit-die': 'Dado de vida',
  damage: 'Dano',
  heal: 'Cura',
  duality: 'Dados de Dualidade',
};

// O flavor e o content do ChatMessage são renderizados como HTML, e o label da
// rolagem vem da ficha (editável pelo jogador no site): sem escape, um nome de
// item com <img onerror=...> executaria no chat do mestre.
export function escapeChatHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]
  ));
}

export function flavorFor(roll) {
  const kind = KIND_LABEL[roll?.kind] ?? 'Rolagem';
  const label = typeof roll?.label === 'string' ? roll.label.trim() : '';
  if (!label || label === kind) return kind;
  return `${kind} — ${label}`;
}

export function formulaFor(roll) {
  if (typeof roll?.formula === 'string' && roll.formula) return roll.formula;
  const count = Math.max(1, Number(roll?.diceCount) || 1);
  const dieSize = Number(roll?.dieSize) || 20;
  const dice = `${count}d${dieSize}`;
  const modifier = Number(roll?.modifier) || 0;
  if (modifier === 0) return dice;
  return `${dice} ${modifier > 0 ? '+' : '-'} ${Math.abs(modifier)}`;
}

export function facesFrom(roll) {
  if (Array.isArray(roll?.dice) && roll.dice.length > 0) {
    return roll.dice.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0);
  }
  const count = Number(roll?.diceCount) || 1;
  if (count === 1 && Number.isInteger(roll?.rawRoll) && roll.rawRoll > 0) {
    return [roll.rawRoll];
  }
  return [];
}

function alreadyPosted(rollId) {
  const messages = game.messages?.contents ?? [];
  return messages.some((message) => readFlag(message, 'rollId') === rollId);
}

function buildEvaluatedRoll(roll) {
  // Com fórmula própria os dados podem ter tamanhos diferentes: vai como texto.
  if (roll?.formula) return null;
  const faces = facesFrom(roll);
  if (faces.length === 0 || typeof Roll !== 'function' || typeof Roll.fromTerms !== 'function') {
    return null;
  }

  const Die = foundry?.dice?.terms?.Die;
  const OperatorTerm = foundry?.dice?.terms?.OperatorTerm;
  const NumericTerm = foundry?.dice?.terms?.NumericTerm;
  if (!Die) return null;

  const dieSize = Number(roll.dieSize) || 20;
  const die = new Die({
    number: faces.length,
    faces: dieSize,
    results: faces.map((result) => ({ result, active: true })),
  });
  if ('_evaluated' in die) die._evaluated = true;

  const terms = [die];
  const modifier = Number(roll.modifier) || 0;
  if (modifier !== 0 && OperatorTerm && NumericTerm) {
    const operator = new OperatorTerm({ operator: modifier > 0 ? '+' : '-' });
    const numeric = new NumericTerm({ number: Math.abs(modifier) });
    if ('_evaluated' in operator) operator._evaluated = true;
    if ('_evaluated' in numeric) numeric._evaluated = true;
    terms.push(operator, numeric);
  }

  const foundryRoll = Roll.fromTerms(terms);
  foundryRoll._evaluated = true;
  foundryRoll._total = roll.total;
  return foundryRoll;
}

// Rolagem "só para o mestre": vai como sussurro. Quem publica é o mestre, então os
// donos do Ator entram na lista para o jogador ver a própria rolagem no chat. Se quem
// rolou foi o mestre (gmOnly), o jogador não vê.
export function privateRecipients(actor, gmOnly) {
  return (game.users?.filter((user) => user.isGM || (!gmOnly && actor.testUserPermission(user, 'OWNER'))) ?? []).map((user) => user.id);
}

/** Devolve true se este cliente publicou a mensagem. `detail` entra depois do nome da rolagem e `flags` junto das do módulo. */
export async function postSiteRollToChat(actor, roll, { detail = '', flags = {} } = {}) {
  if (!actor || !roll?.id) return false;
  // game.user?.isGM sozinho deixa CADA GM conectado postar a própria
  // mensagem — com dois Mestres ativos na mesma sessão (ex: "Lucas" e
  // "Gamemaster"), a rolagem aparecia duplicada no chat. activeGM elege um
  // único GM de forma consistente entre todos os clientes conectados.
  if (game.user?.id !== game.users?.activeGM?.id) return false;
  if (alreadyPosted(roll.id)) return false;

  const flavor = escapeChatHtml(detail ? `${flavorFor(roll)}. ${detail}` : flavorFor(roll));
  const messageFlags = { [MODULE_ID]: { rollId: roll.id, kind: roll.kind, ...(roll.gmOnly === true ? { gmOnly: true } : {}), ...flags } };
  const speaker = typeof ChatMessage.getSpeaker === 'function' ? ChatMessage.getSpeaker({ actor }) : { alias: actor.name };

  const audience = roll.private === true ? { whisper: privateRecipients(actor, roll.gmOnly === true) } : {};

  const content = `<div class="dice-roll"><div class="dice-result"><h4 class="dice-total">${escapeChatHtml(Number(roll.total) || 0)}</h4><div class="dice-formula">${escapeChatHtml(formulaFor(roll))}</div></div></div>`;

  try {
    let foundryRoll = null;
    try {
      foundryRoll = buildEvaluatedRoll(roll);
    } catch (error) {
      console.warn('Arthinfo Fichas | não deu pra montar o Roll do Foundry:', error);
    }

    if (foundryRoll && typeof foundryRoll.toMessage === 'function') {
      try {
        await foundryRoll.toMessage(
          { speaker, flavor, flags: messageFlags, ...audience },
          // Sem isto o Foundry aplica o modo do chat do mestre e apaga o sussurro.
          audience.whisper ? { messageMode: 'gm' } : {},
        );
        return true;
      } catch (error) {
        // dnd5e D20Roll/toMessage recusa Die genérico em teste de atributo,
        // perícia, save e ataque — sem este fallback a rolagem some do chat.
        console.warn('Arthinfo Fichas | toMessage falhou, publicando HTML no chat:', error);
      }
    }

    await ChatMessage.create({ speaker, flavor, flags: messageFlags, content, ...audience });
    return true;
  } catch (error) {
    console.error('Arthinfo Fichas | Falha ao publicar rolagem no chat:', error);
    return false;
  }
}
