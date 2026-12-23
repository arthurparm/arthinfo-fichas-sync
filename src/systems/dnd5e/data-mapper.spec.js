import { describe, expect, it } from 'vitest';
import {
  ATTR_MAP,
  ONE_WAY_FOUNDRY_TO_SITE,
  foundrySkillValueToProficiencyLevel,
  mergeFoundryBiography,
  proficiencyLevelToFoundrySkillValue,
  readActorSenses,
  readActorTraits,
  readWeaponMasteries,
  readFoundryIdentity,
  readItemComputedCombat,
  readTraitValues,
} from './data-mapper.js';
import { DND_PATCH_PATHS } from './patch-paths.js';

describe('ATTR_MAP — deslocamento (FDD-47)', () => {
  it('mapeia system.attributes.movement.walk pra identity.movementSpeed, só Foundry -> site', () => {
    expect(ATTR_MAP['system.attributes.movement.walk']).toBe('identity.movementSpeed');
    expect(ONE_WAY_FOUNDRY_TO_SITE.has('system.attributes.movement.walk')).toBe(true);
  });
});

describe('ATTR_MAP — nome do personagem', () => {
  it('mapeia o nome do Ator pra concept.name, bidirecional (fora do ONE_WAY)', () => {
    expect(ATTR_MAP['name']).toBe('concept.name');
    expect(ONE_WAY_FOUNDRY_TO_SITE.has('name')).toBe(false);
  });
});

describe('ATTR_MAP — inspiração', () => {
  it('mapeia nos dois sentidos e sai por PATCH', () => {
    expect(ATTR_MAP['system.attributes.inspiration']).toBe('derivedStats.inspiration');
    expect(ONE_WAY_FOUNDRY_TO_SITE.has('system.attributes.inspiration')).toBe(false);
    expect(DND_PATCH_PATHS.scalar).toContain('derivedStats.inspiration');
  });
});

describe('ATTR_MAP — iniciativa', () => {
  it('mapeia system.attributes.init.total pra derivedStats.initiative, só Foundry -> site', () => {
    expect(ATTR_MAP['system.attributes.init.total']).toBe('derivedStats.initiative');
    expect(ONE_WAY_FOUNDRY_TO_SITE.has('system.attributes.init.total')).toBe(true);
  });
});

describe('foundrySkillValueToProficiencyLevel', () => {
  it('converte 0 (nao-proficiente) para false', () => {
    expect(foundrySkillValueToProficiencyLevel(0)).toBe(false);
  });

  it('converte 0.5 (meia-proficiencia) para "half" (FDD-10)', () => {
    expect(foundrySkillValueToProficiencyLevel(0.5)).toBe('half');
  });

  it('converte 1 (proficiente) para true', () => {
    expect(foundrySkillValueToProficiencyLevel(1)).toBe(true);
  });

  it('converte 2 (expertise) para "expertise"', () => {
    expect(foundrySkillValueToProficiencyLevel(2)).toBe('expertise');
  });
});

describe('proficiencyLevelToFoundrySkillValue', () => {
  it('converte false para 0', () => {
    expect(proficiencyLevelToFoundrySkillValue(false)).toBe(0);
  });

  it('converte true para 1', () => {
    expect(proficiencyLevelToFoundrySkillValue(true)).toBe(1);
  });

  it('converte "expertise" para 2', () => {
    expect(proficiencyLevelToFoundrySkillValue('expertise')).toBe(2);
  });

  it('converte "half" para 0.5', () => {
    expect(proficiencyLevelToFoundrySkillValue('half')).toBe(0.5);
  });

  it('faz o ciclo ida-e-volta para todos os niveis que o site representa (FDD-10)', () => {
    for (const level of [false, 'half', true, 'expertise']) {
      const foundryValue = proficiencyLevelToFoundrySkillValue(level);
      expect(foundrySkillValueToProficiencyLevel(foundryValue)).toBe(level);
    }
  });
});

describe('readTraitValues', () => {
  it('le um Set do Foundry', () => {
    expect(readTraitValues({ value: new Set(['fire', 'cold']) })).toEqual(['fire', 'cold']);
  });

  it('combina value + custom (string separada por ; , ou quebra de linha), sem duplicatas', () => {
    expect(
      readTraitValues({ value: new Set(['fire']), custom: 'fire; cold,\nacid' }),
    ).toEqual(['fire', 'cold', 'acid']);
  });

  it('retorna array vazio quando o trait e null/undefined', () => {
    expect(readTraitValues(null)).toEqual([]);
    expect(readTraitValues(undefined)).toEqual([]);
  });
});

describe('readActorSenses', () => {
  it('le sentidos de system.attributes.senses.ranges (dnd5e 5.3+)', () => {
    const actor = {
      system: { attributes: { senses: { ranges: { darkvision: 60 }, units: 'ft' } } },
    };
    expect(readActorSenses(actor)).toEqual({ darkvision: 60, units: 'ft' });
  });

  it('ignora sentidos com valor 0 ou nao-numerico', () => {
    const actor = {
      system: { attributes: { senses: { ranges: { darkvision: 0, blindsight: 30 } } } },
    };
    expect(readActorSenses(actor)).toEqual({ blindsight: 30 });
  });
});

describe('readWeaponMasteries (FDD-143)', () => {
  it('une value e bonus sem repetir, em Set, array ou objeto', () => {
    expect(readWeaponMasteries({ mastery: { value: new Set(['sickle', 'shortbow']), bonus: new Set(['sickle', 'dagger']) } }))
      .toEqual(['sickle', 'shortbow', 'dagger']);
    expect(readWeaponMasteries({ mastery: { value: ['longsword'], bonus: [] } })).toEqual(['longsword']);
    expect(readWeaponMasteries({ mastery: { value: { rapier: true, mace: false } } })).toEqual(['rapier']);
  });

  it('devolve lista vazia sem weaponProf ou sem mastery', () => {
    expect(readWeaponMasteries(undefined)).toEqual([]);
    expect(readWeaponMasteries({ value: new Set(['sim']) })).toEqual([]);
    expect(readWeaponMasteries({ mastery: {} })).toEqual([]);
  });
});

describe('readActorTraits', () => {
  it('agrega resistencias/imunidades/vulnerabilidades/proficiencias/idiomas', () => {
    const actor = {
      system: {
        traits: {
          dr: { value: new Set(['fire']) },
          di: { value: new Set(['poison']) },
          dv: { value: new Set([]) },
          armorProf: { value: new Set(['lgt']) },
          weaponProf: { value: new Set(['sim']), mastery: { value: new Set(['longsword', 'dagger']) } },
          toolProf: { value: new Set(['thief']) },
          ci: { value: new Set(['charmed']) },
          languages: { value: new Set(['common']) },
        },
        attributes: { senses: {} },
      },
    };
    expect(readActorTraits(actor)).toEqual({
      senses: {},
      damageResistances: ['fire'],
      damageImmunities: ['poison'],
      damageVulnerabilities: [],
      armorProficiencies: ['lgt'],
      weaponProficiencies: ['sim'],
      weaponMasteries: ['longsword', 'dagger'],
      toolProficiencies: [{ label: 'thief' }],
      conditionImmunities: ['charmed'],
      languages: ['common'],
    });
  });

  it('le proficiencia de ferramenta de system.tools (dnd5e moderno), nao so de traits.toolProf (FDD-52)', () => {
    const actor = {
      system: {
        traits: {
          dr: { value: new Set() },
          di: { value: new Set() },
          dv: { value: new Set() },
          armorProf: { value: new Set() },
          weaponProf: { value: new Set() },
          languages: { value: new Set() },
        },
        tools: {
          cartographer: { value: 2, total: 9 },
          thief: { value: 1 },
          herb: { value: 0 },
        },
        attributes: { senses: {} },
      },
    };
    // Sem `dnd5e.documents.Trait.keyLabel` no ambiente de teste (só existe
    // dentro do Foundry), cai pra chave crua — o nome resolvido é coberto
    // ao vivo (ver checkup FDD-52), não dá pra simular a API do sistema aqui.
    const toolProficiencies = readActorTraits(actor).toolProficiencies;
    expect(toolProficiencies.find((t) => t.label === 'cartographer')).toEqual({
      label: 'cartographer',
      modifier: 9,
    });
    expect(toolProficiencies.find((t) => t.label === 'thief')).toEqual({ label: 'thief' });
    expect(toolProficiencies).toHaveLength(2);
  });

  it('ferramenta sem `.total` calculado (ex. dado mockado) fica sem modifier, so label (FDD-61)', () => {
    const actor = {
      system: {
        traits: {
          dr: { value: new Set() },
          di: { value: new Set() },
          dv: { value: new Set() },
          armorProf: { value: new Set() },
          weaponProf: { value: new Set() },
          languages: { value: new Set() },
        },
        tools: { carpenter: { value: 1 } },
        attributes: { senses: {} },
      },
    };
    expect(readActorTraits(actor).toolProficiencies).toEqual([{ label: 'carpenter' }]);
  });

  it('categoria de traits.toolProf nao duplica ferramenta ja presente em system.tools (FDD-61)', () => {
    const actor = {
      system: {
        traits: {
          dr: { value: new Set() },
          di: { value: new Set() },
          dv: { value: new Set() },
          armorProf: { value: new Set() },
          weaponProf: { value: new Set() },
          toolProf: { value: new Set(['cartographer', 'art']) },
          languages: { value: new Set() },
        },
        tools: { cartographer: { value: 2, total: 9 } },
        attributes: { senses: {} },
      },
    };
    const toolProficiencies = readActorTraits(actor).toolProficiencies;
    expect(toolProficiencies).toEqual([{ label: 'cartographer', modifier: 9 }, { label: 'art' }]);
  });

  it('proficiencia de ferramenta e imunidade a condicao ficam vazias sem o recurso no Ator (FDD-52)', () => {
    const actor = {
      system: {
        traits: {
          dr: { value: new Set() },
          di: { value: new Set() },
          dv: { value: new Set() },
          armorProf: { value: new Set() },
          weaponProf: { value: new Set() },
          languages: { value: new Set() },
        },
        attributes: { senses: {} },
      },
    };
    const traits = readActorTraits(actor);
    expect(traits.toolProficiencies).toEqual([]);
    expect(traits.conditionImmunities).toEqual([]);
  });
});

describe('readFoundryIdentity', () => {
  it('resume classe/raca/antecedente sem depender de toObject()', () => {
    const actor = {
      itemTypes: {
        class: [{ id: 'c1', name: 'Guerreiro', system: { identifier: 'fighter', levels: 5, hd: { denomination: 10 } } }],
        race: [{ name: 'Anão' }],
        background: [{ name: 'Soldado' }],
        subclass: [{ name: 'Campeão' }],
      },
      classes: [],
      system: { attributes: { hd: { value: 3, max: 5 } }, traits: { size: 'med' } },
    };

    expect(readFoundryIdentity(actor)).toEqual({
      classes: [{ name: 'Guerreiro', identifier: 'fighter', levels: 5, hitDie: 'd10' }],
      subclassName: 'Campeão',
      raceName: 'Anão',
      backgroundName: 'Soldado',
      size: 'med',
      hitDie: 'd10',
      hitDiceValue: 3,
      hitDiceMax: 5,
    });
  });
});

describe('readFoundryIdentity — id em details.race/background (FDD-68)', () => {
  const base = { itemTypes: {}, classes: [], system: { traits: {}, attributes: {} } };

  it('resolve o id guardado em details pelo nome do item do Ator', () => {
    const actor = {
      ...base,
      items: { get: (id) => (id === 'aaaaaaaaaaaaaaaa' ? { name: 'Soldado' } : undefined) },
      system: { ...base.system, details: { background: 'aaaaaaaaaaaaaaaa' } },
    };
    expect(readFoundryIdentity(actor).backgroundName).toBe('Soldado');
  });

  it('id sem item correspondente nao vaza como nome', () => {
    const actor = {
      ...base,
      items: { get: () => undefined },
      system: { ...base.system, details: { race: 'rOtMREqTOmhRgFTn', background: 'rOtMREqTOmhRgFTn' } },
    };
    const identity = readFoundryIdentity(actor);
    expect(identity.raceName).toBe('');
    expect(identity.backgroundName).toBe('');
  });

  it('texto livre antigo continua valendo', () => {
    const actor = { ...base, system: { ...base.system, details: { race: 'Meio-elfo' } } };
    expect(readFoundryIdentity(actor).raceName).toBe('Meio-elfo');
  });
});

describe('ONE_WAY_FOUNDRY_TO_SITE — CA, slots e recursos (FDD-38)', () => {
  it('marca CA, slots max e recursos max como Foundry -> site só', () => {
    for (const path of [
      'system.attributes.ac.value',
      'system.spells.spell1.max',
      'system.spells.spell9.max',
      'system.spells.pact.max',
      'system.resources.primary.max',
      'system.resources.secondary.max',
      'system.resources.tertiary.max',
    ]) {
      expect(ONE_WAY_FOUNDRY_TO_SITE.has(path)).toBe(true);
    }
    expect(ONE_WAY_FOUNDRY_TO_SITE.has('system.spells.spell1.value')).toBe(false);
    expect(ONE_WAY_FOUNDRY_TO_SITE.has('system.resources.primary.value')).toBe(false);
  });
});

describe('mergeFoundryBiography (FDD-50)', () => {
  it('primeira leitura: só preenche campo vazio do site', () => {
    expect(
      mergeFoundryBiography({ a: 'site', b: '', c: undefined }, { a: 'foundry', b: 'foundry', c: 'foundry' }, undefined),
    ).toEqual({ a: 'site', b: 'foundry', c: 'foundry' });
  });

  it('depois: só o campo que mudou no Foundry vai pro site', () => {
    expect(
      mergeFoundryBiography({ a: 'site-a', b: 'site-b' }, { a: 'f1', b: 'f2-novo' }, { a: 'f1', b: 'f2' }),
    ).toEqual({ a: 'site-a', b: 'f2-novo' });
  });

  it('campo vazio no Foundry nunca limpa o do site e a entrada não é mutada', () => {
    const site = { a: 'site' };
    expect(mergeFoundryBiography(site, {}, { a: 'antes' })).toEqual({ a: 'site' });
    expect(site).toEqual({ a: 'site' });
    expect(mergeFoundryBiography(undefined, { a: 'x' }, undefined)).toEqual({ a: 'x' });
  });
});

describe('ONE_WAY_FOUNDRY_TO_SITE', () => {
  it('marca hp.max, CD e bônus de magia como Foundry -> site só (FDD-54)', () => {
    expect(ONE_WAY_FOUNDRY_TO_SITE.has('system.attributes.hp.max')).toBe(true);
    expect(ONE_WAY_FOUNDRY_TO_SITE.has('system.attributes.spell.dc')).toBe(true);
    expect(ONE_WAY_FOUNDRY_TO_SITE.has('system.attributes.spell.attack')).toBe(true);
    expect(ONE_WAY_FOUNDRY_TO_SITE.has('system.attributes.hp.value')).toBe(false);
  });

  it('marca CA, slots max e recursos max como Foundry -> site só (FDD-38)', () => {
    expect(ONE_WAY_FOUNDRY_TO_SITE.has('system.attributes.ac.value')).toBe(true);
    expect(ONE_WAY_FOUNDRY_TO_SITE.has('system.spells.spell1.max')).toBe(true);
    expect(ONE_WAY_FOUNDRY_TO_SITE.has('system.spells.spell9.max')).toBe(true);
    expect(ONE_WAY_FOUNDRY_TO_SITE.has('system.spells.pact.max')).toBe(true);
    expect(ONE_WAY_FOUNDRY_TO_SITE.has('system.resources.primary.max')).toBe(true);
    expect(ONE_WAY_FOUNDRY_TO_SITE.has('system.resources.secondary.max')).toBe(true);
    expect(ONE_WAY_FOUNDRY_TO_SITE.has('system.resources.tertiary.max')).toBe(true);
    // current/value continuam bidirecionais: são gasto/recuperado em jogo,
    // não algo que só o Foundry calcula.
    expect(ONE_WAY_FOUNDRY_TO_SITE.has('system.spells.spell1.value')).toBe(false);
    expect(ONE_WAY_FOUNDRY_TO_SITE.has('system.resources.primary.value')).toBe(false);
  });
});

describe('readItemComputedCombat', () => {
  it('lê o to-hit numérico de item.labels.modifier (o que a ficha do dnd5e mostra)', () => {
    expect(readItemComputedCombat({
      labels: { modifier: '+7', toHit: '+7' },
      toObject: () => ({ name: 'Espada' }),
    })).toEqual({ attackBonus: 7 });
  });

  it('aceita labels.modifier negativo e zero', () => {
    expect(readItemComputedCombat({ labels: { modifier: '-1' } })).toEqual({ attackBonus: -1 });
    expect(readItemComputedCombat({ labels: { modifier: '0' } })).toEqual({ attackBonus: 0 });
  });

  it('não trunca fórmula residual — sem número pronto, não manda computed', () => {
    expect(readItemComputedCombat({ labels: { modifier: '2+@mod' } })).toBeUndefined();
  });

  it('cai nos labels da activity de ataque quando o item ainda não copiou pro topo', () => {
    expect(readItemComputedCombat({
      system: {
        activities: { a1: { type: 'attack', labels: { modifier: '+8' } } },
      },
    })).toEqual({ attackBonus: 8 });
  });

  it('lê activities como Collection iterável (formato vivo do dnd5e)', () => {
    const activities = {
      [Symbol.iterator]: function* () {
        yield { type: 'attack', labels: { modifier: '6' } };
      },
    };
    expect(readItemComputedCombat({ system: { activities } })).toEqual({ attackBonus: 6 });
  });

  it('lê save.dc.value preparado da activity de salvaguarda', () => {
    expect(readItemComputedCombat({
      system: {
        activities: { s1: { type: 'save', save: { dc: { value: 15 } } } },
      },
    })).toEqual({ saveDc: 15 });
  });

  it('combina ataque e CD no mesmo item', () => {
    expect(readItemComputedCombat({
      labels: { modifier: '+5' },
      system: {
        activities: { s1: { type: 'save', save: { dc: { value: 13 } } } },
      },
    })).toEqual({ attackBonus: 5, saveDc: 13 });
  });

  it('devolve undefined quando não há derivado (toObject puro, sem prepare)', () => {
    expect(readItemComputedCombat({
      name: 'Adaga',
      type: 'weapon',
      system: { activities: { a1: { type: 'attack', attack: { bonus: '' } } } },
    })).toBeUndefined();
    expect(readItemComputedCombat(null)).toBeUndefined();
  });
});
