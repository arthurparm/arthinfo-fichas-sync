import { beforeEach, describe, expect, it, vi } from 'vitest';
import { installFoundryGlobals } from '../../sync-manager.test-support.js';
import { readDaggerheartMessage } from './chat-reader.js';
import { postDaggerheartRoll } from './site-roll.js';

const SCOPE = 'arthinfo-fichas-sync';
const LABELS = { fis: 'Físico', pv: 'Pontos de Vida', fd: 'Fadiga', ag: 'Agilidade', apt: 'Aptidão', tal: 'Talento' };
const user = { id: 'gm', name: 'Gamemaster', isGM: true };

function message({ flags = {}, ...rest } = {}) {
  return {
    type: 'base', style: 0, rolls: [], system: {}, content: '', flavor: '', author: user, speaker: {}, ...rest,
    flags, getFlag: (scope, key) => flags[scope]?.[key],
  };
}
/** O que o módulo publicaria no chat para esta rolagem do servidor. */
async function published(actor, roll) {
  ChatMessage.create.mockClear();
  await postDaggerheartRoll(actor, roll);
  const data = ChatMessage.create.mock.calls[0][0];
  return message({ ...data, speaker: { actor: 'kirito' }, rolls: [{ total: roll.total, formula: roll.formula ?? '2d12' }] });
}

const espada = { id: 'esp', img: 'espada.webp', system: { attack: { damage: { main: { type: new Set(['physical']) } } } } };
const kirito = {
  id: 'kirito', name: 'Kirito', img: 'kirito.webp', testUserPermission: () => true,
  items: new Map([['esp', espada]]),
  system: { attack: { id: 'BASE', img: 'soco.webp' } },
};

beforeEach(() => {
  installFoundryGlobals();
  // O recorte do HTML de verdade é conferido no Foundry; aqui só entra texto.
  global.DOMParser = class {
    parseFromString(html) {
      return { body: { innerHTML: html, querySelector: () => null, querySelectorAll: () => [] } };
    }
  };
  global.CONFIG = { ...global.CONFIG, DH: {
    GENERAL: { damageTypes: { physical: { label: 'fis' } }, healingTypes: { hitPoints: { label: 'pv' }, stress: { label: 'fd' } } },
    ACTOR: { abilities: { agility: { label: 'ag' } } },
    DOMAIN: { domains: { aptidao: { label: 'apt', src: 'apt.webp' } }, cardTypes: { ability: { label: 'tal' } } },
  } };
  global.game = {
    i18n: { localize: (key) => LABELS[key] ?? key },
    user, users: Object.assign([user], { activeGM: user }),
    actors: new Map([['kirito', kirito]]),
    scenes: [{ tokens: new Map([['oculto', { hidden: true }], ['lobo', {}]]) }],
    messages: { contents: [] },
    settings: { get: vi.fn() },
  };
  global.ChatMessage = { create: vi.fn(async () => ({})), getSpeaker: ({ actor }) => ({ actor: actor.id }) };
  foundry.utils.fromUuidSync = vi.fn((uuid) => ({ 'Actor.kirito': kirito, carta: { type: 'domainCard', name: 'Armadura Corporal', system: { domain: 'aptidao', type: 'ability' } } })[uuid] ?? null);
});

describe('rolagem feita na ficha', () => {
  const dice = { kind: 'duality', label: 'Espada', dieSize: 12, diceCount: 2, dice: [2, 5], modifier: 1, total: 8 };

  it('o ataque leva a arma e o dano aponta para ele', async () => {
    const attack = readDaggerheartMessage(await published(kirito, { ...dice, id: 'r1', source: { action: 'attack', id: 'esp', name: 'Espada' } }));
    expect(attack).toMatchObject({ kind: 'attack', title: 'Espada', rollId: 'r1', sourceId: 'esp', itemImg: 'espada.webp', img: 'kirito.webp' });
    expect(attack.rolls).toEqual([{ total: 8, formula: '2d12', hope: 2, fear: 5, outcome: 'fear' }]);

    const damage = readDaggerheartMessage(await published(kirito, {
      id: 'r2', kind: 'damage', label: 'Espada', total: 6, formula: '1d8', source: { action: 'damage', id: 'esp', name: 'Espada', parentRollId: 'r1' },
    }));
    expect(damage).toMatchObject({ kind: 'damage', parentRollId: 'r1', itemImg: 'espada.webp', rolls: [{ role: 'damage', total: 6, label: 'físico' }] });
  });

  it('ataque desarmado usa a imagem do próprio Ator', async () => {
    const read = readDaggerheartMessage(await published(kirito, { ...dice, id: 'r1', source: { action: 'attack', id: 'unarmed', name: 'Ataque Desarmado' } }));
    expect(read.itemImg).toBe('soco.webp');
  });

  it('reação não tem Esperança nem Medo, e a troca diz de qual rolagem veio', async () => {
    const source = { action: 'trait', id: 'agility', name: 'Agilidade' };
    const reaction = readDaggerheartMessage(await published(kirito, { ...dice, id: 'r1', label: 'Agilidade, reação', reaction: true, note: 'vantagem +4', source }));
    expect(reaction).toMatchObject({ kind: 'check', title: 'Agilidade', reaction: true, note: 'vantagem +4' });
    expect(reaction.rolls[0].outcome).toBeUndefined();
    const flip = readDaggerheartMessage(await published(kirito, { ...dice, id: 'r1:flip', dice: [5, 2], flipOf: 'r1', source }));
    expect(flip).toMatchObject({ rollId: 'r1:flip', flipOf: 'r1', rolls: [{ outcome: 'hope' }] });
  });

  it('crítico garantido é crítico mesmo com dados diferentes', async () => {
    const read = readDaggerheartMessage(await published(kirito, { ...dice, id: 'r1', critical: true, source: { action: 'attack', id: 'esp', name: 'Espada', critical: true } }));
    expect(read.rolls[0]).toMatchObject({ hope: 2, fear: 5, outcome: 'critical' });
  });

  it('descanso e item dizem o que recuperam', async () => {
    const rest = readDaggerheartMessage(await published(kirito, { id: 'r1', kind: 'heal', label: 'x', total: 3, formula: '1d4 + 1', source: { action: 'rest', name: 'Descanso', recovers: 'stress' } }));
    expect(rest).toMatchObject({ kind: 'rest', title: 'Descanso', rolls: [{ total: 3, role: 'resource', resource: 'stress', label: 'Fadiga', recovers: true }] });
    const item = readDaggerheartMessage(await published(kirito, { id: 'r2', kind: 'heal', label: 'Poção', total: 3, formula: '1d4', source: { action: 'item', id: 'p', name: 'Poção', recovers: 'hitPoints' } }));
    expect(item).toMatchObject({ kind: 'recover', title: 'Poção', rolls: [{ resource: 'hitPoints' }] });
  });

  it.each([
    ['duality', 'Dados de Dualidade — Agilidade. Esperança 8, Medo 6: com Esperança (trocada)', { kind: 'check', title: 'Agilidade', note: 'dados trocados', rolls: [{ hope: 8, fear: 6, outcome: 'hope' }] }],
    ['duality', 'Dados de Dualidade — Agilidade, reação. Esperança 9, Medo 9: crítico. Inclui desvantagem −4', { title: 'Agilidade', reaction: true, note: 'desvantagem −4', rolls: [{ outcome: 'critical' }] }],
    ['duality', 'Dados de Dualidade — Força', { kind: 'check', title: 'Força', rolls: [{ total: 9 }] }],
    ['heal', 'Cura — Descanso, limpar Fadiga', { kind: 'rest', title: 'Descanso', rolls: [{ resource: 'stress' }] }],
    ['heal', 'Cura — Poção de Vida', { kind: 'recover', title: 'Poção de Vida' }],
    ['damage', 'Dano — Espada', { kind: 'damage', title: 'Espada', rolls: [{ role: 'damage' }] }],
  ])('as antigas também são reconhecidas: %s %s', (kind, flavor, expected) => {
    const read = readDaggerheartMessage(message({ flavor, rolls: [{ total: 9, formula: '2d12' }], flags: { [SCOPE]: { rollId: 'r', kind } } }));
    expect(read).toMatchObject(expected);
  });
});

describe('rolagem feita no Foundry', () => {
  const roll = { total: 14, formula: '1d12h + 1d12f + 2', dHope: { total: 3 }, dFear: { total: 9 }, withFear: true, options: { roll: { type: 'trait', trait: 'agility' } } };

  it('teste usa o nome do atributo e a vantagem que somou', () => {
    const read = readDaggerheartMessage(message({
      type: 'dualityRoll', system: { title: 'Teste de Agilidade', targets: [{ name: 'Lobo', hit: true, evasion: 12 }] }, rolls: [{ ...roll, dAdvantage: { total: 4 } }],
    }));
    expect(read).toMatchObject({ kind: 'check', title: 'Agilidade', note: 'vantagem +4', rolls: [{ total: 14, formula: '1d12 + 1d12 + 2', outcome: 'fear' }] });
    expect(JSON.stringify(read)).not.toMatch(/Lobo|evasion|hit/);
  });

  it('ataque traz o dano junto, com a imagem da arma', () => {
    const read = readDaggerheartMessage(message({
      type: 'dualityRoll', rolls: [{ ...roll, options: { roll: { type: 'attack' } } }],
      system: {
        title: 'Espada', hasDamage: true, source: { actor: 'Actor.kirito', item: 'esp', action: 'a' },
        damage: { main: { total: 8, formula: '1d8', options: { damageTypes: ['physical'] } }, resources: { stress: { total: 1, formula: '1' } } },
      },
    }));
    expect(read).toMatchObject({ kind: 'attack', title: 'Espada', itemImg: 'espada.webp' });
    expect(read.rolls.slice(1)).toEqual([
      { role: 'damage', total: 8, formula: '1d8', label: 'físico' },
      { role: 'resource', total: 1, formula: '1', label: 'Fadiga', resource: 'stress' },
    ]);
  });

  it('destino tem um dado só', () => {
    const read = readDaggerheartMessage(message({ type: 'fateRoll', system: { title: 'Destino' }, rolls: [{ total: 7, formula: '1d12f', withFear: true, dHope: { total: 7 }, dFear: { total: 7 } }] }));
    expect(read).toMatchObject({ kind: 'fate', rolls: [{ total: 7, fear: 7 }] });
    expect(read.rolls[0].hope).toBeUndefined();
  });

  it('carta diz o domínio e o tipo', () => {
    expect(readDaggerheartMessage(message({ type: 'abilityUse', system: { origin: 'carta', img: 'carta.webp', description: 'Bônus' } })))
      .toMatchObject({ kind: 'ability', title: 'Armadura Corporal', subtitle: 'Aptidão, talento', text: 'Bônus', itemImg: 'carta.webp', domain: { id: 'aptidao', img: 'apt.webp' } });
  });

  it('dano aplicado não revela o nome de quem o mestre escondeu', () => {
    const resourcesUpdates = [
      { token: { id: 'lobo', name: 'Lobo' }, updates: [{ key: 'hitPoints', value: 2 }] },
      { token: { id: 'oculto', name: 'Traidor' }, updates: [{ key: 'stress', value: -1 }] },
    ];
    const read = readDaggerheartMessage(message({ type: 'systemMessage', content: 'Traidor', flags: { daggerheart: { resourcesUpdates } } }));
    expect(read).toMatchObject({ kind: 'applied', changes: [
      { target: 'Lobo', resource: 'hitPoints', label: 'Pontos de Vida', amount: 2 },
      { target: 'Alvo', resource: 'stress', label: 'Fadiga', amount: -1 },
    ] });
    expect(JSON.stringify(read)).not.toContain('Traidor');
  });

  it('dano desfeito no Foundry não aparece como sofrido', () => {
    const undone = { token: { id: 'lobo', name: 'Lobo', reverted: true }, updates: [{ key: 'hitPoints', value: 2 }] };
    const read = (resourcesUpdates) =>
      readDaggerheartMessage(message({ type: 'systemMessage', content: '', flags: { daggerheart: { resourcesUpdates } } }));
    expect(read([undone])).toMatchObject({ kind: 'applied', title: 'Desfeito pelo mestre', changes: [] });
    const other = { token: { id: 'urso', name: 'Urso' }, updates: [{ key: 'hitPoints', value: 1 }] };
    expect(read([undone, other]).changes).toEqual([expect.objectContaining({ target: 'Urso', amount: 1 })]);
  });
});

describe('texto', () => {
  const player = { id: 'ana', name: 'Ana', isGM: false };
  it.each([
    ['fala do personagem', { style: 2, speaker: { actor: 'kirito', alias: 'Kirito' } }, 'speech'],
    ['voz do mestre', { style: 1, speaker: { alias: 'Gamemaster' } }, 'narration'],
    ['mestre sem estilo', { speaker: { alias: 'Gamemaster' } }, 'narration'],
    ['jogador fora do personagem', { style: 1, author: player, speaker: { alias: 'Ana' } }, 'speech'],
    ['cartão de outro módulo', { speaker: { alias: 'Dice So Nice!' } }, undefined],
  ])('%s', (_name, data, kind) => {
    expect(readDaggerheartMessage(message({ content: 'Olá', ...data })).kind).toBe(kind);
  });
  it('iniciativa e mensagem vazia', () => {
    expect(readDaggerheartMessage(message({ flavor: 'Cmb 1 rolou a Iniciativa!', rolls: [{ total: 6, formula: '1d20' }], flags: { core: { initiativeRoll: true } } })).kind).toBe('initiative');
    expect(readDaggerheartMessage(message())).toBeNull();
  });
});
