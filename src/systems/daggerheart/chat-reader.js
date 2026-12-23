// Mensagem do chat do Daggerheart -> o que a ficha mostra (FDD-172). Só texto e
// números: o HTML do Foundry nunca vai para o site. `kind` diz o que a mensagem é,
// pelo tipo e pelos dados dela, nunca pelo que está escrito.
import { readFlag } from '../../module-id.js';
import { cardTypeLabel, domainImage, domainLabel, plainText } from './sheet-mapper.js';

// O que o Foundry esconde de alguém ou não faz sentido fora dele. Dificuldade e
// acerto do alvo também não são lidos: dependem de quem olha.
const HIDDEN = 'section.secret:not(.revealed), [data-visibility], [data-perm-hidden], [hidden], script, style, button, .ability-card-footer';
const ROLL_TYPES = ['dualityRoll', 'adversaryRoll', 'fateRoll', 'damageRoll'];
const SITE_KINDS = { trait: 'check', attack: 'attack', damage: 'damage', item: 'recover', rest: 'rest' };

const parse = (html) => {
  const body = new DOMParser().parseFromString(String(html ?? ''), 'text/html').body;
  for (const node of body.querySelectorAll(HIDDEN)) node.remove();
  return body;
};
const visibleText = (html) => (html ? plainText(parse(html).innerHTML) : '');
const textOf = (node) => (node?.textContent ?? '').replace(/\s+/g, ' ').trim();
const textsOf = (body, selector) => [...body.querySelectorAll(selector)].map(textOf).filter(Boolean);
// O sistema marca os dados como 1d12h (Esperança) e 1d12f (Medo).
const formulaOf = (roll) => String(roll.formula ?? '').replace(/(\d*d\d+)[hf]\b/g, '$1');
const localize = (key) => (key ? game.i18n.localize(key) : '');
const resourceLabel = (key) => localize(CONFIG.DH?.GENERAL?.healingTypes?.[key]?.label) || key;
const damageLabel = (types) =>
  [...(types ?? [])].map((type) => localize(CONFIG.DH?.GENERAL?.damageTypes?.[type]?.label).toLowerCase()).filter(Boolean).join(' e ');
const defined = (object) => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined && value !== '' && value !== null));

function fromUuid(uuid) {
  try {
    return uuid ? foundry.utils.fromUuidSync(uuid) : null;
  } catch {
    return null;
  }
}

function mainRoll(roll, type) {
  const entry = { total: roll.total, formula: formulaOf(roll) };
  if (type === 'fateRoll') {
    // Um dado só: dHope e dFear apontam para ele.
    return { ...entry, [roll.withFear ? 'fear' : 'hope']: roll.dHope?.total ?? roll.total };
  }
  const hope = roll.dHope?.total;
  const fear = roll.dFear?.total;
  if (Number.isFinite(hope) && Number.isFinite(fear)) Object.assign(entry, { hope, fear });
  if (roll.isCritical) entry.outcome = 'critical';
  // Teste de reação não gera Esperança nem Medo.
  else if (roll.options?.actionType !== 'reaction' && roll.withHope) entry.outcome = 'hope';
  else if (roll.options?.actionType !== 'reaction' && roll.withFear) entry.outcome = 'fear';
  return entry;
}

/** Vantagem é um dado à parte só na dualidade; no d20 o próprio dado é repetido. */
function advantageNote(message, roll) {
  if (message.type !== 'dualityRoll') return '';
  if (Number.isFinite(roll.dAdvantage?.total)) return `vantagem +${roll.dAdvantage.total}`;
  return Number.isFinite(roll.dDisadvantage?.total) ? `desvantagem -${roll.dDisadvantage.total}` : '';
}

function damageRolls({ damage, hasHealing }) {
  const rolls = [];
  const { main, resources } = damage ?? {};
  if (main && Number.isFinite(main.total)) {
    rolls.push({ role: 'damage', total: main.total, formula: formulaOf(main), label: damageLabel(main.options?.damageTypes) });
  }
  for (const [key, roll] of Object.entries(resources ?? {})) {
    if (!roll || !Number.isFinite(roll.total)) continue;
    rolls.push({
      role: 'resource', total: roll.total, formula: formulaOf(roll), label: resourceLabel(key), resource: key, ...(hasHealing ? { recovers: true } : {}),
    });
  }
  return rolls;
}

/** A imagem do que foi usado: o item, ou o ataque que o Ator tem sem item. */
function usedImage({ source, action }) {
  const actor = fromUuid(source?.actor);
  const base = actor?.system?.attack;
  return actor?.items?.get?.(source?.item)?.img ?? (base && base.id === source?.action ? base.img : null) ?? action?.img ?? undefined;
}

function nativeRoll(message) {
  const { system, type } = message;
  const roll = type === 'damageRoll' ? null : message.rolls[0];
  const options = roll?.options ?? {};
  const rolls = [...(roll ? [mainRoll(roll, type)] : []), ...damageRolls(system)];
  const kind = type === 'fateRoll' ? 'fate'
    : !roll ? (system.hasHealing ? 'recover' : 'damage')
      : system.hasDamage || options.roll?.type === 'attack' ? 'attack' : 'check';
  // "Teste de Agilidade" vira "Agilidade": a forma do card já diz que é teste.
  const trait = kind === 'check' && !system.source?.item && !system.source?.action
    ? localize(CONFIG.DH?.ACTOR?.abilities?.[options.roll?.trait]?.label) : '';
  return defined({
    kind,
    title: trait || visibleText(system.title || message.title),
    text: visibleText(system.actionDescription),
    rolls,
    reaction: options.actionType === 'reaction' || undefined,
    note: roll ? advantageNote(message, roll) : '',
    itemImg: usedImage(system),
  });
}

function abilityUse(message) {
  const { system } = message;
  const body = parse(message.content);
  const item = fromUuid(system.origin);
  const card = item?.type === 'domainCard' ? item.system : null;
  return defined({
    kind: 'ability',
    title: textOf(body.querySelector('.title')) || item?.name || system.name || '',
    subtitle: card
      ? [domainLabel(card.domain), cardTypeLabel(card.type).toLowerCase()].filter(Boolean).join(', ')
      : textsOf(body, '.tag').filter((tag) => !tag.includes(':')).join(', '),
    text: visibleText(system.description),
    rolls: [],
    itemImg: system.img || item?.img,
    domain: card ? defined({ id: card.domain, img: domainImage(card.domain) }) : undefined,
  });
}

// Token que o mestre escondeu não ganha nome na ficha.
function targetName(id, name) {
  const hidden = id && [...(game.scenes ?? [])].some((scene) => scene.tokens?.get?.(id)?.hidden);
  return hidden || !name ? 'Alvo' : name;
}

/** Resumo do que mudou nos alvos: dano, cura ou efeito. */
function appliedSummary(message) {
  const updates = message.flags?.daggerheart?.resourcesUpdates;
  if (Array.isArray(updates)) {
    // O mestre desfez no Foundry: não vale mais.
    const valid = updates.filter(({ token }) => !token?.reverted);
    if (updates.length && !valid.length) return { kind: 'applied', title: 'Desfeito pelo mestre', text: '', rolls: [], changes: [] };
    const changes = valid.flatMap(({ token, updates: list }) =>
      (Array.isArray(list) ? list : [])
        .filter((update) => !update.itemId && Number.isFinite(update.value) && update.value !== 0)
        .map(({ key, value }) => ({ target: targetName(token?.id, token?.name), resource: key, label: resourceLabel(key), amount: value })));
    if (changes.length) return { kind: 'applied', title: '', text: '', rolls: [], changes };
  }
  const body = parse(message.content);
  const effects = textsOf(body, '.effect-target-container .title');
  if (!effects.length) return null;
  const targets = [...body.querySelectorAll('.token-target-container')]
    .map((node) => targetName(node.dataset.token, textOf(node.querySelector('.title'))));
  return { kind: 'effect', title: '', text: '', rolls: [], effects, targets };
}

/** Cartões que o sistema publica como mensagem comum: a marca é a classe do modelo dele. */
const deathImage = (title) =>
  Object.values(CONFIG.DH?.GENERAL?.deathMoves ?? {}).find(({ name }) => game.i18n.localize(name) === title)?.img;

function systemCard(message) {
  // Pedido pela ficha: o id é como ela sabe que a resposta chegou.
  const deathId = readFlag(message, 'deathId');
  const body = parse(message.content);
  if (body.querySelector('.death-move')) {
    return {
      kind: 'death', itemImg: deathImage(textOf(body.querySelector('.title'))), title: textOf(body.querySelector('.title')), text: plainText(body.querySelector('.result')?.innerHTML), rolls: [],
      ...(deathId ? { rollId: deathId } : {}),
    };
  }
  if (deathId) return { kind: 'death', itemImg: deathImage(visibleText(message.flavor)), title: visibleText(message.flavor), text: visibleText(message.content), rolls: [], rollId: deathId };
  const moves = textsOf(body, '.downtime-move .title');
  if (!moves.length) return null;
  const rollId = readFlag(message, 'restId') || undefined;
  return defined({ kind: 'downtime', title: visibleText(message.title) || 'Descanso', text: '', rolls: [], moves, rollId });
}

// ---- Rolagem feita na ficha: o módulo publicou com os dados do servidor nas flags. ----

const REST_RESOURCES = {
  'Descanso, curar ferimentos': 'hitPoints',
  'Descanso, limpar Fadiga': 'stress',
  'Descanso, consertar armadura': 'armor',
};

/** As publicadas antes de a origem ir nas flags: o texto é do próprio módulo, em formato fixo. */
function olderSiteRoll(message, roll) {
  const text = visibleText(message.flavor).replace(/^(Dados de Dualidade|Dano|Cura) — /, '');
  const kind = readFlag(message, 'kind');
  if (kind === 'duality') {
    const [, name, dice] = /^(.*?)(\. Esperança \d+, Medo \d+.*)?$/s.exec(text);
    const [, hope, fear] = /Esperança (\d+), Medo (\d+)/.exec(dice ?? '') ?? [];
    const reaction = name.endsWith(', reação');
    return {
      kind: 'check',
      title: name.replace(/, reação$/, ''),
      ...(reaction ? { reaction } : {}),
      note: [/\(trocada\)/.test(dice) ? 'dados trocados' : '', /Inclui (.+)$/.exec(dice ?? '')?.[1]].filter(Boolean).join(', '),
      rolls: [{ ...roll, ...dualityDice(Number(hope), Number(fear), reaction) }],
    };
  }
  if (kind === 'heal') {
    const resource = REST_RESOURCES[text];
    return {
      kind: resource ? 'rest' : 'recover',
      title: resource ? 'Descanso' : text,
      rolls: [{ ...roll, role: 'resource', recovers: true, ...(resource ? { resource, label: resourceLabel(resource) } : {}) }],
    };
  }
  return { kind: 'damage', title: text, rolls: [{ ...roll, role: 'damage' }] };
}

function dualityDice(hope, fear, reaction, critical = false) {
  if (!Number.isFinite(hope) || !Number.isFinite(fear)) return {};
  const outcome = critical || hope === fear ? 'critical' : reaction ? null : hope > fear ? 'hope' : 'fear';
  return { hope, fear, ...(outcome ? { outcome } : {}) };
}

function siteRoll(message) {
  const body = parse(message.content);
  const total = message.rolls[0]?.total ?? Number(body.querySelector('.dice-total')?.textContent);
  const formula = message.rolls[0]?.formula ?? body.querySelector('.dice-formula')?.textContent ?? '';
  const roll = { total, formula };
  const ids = { rollId: readFlag(message, 'rollId'), flipOf: readFlag(message, 'flipOf') };
  const source = readFlag(message, 'source');
  const kind = SITE_KINDS[source?.action];
  if (!kind) return defined({ text: '', ...olderSiteRoll(message, roll), ...ids });

  const [hope, fear] = readFlag(message, 'dice') ?? [];
  const reaction = readFlag(message, 'reaction') === true;
  if (kind === 'damage') Object.assign(roll, { role: 'damage', label: damageLabel(readFlag(message, 'damageTypes')) });
  else if (kind === 'rest' || kind === 'recover') {
    Object.assign(roll, { role: 'resource', recovers: true }, source.recovers ? { resource: source.recovers, label: resourceLabel(source.recovers) } : {});
  } else Object.assign(roll, dualityDice(hope, fear, reaction, readFlag(message, 'critical') === true));
  return defined({
    ...ids,
    kind,
    title: source.name,
    text: '',
    rolls: [roll],
    reaction: reaction || undefined,
    note: readFlag(message, 'note'),
    sourceId: source.id,
    parentRollId: source.parentRollId,
    itemImg: readFlag(message, 'itemImg'),
  });
}

/** O que alguém escreveu: fala de personagem ou a voz do mestre. null quando é cartão de outro módulo. */
function writtenKind(message) {
  const { IC = 2, EMOTE = 3, OOC = 1 } = globalThis.CONST?.CHAT_MESSAGE_STYLES ?? {};
  if (message.flavor || message.rolls.length) return null;
  if (message.style === IC || message.style === EMOTE) return 'speech';
  const { actor, alias } = message.speaker ?? {};
  const typed = message.style === OOC || (!actor && (!alias || alias === message.author?.name));
  if (!typed) return null;
  return message.author?.isGM && !actor ? 'narration' : 'speech';
}

function plainMessage(message) {
  const rolls = message.rolls.map((roll) => ({ total: roll.total, formula: formulaOf(roll) }));
  // Com rolagem, o conteúdo é só o total repetido.
  const text = rolls.length && /^\s*-?\d+\s*$/.test(message.content ?? '') ? '' : visibleText(message.content);
  const title = visibleText(message.flavor);
  if (!title && !text && !rolls.length) return null;
  const kind = message.flags?.core?.initiativeRoll && rolls.length ? 'initiative' : writtenKind(message);
  return defined({ kind, title, text, rolls });
}

function contentOf(message) {
  if (readFlag(message, 'rollId')) return siteRoll(message);
  if (message.type === 'abilityUse') return abilityUse(message);
  if (ROLL_TYPES.includes(message.type)) return nativeRoll(message);
  if (message.type === 'systemMessage') return appliedSummary(message) ?? plainMessage(message);
  return (message.rolls.length ? null : systemCard(message)) ?? plainMessage(message);
}

export function readDaggerheartMessage(message) {
  const content = contentOf(message);
  if (!content) return null;
  // `img` é sempre quem falou; a imagem do item vai em `itemImg`.
  return { title: '', text: '', rolls: [], ...content, img: game.actors.get(message.speaker?.actor)?.img };
}
