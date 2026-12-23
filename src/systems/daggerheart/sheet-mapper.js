// Ator de Daggerheart -> ficha do site (FDD-171). Só leitura.
//   sheet: o que o Foundry calcula ou nomeia. Só anda Foundry -> site.
//   live:  o que se marca em jogo. Anda nos dois sentidos (apply-draft.js faz a volta).
// PV, Fadiga e armadura contam o que foi MARCADO, não o que resta.
const TRAITS = ['agility', 'strength', 'finesse', 'instinct', 'presence', 'knowledge'];
export const MARKS = ['hitPoints', 'stress', 'hope', 'armor'];
const COST_KEYS = new Set(MARKS);
const GROUPS = ['class', 'subclass', 'ancestry', 'community'];
const INVENTORY_TYPES = new Set(['weapon', 'armor', 'consumable', 'loot']);

const int = (value) => (Number.isFinite(Number(value)) ? Math.trunc(Number(value)) : 0);
const localize = (key) => (key ? game.i18n.localize(key) : '');
const itemsOf = (actor) => [...(actor.items?.contents ?? actor.items ?? [])];
const values = (collection) =>
  typeof collection?.values === 'function' ? [...collection.values()] : Object.values(collection ?? {});

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** HTML do Foundry -> texto simples, com quebra de linha entre parágrafos. */
// Trecho que o mestre escondeu na descrição (só aparece depois de revelado).
const SECRET = /<section\b(?=[^>]*\bclass="[^"]*\bsecret\b)(?![^>]*\brevealed\b)[^>]*>[\s\S]*?<\/section>/gi;

export const secretBlocks = (html) => String(html ?? '').match(SECRET) ?? [];

export function plainText(html) {
  return String(html ?? '')
    .replace(SECRET, '')
    .replace(/@\w+\[[^\]]*\](?:\{([^}]*)\})?/g, (_, label) => label ?? '')
    .replace(/\[\[(?:\/\w+\s+)?([^\]]*)\]\](?:\{([^}]*)\})?/g, (_, inner, label) => label ?? inner)
    .replace(/\s+/g, ' ')
    .replace(/<li[^>]*>/gi, '\n• ')
    .replace(/<br\s*\/?>|<\/(?:p|div|li|ul|ol|h\d|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi, (match, dec, hex, name) => {
      const code = dec ? Number(dec) : hex ? parseInt(hex, 16) : 0;
      if (code) return code <= 0x10ffff ? String.fromCodePoint(code) : '';
      return ENTITIES[name?.toLowerCase()] ?? match;
    })
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

// Muita habilidade não tem o custo cadastrado na ação, só escrito no texto
// ("você pode marcar 2 Pontos de Fadiga", "gastar 1 PF", "gaste uma Esperança").
const TEXT_COST = /(marcar|marque|gastar|gaste)\s+(\d+|uma?|dois|duas|três)\s+(?:pontos?\s+de\s+)?(fadiga|pf|estresse|esperança)/gi;
// "o alvo deve marcar 1 de Fadiga": quem paga é o alvo, não o personagem.
const PAID_BY_OTHER = /\b(?:alvos?|inimig[oa]s?|advers[áa]ri[oa]s?|criaturas?|el[ea]s?)\b[^.,;:!?\n]*$|\b(?:deve|devem|precisa|precisam)\s*$/i;
const PAID_BY_SELF = /\bvocê\b[^.,;:!?\n]*$/i;
const NUMBER_WORDS = { um: 1, uma: 1, dois: 2, duas: 2, três: 3 };

function costFromText(text) {
  const match = [...text.matchAll(TEXT_COST)].find(({ index }) => {
    const before = text.slice(0, index);
    return PAID_BY_SELF.test(before) || !PAID_BY_OTHER.test(before);
  });
  if (!match) return [];
  const amount = NUMBER_WORDS[match[2].toLowerCase()] ?? Number(match[2]);
  return amount > 0 ? [{ key: match[3].toLowerCase() === 'esperança' ? 'hope' : 'stress', value: amount }] : [];
}

function costOf(item, text) {
  for (const action of values(item.system.actions)) {
    const cost = [...(action.cost ?? [])]
      .filter((entry) => COST_KEYS.has(entry.key) && int(entry.value) > 0)
      .map((entry) => ({ key: entry.key, value: int(entry.value) }));
    if (cost.length) return cost;
  }
  return costFromText(text);
}

export function resolvedFormula(value, rollData) {
  const formula = value?.getFormula?.();
  if (!formula) return '';
  return simpleFormula(String(Roll.replaceFormulaData(String(formula), rollData)).trim());
}

const DICE_FREE = /\(([\d\s+\-*/.]+)\)/;

/**
 * O servidor só soma dados e números. O que é conta pronta vira número aqui:
 * "(1 + 2)d8 + 2 * 3" -> "3d8 + 6". O que depender do dado (kh, x) fica como está.
 */
export function simpleFormula(formula) {
  const calc = (text) => {
    try {
      const value = Math.floor(Roll.safeEval(text));
      return Number.isFinite(value) ? String(value) : null;
    } catch {
      return null;
    }
  };
  let text = formula;
  for (let match = DICE_FREE.exec(text); match; match = DICE_FREE.exec(text)) {
    const value = calc(match[1]);
    if (value === null) return formula;
    text = text.replace(match[0], value);
  }
  text = text.replace(/(?<![\w.])\d+(?:\s*[*/]\s*\d+)+(?![\w.])/g, (product) => calc(product) ?? product);
  return text.replace(/\+\s*-/g, '- ').replace(/-\s*-/g, '+ ');
}

/**
 * Bônus que os efeitos ativos dão a esta rolagem, com a condição de cada efeito
 * ("só com esta arma") conferida pelo próprio sistema. É o que a janela do Foundry
 * já traz marcado.
 */
function effectBonuses(actor, action, path) {
  const effects = actor.allApplicableEffects?.({ noTransferArmor: true, noSelfArmor: true }) ?? [];
  const rollData = action.getRollData?.() ?? {};
  const bonuses = [];
  for (const effect of effects) {
    if (effect.disabled || effect.isSuppressed) continue;
    if (effect.system?.testConditionals?.(rollData, { phase: 'roll' }) === false) continue;
    for (const change of effect.system?.changes ?? []) {
      if (!change.key?.includes(path) || !['add', 'subtract'].includes(change.type)) continue;
      const value = String(effect.constructor.getChangeValue?.(actor, change, effect) ?? change.value).trim();
      if (value && value !== '0') bonuses.push(change.type === 'add' ? value : `-${value}`);
    }
  }
  return bonuses;
}

const withBonuses = (formula, bonuses) =>
  formula && simpleFormula([formula, ...bonuses].join(' + '));

function attackEntry(actor, source, id, name, img, imgOf) {
  const { system } = actor;
  // Ação de conjuração não traz o atributo: é o da subclasse.
  const asked = source.roll?.type === 'spellcast' ? 'spellcast' : source.roll?.trait;
  const trait = system.resolveTrait?.(asked) ?? source.roll?.trait ?? null;
  const main = source.damage?.main;
  const damage = main ? resolvedFormula(main.value, source.getRollData?.() ?? {}) : '';
  // O bônus escrito no ataque (roll.bonus) o sistema só soma para adversário e companheiro.
  const rollBonus = effectBonuses(actor, source, 'system.bonuses.roll').reduce((sum, value) => sum + int(value), 0);
  return {
    id,
    name,
    img: imgOf(img),
    trait: TRAITS.includes(trait) ? trait : null,
    range: localize(CONFIG.DH?.GENERAL?.range?.[source.range]?.label),
    bonus: int(system.traits?.[trait]?.value) + rollBonus,
    damage: withBonuses(damage, effectBonuses(actor, source, 'system.bonuses.damage')),
  };
}

const CAST_ROLLS = new Set(['spellcast', 'trait', 'attack']);

/** O teste que uma carta ou habilidade pede. Com vários, o primeiro. */
export const castAction = (item) =>
  item && (item.type === 'domainCard' || item.type === 'feature')
    ? values(item.system.actions).find((action) => CAST_ROLLS.has(action.roll?.type)) : undefined;

function readAttacks(actor, imgOf) {
  const { system } = actor;
  const attacks = itemsOf(actor)
    .filter((item) => item.type === 'weapon' && item.system.equipped)
    .map((item) => attackEntry(actor, item.system.attack, item.id, item.name, item.img, imgOf));
  if (system.usesUnarmed && system.attack) {
    attacks.push(attackEntry(actor, system.attack, 'unarmed', localize(system.attack.name), system.attack.img, imgOf));
  }
  const casts = itemsOf(actor).flatMap((item) => {
    const action = castAction(item);
    return action ? [{ ...attackEntry(actor, action, item.id, item.name, item.img, imgOf), cast: true }] : [];
  });
  // Sem subclasse que conjure não há atributo para rolar.
  return [...attacks, ...casts.filter(({ trait }) => trait)];
}

function readFeatures(actor, names, imgOf) {
  const rank = (group) => (GROUPS.includes(group) ? GROUPS.indexOf(group) : GROUPS.length);
  return itemsOf(actor)
    .filter((item) => item.type === 'feature')
    .map((item) => {
      const type = item.system.granter?.type;
      const group = GROUPS.includes(type) ? type : 'other';
      const text = plainText(item.system.description);
      return {
        id: item.id,
        name: item.name,
        img: imgOf(item.img),
        text,
        group,
        groupName: names[group] || 'Outras',
        cost: costOf(item, text),
      };
    })
    .sort((a, b) => rank(a.group) - rank(b.group));
}

const domainOf = (id) => CONFIG.DH?.DOMAIN?.allDomains?.()[id] ?? CONFIG.DH?.DOMAIN?.domains?.[id];
export const domainLabel = (id) => localize(domainOf(id)?.label) || id;
export const domainImage = (id) => domainOf(id)?.src;
export const cardTypeLabel = (type) => localize(CONFIG.DH?.DOMAIN?.cardTypes?.[type]?.label);

function readCards(actor, imgOf) {
  return itemsOf(actor)
    .filter((item) => item.type === 'domainCard')
    .map((item) => {
      const text = plainText(item.system.description);
      return {
        id: item.id,
        name: item.name,
        img: imgOf(item.img),
        text,
        domain: item.system.domain,
        domainLabel: domainLabel(item.system.domain),
        domainImg: imgOf(domainOf(item.system.domain)?.src),
        typeLabel: cardTypeLabel(item.system.type),
        level: int(item.system.level),
        recall: int(item.system.recallCost),
        cost: costOf(item, text),
      };
    });
}

// O que "Usar" faz num consumível: gasta uma unidade e, se a ação cura, limpa a
// marca indicada. Efeito que não é cura fica com o texto do item.
function consumableUse(item) {
  const keeps = item.system.consumeOnUse === false ? { keeps: true } : {};
  for (const action of values(item.system.actions)) {
    for (const resource of values(action.damage?.resources)) {
      if (!COST_KEYS.has(resource?.applyTo)) continue;
      if (resource.fullRestore) return { ...keeps, resource: resource.applyTo, full: true };
      const formula = resolvedFormula(resource.value, action.getRollData?.() ?? {});
      if (formula) return { ...keeps, resource: resource.applyTo, formula };
    }
  }
  return keeps;
}

function readInventory(actor, imgOf) {
  return itemsOf(actor)
    .filter((item) => INVENTORY_TYPES.has(item.type))
    .map((item) => {
      const entry = {
        id: item.id,
        name: item.name,
        img: imgOf(item.img),
        type: item.type,
        text: plainText(item.system.description),
      };
      if (item.type === 'weapon' || item.type === 'armor') entry.equipped = Boolean(item.system.equipped);
      if (item.type === 'consumable') entry.use = consumableUse(item);
      return entry;
    });
}

const GUARANTEED_CRITICAL = 'system.rules.roll.guaranteedCritical';
const givesCritical = (effect) => [...(effect.system?.changes ?? [])].some(({ key }) => key === GUARANTEED_CRITICAL);

// Só o que muda o personagem agora. Efeito passivo de carta e de armadura já está
// nos números, e encheria a aba de linhas que ninguém precisa ler.
function readEffects(actor, imgOf) {
  const effects = typeof actor.allApplicableEffects === 'function' ? [...actor.allApplicableEffects()] : [];
  return effects
    .filter((effect) => !effect.disabled && !effect.isSuppressed && (effect.isTemporary || effect.statuses?.size > 0 || givesCritical(effect)))
    .map((effect) => ({ id: effect.id, name: effect.name, img: imgOf(effect.img), text: plainText(effect.description) }));
}

/** Quantas cartas cabem na mão. null: o mundo não tem limite (0 na configuração). */
function readLoadout(system) {
  const world = Number(game.system?.settings?.homebrew?.maxLoadout);
  return world > 0 && Number.isFinite(world) ? Math.trunc(world) + int(system.bonuses?.maxLoadout) : null;
}

export function readDaggerheartSheet(actor, imgOf) {
  const { system } = actor;
  const names = {
    class: system.class?.value?.name ?? '',
    subclass: system.class?.subclass?.name ?? '',
    ancestry: system.ancestry?.name ?? '',
    community: system.community?.name ?? '',
  };
  return {
    level: int(system.levelData?.level?.current) || 1,
    tier: int(system.tier) || 1,
    className: names.class,
    subclass: names.subclass,
    ancestry: names.ancestry,
    community: names.community,
    domains: [...(system.domains ?? [])].map((id) => ({ id, label: domainLabel(id), img: imgOf(domainOf(id)?.src) })),
    traits: Object.fromEntries(TRAITS.map((key) => [key, int(system.traits?.[key]?.value)])),
    // Sacrifício Glorioso: todo teste é crítico, seja qual for o dado.
    ...([...(actor.appliedEffects ?? [])].some(givesCritical) ? { guaranteedCritical: true } : {}),
    scars: int(system.scars),
    rollBonus: int(system.bonuses?.roll?.bonus),
    evasion: int(system.evasion),
    proficiency: int(system.proficiency),
    thresholds: { major: int(system.damageThresholds?.major), severe: int(system.damageThresholds?.severe) },
    max: Object.fromEntries(MARKS.map((key) => [key, int(system.resources?.[key]?.max)])),
    // Dados que o personagem usa no lugar do d12.
    dice: {
      hope: int(system.rules?.dualityRoll?.defaultHopeDice) || 12,
      fear: int(system.rules?.dualityRoll?.defaultFearDice) || 12,
    },
    loadout: readLoadout(system),
    gold: Object.fromEntries(['coins', 'handfuls', 'bags', 'chests'].map((key) => [key, int(system.gold?.[key])])),
    experiences: Object.entries(system.experiences ?? {}).map(([id, entry]) => ({
      id,
      name: entry.name ?? '',
      value: int(entry.value),
    })),
    attacks: readAttacks(actor, imgOf),
    features: readFeatures(actor, names, imgOf),
    cards: readCards(actor, imgOf),
    inventory: readInventory(actor, imgOf),
    effects: readEffects(actor, imgOf),
  };
}

export function readDaggerheartLive(actor) {
  const items = itemsOf(actor);
  return {
    marks: Object.fromEntries(MARKS.map((key) => [key, int(actor.system.resources?.[key]?.value)])),
    // Ordenado: a ordem dos itens no Ator não é uma mudança.
    vault: items.filter((item) => item.type === 'domainCard' && item.system.inVault).map((item) => item.id).sort(),
    stock: Object.fromEntries(
      items
        .filter((item) => (item.type === 'consumable' || item.type === 'loot') && item.system.quantity != null)
        .map((item) => [item.id, int(item.system.quantity)]),
    ),
  };
}

/** Imagens que não estão em nenhum item nem efeito do Ator. */
export function extraImagePaths(actor) {
  const domains = [
    ...(actor.system?.domains ?? []),
    ...itemsOf(actor).filter((item) => item.type === 'domainCard').map((item) => item.system.domain),
  ];
  return [actor.system?.attack?.img, ...domains.map((id) => domainOf(id)?.src)].filter(Boolean);
}

/** Arte de carta aparece grande na ficha: sobe no tamanho de retrato. */
export function largeImagePaths(actor) {
  return itemsOf(actor).filter((item) => item.type === 'domainCard' && item.img).map((item) => item.img);
}
