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
const TEXT_COST = /(marcar|marque|gastar|gaste)\s+(\d+|uma?|dois|duas|três)\s+(?:pontos?\s+de\s+)?(fadiga|pf|estresse|esperança)/i;
const NUMBER_WORDS = { um: 1, uma: 1, dois: 2, duas: 2, três: 3 };

function costFromText(text) {
  const match = TEXT_COST.exec(text);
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

function resolvedFormula(value, rollData) {
  const formula = value?.getFormula?.();
  if (!formula) return '';
  return String(Roll.replaceFormulaData(String(formula), rollData)).trim();
}

function attackEntry(source, id, name, img, system, imgOf) {
  const trait = system.resolveTrait?.(source.roll?.trait) ?? source.roll?.trait ?? null;
  const main = source.damage?.main;
  return {
    id,
    name,
    img: imgOf(img),
    trait: TRAITS.includes(trait) ? trait : null,
    range: localize(CONFIG.DH?.GENERAL?.range?.[source.range]?.label),
    bonus: int(system.traits?.[trait]?.value) + int(source.roll?.bonus) + int(system.bonuses?.roll?.bonus),
    damage: main ? resolvedFormula(main.value, source.getRollData?.() ?? {}) : '',
  };
}

function readAttacks(actor, imgOf) {
  const { system } = actor;
  const attacks = itemsOf(actor)
    .filter((item) => item.type === 'weapon' && item.system.equipped)
    .map((item) => attackEntry(item.system.attack, item.id, item.name, item.img, system, imgOf));
  if (system.usesUnarmed && system.attack) {
    attacks.push(attackEntry(system.attack, 'unarmed', localize(system.attack.name), system.attack.img, system, imgOf));
  }
  return attacks;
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

// Só o que muda o personagem agora. Efeito passivo de carta e de armadura já está
// nos números, e encheria a aba de linhas que ninguém precisa ler.
function readEffects(actor, imgOf) {
  const effects = typeof actor.allApplicableEffects === 'function' ? [...actor.allApplicableEffects()] : [];
  return effects
    .filter((effect) => !effect.disabled && !effect.isSuppressed && (effect.isTemporary || effect.statuses?.size > 0))
    .map((effect) => ({ id: effect.id, name: effect.name, img: imgOf(effect.img), text: plainText(effect.description) }));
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
    rollBonus: int(system.bonuses?.roll?.bonus),
    evasion: int(system.evasion),
    proficiency: int(system.proficiency),
    thresholds: { major: int(system.damageThresholds?.major), severe: int(system.damageThresholds?.severe) },
    max: Object.fromEntries(MARKS.map((key) => [key, int(system.resources?.[key]?.max)])),
    loadout: int(game.system?.settings?.homebrew?.maxLoadout) + int(system.bonuses?.maxLoadout),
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
