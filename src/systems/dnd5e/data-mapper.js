// foundry-module/src/data-mapper.js

/**
 * Mapeamento bidirecional das propriedades entre Firebase (Web) e Foundry VTT.
 * A chave é o path do Foundry (dot-notation), e o valor é o path correspondente no Firebase.
 */
export const ATTR_MAP = {
  // --- Nome do personagem (bidirecional) ---
  // Sem isso o Ator ficava "Personagem" no Foundry (e no chat) enquanto a
  // ficha se chamava "Karon". Ao vincular, o nome do site vence (ver
  // NON_BLANK_FOUNDRY_PATHS); depois, renomear em qualquer lado propaga.
  'name': 'concept.name',

  // --- Atributos Básicos ---
  'system.abilities.str.value': 'attributes.scores.strength',
  'system.abilities.dex.value': 'attributes.scores.dexterity',
  'system.abilities.con.value': 'attributes.scores.constitution',
  'system.abilities.int.value': 'attributes.scores.intelligence',
  'system.abilities.wis.value': 'attributes.scores.wisdom',
  'system.abilities.cha.value': 'attributes.scores.charisma',

  // --- Pontos de Vida (HP) ---
  'system.attributes.hp.max': 'derivedStats.maxHp',
  'system.attributes.hp.value': 'derivedStats.currentHp',
  'system.attributes.hp.temp': 'derivedStats.tempHp',

  // --- Classe de Armadura (AC) ---
  'system.attributes.ac.value': 'derivedStats.ac',

  // --- Iniciativa ---
  // init.total já é o bônus final (DES + Alerta + item + efeito). O site
  // só usava o modificador de Destreza e a rolagem saía errada na mesa.
  // Só Foundry -> site, mesma classe de ac.value / movement.walk.
  'system.attributes.init.total': 'derivedStats.initiative',

  // --- Moedas (Currency) ---
  'system.currency.cp': 'currency.cp',
  'system.currency.sp': 'currency.sp',
  'system.currency.ep': 'currency.ep',
  'system.currency.gp': 'currency.gp',
  'system.currency.pp': 'currency.pp',

  // --- Slots de Magia (Spellcasting) ---
  'system.spells.spell1.value': 'spellSlots.level1.current',
  'system.spells.spell1.max': 'spellSlots.level1.max',
  'system.spells.spell2.value': 'spellSlots.level2.current',
  'system.spells.spell2.max': 'spellSlots.level2.max',
  'system.spells.spell3.value': 'spellSlots.level3.current',
  'system.spells.spell3.max': 'spellSlots.level3.max',
  'system.spells.spell4.value': 'spellSlots.level4.current',
  'system.spells.spell4.max': 'spellSlots.level4.max',
  'system.spells.spell5.value': 'spellSlots.level5.current',
  'system.spells.spell5.max': 'spellSlots.level5.max',
  'system.spells.spell6.value': 'spellSlots.level6.current',
  'system.spells.spell6.max': 'spellSlots.level6.max',
  'system.spells.spell7.value': 'spellSlots.level7.current',
  'system.spells.spell7.max': 'spellSlots.level7.max',
  'system.spells.spell8.value': 'spellSlots.level8.current',
  'system.spells.spell8.max': 'spellSlots.level8.max',
  'system.spells.spell9.value': 'spellSlots.level9.current',
  'system.spells.spell9.max': 'spellSlots.level9.max',
  'system.spells.pact.value': 'spellSlots.pact.current',
  'system.spells.pact.max': 'spellSlots.pact.max',

  // --- Conjuração derivada (CD / bônus de ataque de magia) ---
  // Números que o dnd5e já calcula em prepareSpellcastingAbility; o site deriva
  // 8+PB+mod só como fallback pra ficha sem Ator (FDD-54).
  'system.attributes.spell.dc': 'spellcasting.saveDc',
  'system.attributes.spell.attack': 'spellcasting.attackBonus',

  // --- Recursos Personalizados (Primário, Secundário, Terciário) ---
  'system.resources.primary.value': 'resources.primary.current',
  'system.resources.primary.max': 'resources.primary.max',
  'system.resources.primary.label': 'resources.primary.name',
  'system.resources.secondary.value': 'resources.secondary.current',
  'system.resources.secondary.max': 'resources.secondary.max',
  'system.resources.secondary.label': 'resources.secondary.name',
  'system.resources.tertiary.value': 'resources.tertiary.current',
  'system.resources.tertiary.max': 'resources.tertiary.max',
  'system.resources.tertiary.label': 'resources.tertiary.name',

  // --- Testes de morte e exaustão ---
  'system.attributes.death.success': 'derivedStats.deathSaveSuccesses',
  'system.attributes.death.failure': 'derivedStats.deathSaveFailures',
  'system.attributes.exhaustion': 'derivedStats.exhaustion',

  // Inspiração heroica: marcada e gasta nos dois lados.
  'system.attributes.inspiration': 'derivedStats.inspiration',

  // --- Deslocamento (FDD-47) ---
  // system.attributes.movement.walk já é o valor final pós-prepareData()
  // (raça + efeito ativo + item que altera deslocamento), então não precisa
  // reimplementar a regra no site — mesma lógica de attackBonus/saveDc
  // (ver AGENTS.md, Arquitetura que atravessa os repos). Só Foundry -> site,
  // ver ONE_WAY_FOUNDRY_TO_SITE.
  'system.attributes.movement.walk': 'identity.movementSpeed'
};

// Paths do ATTR_MAP que só andam Foundry -> site, nunca o contrário. São
// valores que o próprio Foundry calcula a partir de regras (dado de vida +
// CON, talentos, efeitos ativos, homebrew da mesa) — o site também os
// deriva (ver derivedStats.maxHp em derived-stats.ts), mas essa derivação é
// só uma aproximação pra personagem sem Ator vinculado. Se ela sincronizar
// de volta pro Foundry, um bug ou caso não previsto no cálculo do site
// sobrescreve o valor real e correto que estava na ficha do Foundry — foi
// exatamente o que aconteceu com hp.max antes desta correção. hp.value/
// hp.temp ficam de fora desta lista: são números que o jogador ajusta
// direto (dano sofrido, PV temporário), não algo "calculado" que só o
// Foundry deveria ter autoridade sobre. Mesmo raciocínio pra
// spellSlots.*.current e resources.*.current (gasto/recuperado em jogo).
//
// ac.value / spellN.max / pact.max / resources.*.max (FDD-38): também
// derivados no Foundry (escudo, efeito ativo, feat que dá slot ou recurso
// extra) e recalculados no site só como fallback pra ficha sem Ator. O builder
// ainda grava esses valores derivados no draft ao salvar; sem estar aqui, um
// PUT do site rebaixava a CA ou o máximo que o Foundry já tinha calculado certo.
export const ONE_WAY_FOUNDRY_TO_SITE = new Set([
  'system.attributes.hp.max',
  'system.attributes.movement.walk',
  'system.attributes.init.total',
  'system.attributes.ac.value',
  'system.spells.spell1.max',
  'system.spells.spell2.max',
  'system.spells.spell3.max',
  'system.spells.spell4.max',
  'system.spells.spell5.max',
  'system.spells.spell6.max',
  'system.spells.spell7.max',
  'system.spells.spell8.max',
  'system.spells.spell9.max',
  'system.spells.pact.max',
  'system.resources.primary.max',
  'system.resources.secondary.max',
  'system.resources.tertiary.max',
  // FDD-54: CD e ataque de magia já calculados pelo dnd5e (item.computed cobre os itens).
  'system.attributes.spell.dc',
  'system.attributes.spell.attack',
]);

// Paths do ATTR_MAP cujo valor do site nunca pode ser vazio ao escrever no
// Foundry: o Foundry rejeita Ator sem nome e a validação derrubaria o
// `actor.update` inteiro (levando junto HP, slots etc. do mesmo lote). Site
// com nome em branco só recebe o do Ator pelo overlay Foundry -> site.
export const NON_BLANK_FOUNDRY_PATHS = new Set(['name']);

// Sentidos do dnd5e 5.3+ vivem em system.attributes.senses.ranges.*; versões
// antigas ainda têm darkvision/blindsight/etc. no próprio senses. Não cabem
// bem no ATTR_MAP (0 vs ausente, e o caminho mudou) — ver readActorSenses.
export const SENSE_KEYS = ['darkvision', 'blindsight', 'tremorsense', 'truesight'];

// Listas de traço do Ator (Set no Foundry, array no draft). Foundry -> site
// só; a ficha não edita esses campos, então não voltam pelo ATTR_MAP.
export const TRAIT_LIST_PATHS = {
  damageResistances: 'system.traits.dr',
  damageImmunities: 'system.traits.di',
  damageVulnerabilities: 'system.traits.dv',
  armorProficiencies: 'system.traits.armorProf',
  weaponProficiencies: 'system.traits.weaponProf',
  // Maestria em armas (dnd5e 5.x): ids de arma-base (ex.: longsword), em
  // weaponProf.mastery.value. Foundry -> site; o builder só preenche a
  // ficha que ainda não tem Ator vinculado (FDD-143).
  weaponMasteries: 'system.traits.weaponProf.mastery',
  // toolProficiencies também lê `system.tools.<chave>` — ver readActorToolProficiencies.
  toolProficiencies: 'system.traits.toolProf',
  conditionImmunities: 'system.traits.ci',
  languages: 'system.traits.languages'
};

function toStringList(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value.filter(Boolean).map(String);
  if (value instanceof Set) return [...value].filter(Boolean).map(String);
  if (typeof value === 'object') return Object.keys(value).filter((key) => value[key]);
  return [];
}

export function readTraitValues(trait) {
  if (!trait) return [];
  const fromValue = toStringList(trait.value ?? (Array.isArray(trait) || trait instanceof Set ? trait : null));
  const custom = typeof trait.custom === 'string'
    ? trait.custom.split(/[;,\n]/).map((entry) => entry.trim()).filter(Boolean)
    : [];
  return [...new Set([...fromValue, ...custom])];
}

// `system.traits.toolProf` (categoria genérica) quase nunca é preenchido no
// dnd5e moderno — proficiência de ferramenta de verdade mora em
// `system.tools.<chave>` (um objeto por ferramenta, como `system.skills`),
// que é como o Ator de teste real desta sessão de QA guarda "Cartographer's
// Tools" (ver checkup FDD-52 ao vivo). Chave de ferramenta é um espaço aberto
// (qualquer ferramenta de artesão/instrumento pode existir), não um enum
// fechado como armorProf/weaponProf — por isso resolve o nome aqui (Foundry
// já sabe traduzir a chave) em vez de mandar a chave crua pro site montar
// um mapa estático que nunca cobriria tudo.
function resolveToolLabel(key) {
  try {
    const label = globalThis.dnd5e?.documents?.Trait?.keyLabel?.(key, { trait: 'tool' });
    return typeof label === 'string' && label ? label : key;
  } catch {
    return key;
  }
}

// Cada ferramenta em `system.tools.<chave>` já vem com `.total` calculado
// pelo dnd5e (atributo + proficiência + bônus de item/efeito ativo) — mesmo
// padrão do resto do arquivo (ver AGENTS.md raiz, "Arquitetura que atravessa
// os repos"): manda o valor pronto do Foundry (FDD-61) em vez do site
// reimplementar atributo+proficiência e arriscar divergir de bônus que só o
// Foundry conhece. A categoria genérica `traits.toolProf` não tem ferramenta
// específica pra calcular bônus — fica só com label, sem `modifier`.
function readActorToolProficiencies(actor) {
  const toolEntries = actor.system?.tools ?? {};
  const seenKeys = new Set();
  const result = [];

  for (const [key, entry] of Object.entries(toolEntries)) {
    if ((entry?.value ?? 0) <= 0) continue;
    seenKeys.add(key);
    const modifier = typeof entry?.total === 'number' ? entry.total : undefined;
    result.push(modifier === undefined ? { label: resolveToolLabel(key) } : { label: resolveToolLabel(key), modifier });
  }

  for (const key of readTraitValues(actor.system?.traits?.toolProf)) {
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    result.push({ label: resolveToolLabel(key) });
  }

  return result;
}

export function readActorSenses(actor) {
  const senses = actor.system?.attributes?.senses ?? {};
  const ranges = senses.ranges ?? {};
  const result = {};
  for (const key of SENSE_KEYS) {
    const value = ranges[key] ?? senses[key];
    if (typeof value === 'number' && value > 0) result[key] = value;
  }
  if (senses.units) result.units = senses.units;
  if (typeof senses.special === 'string' && senses.special.trim()) {
    result.special = senses.special.trim();
  }
  return result;
}

// `mastery.value` são as escolhidas; `mastery.bonus` vem de efeitos/itens que
// concedem maestria sem escolha. As duas contam como "tem a maestria".
export function readWeaponMasteries(weaponProf) {
  const mastery = weaponProf?.mastery;
  return [...new Set([...toStringList(mastery?.value), ...toStringList(mastery?.bonus)])];
}

export function readActorTraits(actor) {
  const traits = actor.system?.traits ?? {};
  return {
    senses: readActorSenses(actor),
    damageResistances: readTraitValues(traits.dr),
    damageImmunities: readTraitValues(traits.di),
    damageVulnerabilities: readTraitValues(traits.dv),
    armorProficiencies: readTraitValues(traits.armorProf),
    weaponProficiencies: readTraitValues(traits.weaponProf),
    weaponMasteries: readWeaponMasteries(traits.weaponProf),
    toolProficiencies: readActorToolProficiencies(actor),
    conditionImmunities: readTraitValues(traits.ci),
    languages: readTraitValues(traits.languages)
  };
}

function asItemArray(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  if (typeof value.length === 'number' || typeof value[Symbol.iterator] === 'function') {
    return [...value];
  }
  if (typeof value === 'object') return Object.values(value);
  return [];
}

function itemsOfType(actor, type) {
  const typed = asItemArray(actor.itemTypes?.[type]);
  if (typed.length > 0) return typed;
  const list = asItemArray(actor.items?.contents ?? actor.items);
  return list.filter((item) => item?.type === type);
}

// No dnd5e novo `details.race`/`details.background` guarda o ID do item (16
// caracteres), não o nome. Resolve pelo item do Ator; id que não existe mais
// (item removido) vira vazio em vez de vazar como se fosse o nome (FDD-68).
const FOUNDRY_ID = /^[A-Za-z0-9]{16}$/;

function embeddedName(value, actor) {
  if (!value) return '';
  if (typeof value !== 'string') return value.name || '';
  const item = actor?.items?.get?.(value);
  if (item?.name) return item.name;
  return FOUNDRY_ID.test(value) ? '' : value;
}

function hitDieOf(item) {
  const raw = item?.system?.hd?.denomination ?? item?.system?.hitDice ?? item?.system?.hitDie;
  if (typeof raw === 'number' && raw > 0) return `d${raw}`;
  if (typeof raw === 'string' && raw.trim()) {
    const value = raw.trim();
    return value.startsWith('d') ? value : `d${value}`;
  }
  return '';
}

function actorHitDice(actor) {
  const hd = actor.system?.attributes?.hd;
  if (!hd) return { value: 0, max: 0 };
  const value = Number(hd.value);
  const max = Number(hd.max);
  return {
    value: Number.isFinite(value) ? value : 0,
    max: Number.isFinite(max) ? max : 0,
  };
}

// Resumo leve de classe/raça/antecedente — não depende do toObject() do
// item de classe (que no dnd5e carrega advancement enorme e às vezes
// falha/some do array de items). O cabeçalho da ficha lê isto.
export function readFoundryIdentity(actor) {
  const fromTypes = itemsOfType(actor, 'class');
  const fromMap = asItemArray(actor.classes);
  const seen = new Set();
  const classItems = [];
  for (const item of [...fromTypes, ...fromMap]) {
    const id = item?.id || item?.name;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    classItems.push(item);
  }

  const raceItem = itemsOfType(actor, 'race')[0];
  const backgroundItem = itemsOfType(actor, 'background')[0];
  const subclassItem = itemsOfType(actor, 'subclass')[0];
  const hitDice = actorHitDice(actor);
  const size = actor.system?.traits?.size || '';

  return {
    classes: classItems.map((item) => ({
      name: item.name || '',
      identifier: item.system?.identifier || item.identifier || '',
      levels: Number(item.system?.levels) || 0,
      hitDie: hitDieOf(item),
    })),
    subclassName: subclassItem?.name || '',
    raceName: raceItem?.name || embeddedName(actor.system?.details?.race, actor),
    backgroundName: backgroundItem?.name || embeddedName(actor.system?.details?.background, actor),
    size,
    hitDie: classItems.map(hitDieOf).find(Boolean) || '',
    hitDiceValue: hitDice.value,
    hitDiceMax: hitDice.max,
  };
}

function filledString(value) {
  if (typeof value !== 'string') return '';
  return value.trim();
}

// Biografia do Ator (aba Biography do dnd5e2). Foundry -> site, unidirecional:
// strings livres, HTML em biography.value. Só devolve campos preenchidos.
export function readFoundryBiography(actor) {
  const details = actor.system?.details ?? {};
  const identity = {};
  const description = {};

  const appearance = filledString(details.appearance);
  const age = filledString(details.age);
  const gender = filledString(details.gender);
  const height = filledString(details.height);
  const weight = filledString(details.weight);
  const eyes = filledString(details.eyes);
  const hair = filledString(details.hair);
  const skin = filledString(details.skin);
  if (appearance) identity.appearance = appearance;
  if (age) identity.age = age;
  if (gender) identity.sex = gender;
  if (height) identity.height = height;
  if (weight) identity.weight = weight;
  if (eyes) identity.eyes = eyes;
  if (hair) identity.hair = hair;
  if (skin) identity.skin = skin;

  const alignment = filledString(details.alignment);
  const faith = filledString(details.faith);
  const ideal = filledString(details.ideal);
  const bond = filledString(details.bond);
  const flaw = filledString(details.flaw);
  const trait = filledString(details.trait);
  const backstory = filledString(details.biography?.value);
  if (alignment) description.alignment = alignment;
  if (faith) description.faith = faith;
  if (ideal) description.ideal = ideal;
  if (bond) description.bond = bond;
  if (flaw) description.flaw = flaw;
  if (trait) description.trait = trait;
  if (backstory) description.backstory = backstory;

  return { identity, description };
}

// Biografia Foundry -> site sem atropelar o que o site escreveu (FDD-50).
// Antes, todo PUT do Ator (um ponto de HP, uma condição) copiava qualquer
// texto não vazio do Ator por cima de identity/description do site, apagando
// aparência e história editadas no builder.
//   - Primeira leitura deste Ator na sessão (`seen` indefinido): o Foundry só
//     preenche o que o site deixou vazio.
//   - Depois: um campo só vai pro site quando mudou no Foundry desde a última
//     leitura — editar a biografia lá é um ato deliberado e vence; o resto do
//     tempo o site fica como está.
// Campo vazio no Foundry nunca limpa o do site (igual a readFoundryBiography).
export function mergeFoundryBiography(site, foundry, seen) {
  const merged = { ...(site ?? {}) };
  for (const [key, value] of Object.entries(foundry ?? {})) {
    if (seen === undefined) {
      const current = merged[key];
      if (current === undefined || current === null || String(current).trim() === '') {
        merged[key] = value;
      }
    } else if (seen[key] !== value) {
      merged[key] = value;
    }
  }
  return merged;
}

/**
 * Lista de habilidades para processamento especial de bônus racial
 */
export const ABILITY_KEYS = [
  { foundry: 'str', firebase: 'strength' },
  { foundry: 'dex', firebase: 'dexterity' },
  { foundry: 'con', firebase: 'constitution' },
  { foundry: 'int', firebase: 'intelligence' },
  { foundry: 'wis', firebase: 'wisdom' },
  { foundry: 'cha', firebase: 'charisma' }
];

/**
 * Perícias do dnd5e (Foundry) e o SkillId correspondente no site — mesmos 18
 * IDs de core/rules/skills.ts do rpg-runarcana-ficha. Processamento especial
 * (não cabe no ATTR_MAP genérico) porque o valor não é um booleano simples:
 * o Foundry usa 0/0.5/1/2 (não-proficiente/meia-proficiência/proficiente/
 * expertise), o site usa `ProficiencyLevel` (boolean | 'expertise' | 'half',
 * FDD-10).
 */
export const SKILL_KEY_MAP = [
  { foundry: 'acr', id: 'acrobatics' },
  { foundry: 'ani', id: 'animal-handling' },
  { foundry: 'arc', id: 'arcana' },
  { foundry: 'ath', id: 'athletics' },
  { foundry: 'dec', id: 'deception' },
  { foundry: 'his', id: 'history' },
  { foundry: 'ins', id: 'insight' },
  { foundry: 'itm', id: 'intimidation' },
  { foundry: 'inv', id: 'investigation' },
  { foundry: 'med', id: 'medicine' },
  { foundry: 'nat', id: 'nature' },
  { foundry: 'prc', id: 'perception' },
  { foundry: 'prf', id: 'performance' },
  { foundry: 'per', id: 'persuasion' },
  { foundry: 'rel', id: 'religion' },
  { foundry: 'slt', id: 'sleight-of-hand' },
  { foundry: 'ste', id: 'stealth' },
  { foundry: 'sur', id: 'survival' }
];

/**
 * Converte o valor de perícia do Foundry (0/0.5/1/2) pro `ProficiencyLevel`
 * do site (`boolean | 'expertise' | 'half'`, FDD-10).
 */
export function foundrySkillValueToProficiencyLevel(value) {
  if (value >= 2) return 'expertise';
  if (value >= 1) return true;
  if (value >= 0.5) return 'half';
  return false;
}

/**
 * Converte o `ProficiencyLevel` do site (`boolean | 'expertise' | 'half'`)
 * pro valor de perícia do Foundry (0/0.5/1/2). Direção inversa de
 * `foundrySkillValueToProficiencyLevel`.
 */
export function proficiencyLevelToFoundrySkillValue(level) {
  if (level === 'expertise') return 2;
  if (level === 'half') return 0.5;
  return level ? 1 : 0;
}

function asActivityList(activities) {
  if (!activities) return [];
  if (Array.isArray(activities)) return activities.filter(Boolean);
  if (typeof activities.values === 'function') {
    try {
      return [...activities.values()].filter(Boolean);
    } catch {
      // Collection/Map falso — cai no objeto plano abaixo.
    }
  }
  if (typeof activities === 'object' && typeof activities[Symbol.iterator] === 'function') {
    try {
      return [...activities].filter(Boolean);
    } catch {
      // fall through
    }
  }
  if (typeof activities === 'object') return Object.values(activities).filter(Boolean);
  return [];
}

// A ficha do dnd5e usa parseInt(item.labels.modifier) como to-hit. Depois
// de prepareFinalData isso é um inteiro já simplificado ("+7"). Recusar
// fórmula residual ("2+@mod") pra não mandar um parseInt truncado.
function parsePreparedModifier(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().replaceAll(' ', '');
  if (!/^[+-]?\d+$/.test(trimmed)) return null;
  return Number.parseInt(trimmed, 10);
}

/**
 * Números de combate que o dnd5e já resolveu no item vivo — Foundry -> site
 * apenas (FDD-54). `item.toObject()` não inclui `labels` (derivado em
 * prepareData): AttackActivity.prepareFinalData chama getAttackData() e
 * grava labels.modifier com mod + prof + mágico + system.bonuses.*.attack
 * (estilo de luta) + efeito ativo. A ficha do próprio Foundry lê
 * parseInt(item.labels.modifier). CD de salvaguarda: save.dc.value depois
 * do mesmo prepare.
 *
 * Devolve undefined quando o item não tem ataque/save preparado, pra o
 * site cair na fórmula-fallback.
 */
export function readItemComputedCombat(item) {
  if (!item) return undefined;
  const computed = {};

  const fromItemLabels = parsePreparedModifier(item.labels?.modifier);
  if (fromItemLabels !== null) {
    computed.attackBonus = fromItemLabels;
  } else {
    const attack = asActivityList(item.system?.activities).find((activity) => activity?.type === 'attack');
    const fromActivity = parsePreparedModifier(attack?.labels?.modifier);
    if (fromActivity !== null) computed.attackBonus = fromActivity;
  }

  const save = asActivityList(item.system?.activities).find((activity) => activity?.type === 'save');
  const saveDc = save?.save?.dc?.value;
  if (typeof saveDc === 'number' && Number.isFinite(saveDc) && saveDc > 0) {
    computed.saveDc = saveDc;
  }

  return Object.keys(computed).length ? computed : undefined;
}
