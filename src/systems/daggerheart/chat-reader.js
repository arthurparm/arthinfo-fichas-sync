// Mensagem do chat do Daggerheart -> o que a ficha mostra (FDD-172). Só texto e
// números: o HTML do Foundry nunca vai para o site.
import { readFlag } from '../../module-id.js';
import { plainText } from './sheet-mapper.js';

// O que o Foundry esconde de alguém ou não faz sentido fora dele. Dificuldade e
// acerto do alvo também não são lidos: dependem de quem olha.
const HIDDEN = 'section.secret:not(.revealed), [data-visibility], [data-perm-hidden], [hidden], script, style, button, .ability-card-footer';

const parse = (html) => {
  const body = new DOMParser().parseFromString(String(html ?? ''), 'text/html').body;
  for (const node of body.querySelectorAll(HIDDEN)) node.remove();
  return body;
};
const visibleText = (html) => (html ? plainText(parse(html).innerHTML) : '');
// O sistema marca os dados como 1d12h (Esperança) e 1d12f (Medo).
const formulaOf = (roll) => String(roll.formula ?? '').replace(/(\d*d\d+)[hf]\b/g, '$1');
const localize = (key) => (key ? game.i18n.localize(key) : '');

function mainRoll(roll) {
  const entry = { total: roll.total, formula: formulaOf(roll) };
  const hope = roll.dHope?.total;
  const fear = roll.dFear?.total;
  if (Number.isFinite(hope) && Number.isFinite(fear)) Object.assign(entry, { hope, fear });
  if (roll.isCritical) entry.outcome = 'critical';
  // Teste de reação não gera Esperança nem Medo.
  else if (roll.options?.actionType !== 'reaction' && roll.withHope) entry.outcome = 'hope';
  else if (roll.options?.actionType !== 'reaction' && roll.withFear) entry.outcome = 'fear';
  return entry;
}

function damageRolls({ damage, hasHealing }) {
  const rolls = [];
  if (damage?.main) {
    const types = [...(damage.main.options?.damageTypes ?? [])]
      .map((type) => localize(CONFIG.DH?.GENERAL?.damageTypes?.[type]?.label).toLowerCase())
      .filter(Boolean);
    rolls.push({ total: damage.main.total, formula: formulaOf(damage.main), label: ['Dano', ...types].join(' ') });
  }
  for (const [key, roll] of Object.entries(damage?.resources ?? {})) {
    if (!roll || !Number.isFinite(roll.total)) continue;
    const name = localize(CONFIG.DH?.GENERAL?.healingTypes?.[key]?.label);
    rolls.push({ total: roll.total, formula: formulaOf(roll), label: hasHealing ? `Recupera ${name}` : name });
  }
  return rolls;
}

/** Rolagem feita na ficha: o módulo publicou com os dados do servidor nas flags. */
function siteRoll(message) {
  const [hope, fear] = readFlag(message, 'dice') ?? [];
  const body = parse(message.content);
  const total = message.rolls[0]?.total ?? Number(body.querySelector('.dice-total')?.textContent);
  const formula = message.rolls[0]?.formula ?? body.querySelector('.dice-formula')?.textContent ?? '';
  const roll = { total, formula };
  const label = readFlag(message, 'label');
  if (readFlag(message, 'kind') !== 'duality' || !Number.isFinite(hope) || !label) {
    return { title: visibleText(message.flavor), text: '', rolls: [roll] };
  }
  const reaction = readFlag(message, 'reaction') === true;
  const outcome = hope === fear ? 'critical' : reaction ? null : hope > fear ? 'hope' : 'fear';
  return { title: label, text: '', rolls: [{ ...roll, hope, fear, ...(outcome ? { outcome } : {}) }] };
}

export function readDaggerheartMessage(message) {
  const { system } = message;
  const speaker = game.actors.get(message.speaker?.actor)?.img;
  if (readFlag(message, 'rollId')) return { ...siteRoll(message), img: speaker };

  if (message.type === 'abilityUse') {
    const title = parse(message.content).querySelector('.title')?.textContent?.trim();
    return {
      title: title || system.name || '',
      text: visibleText(system.description),
      rolls: [],
      img: system.img || speaker,
    };
  }
  if (['dualityRoll', 'adversaryRoll', 'fateRoll', 'damageRoll'].includes(message.type)) {
    const roll = message.type === 'damageRoll' ? null : message.rolls[0];
    return {
      title: visibleText(system.title || message.title),
      text: visibleText(system.actionDescription),
      rolls: [...(roll ? [mainRoll(roll)] : []), ...damageRolls(system)],
      img: speaker,
    };
  }
  const rolls = message.rolls.map((roll) => ({ total: roll.total, formula: formulaOf(roll) }));
  // Com rolagem, o conteúdo é só o total repetido.
  const text = rolls.length && /^\s*-?\d+\s*$/.test(message.content ?? '') ? '' : visibleText(message.content);
  const title = visibleText(message.flavor);
  return title || text || rolls.length ? { title, text, rolls, img: speaker } : null;
}
