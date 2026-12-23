import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SyncManager } from '../../sync-manager.js';
import { installFoundryGlobals } from '../../sync-manager.test-support.js';
import { DraftSelectorDialog } from '../../draft-selector.js';
import { applyDaggerheartDraft } from './apply-draft.js';
import { newDaggerheartDraft } from './new-draft.js';
import { extraImagePaths, largeImagePaths, plainText, readDaggerheartLive, readDaggerheartSheet, simpleFormula } from './sheet-mapper.js';
import { postDaggerheartRoll } from './site-roll.js';

const formula = (text) => ({ getFormula: () => text });
const item = (id, type, name, system = {}) => ({ id, type, name, img: `icons/${id}.webp`, system });

// Mesma forma do Ator real (daggerheart 2.13.6), com os valores do Kirito.
function makeActor() {
  const items = [
    item('dest', 'feature', 'Destemido', {
      description: '<p>Quando rolar com Medo, você pode <strong>marcar 2 Pontos de Fadiga</strong> para rolar com Esperança em vez disso.</p>',
      granter: { type: 'ancestry' },
      actions: new Map([['a', { cost: [{ key: 'stress', value: 2 }] }]]),
    }),
    item('saber', 'feature', 'Saber é Poder', {
      description: '<p>Você pode <strong>gastar 1 PF</strong> para ter vantagem.</p>',
      granter: { type: 'community' },
      actions: new Map(),
    }),
    item('carta1', 'domainCard', 'Armadura Corporal', { description: '', domain: 'aptidao', type: 'ability', level: 1, recallCost: 0, inVault: false }),
    item('carta2', 'domainCard', 'Delinquente', { description: '', domain: 'aptidao', type: 'ability', level: 1, recallCost: 1, inVault: true }),
    item('bastao', 'weapon', 'Bastão', {
      equipped: true,
      quantity: 1,
      attack: { roll: { trait: 'strength', bonus: 9 }, range: 'melee', damage: { main: { value: formula('@profd10 + 3') } }, getRollData: () => ({ prof: 1 }) },
    }),
    item('band', 'consumable', 'Band-Aid', {
      description: '<p>Limpe 1 Pontos de Vida.</p>',
      quantity: 1,
      actions: new Map([['a', { cost: [{ key: 'quantity', value: 1 }], damage: { resources: { hitPoints: { applyTo: 'hitPoints', value: formula('1') } } } }]]),
    }),
  ];
  const actor = {
    id: 'actor-1',
    name: 'Kirito',
    img: '',
    items,
    flags: { 'arthinfo-fichas-sync': { draftId: 'draft-1' } },
    getFlag: (_scope, key) => actor.flags['arthinfo-fichas-sync'][key],
    system: {
      class: { value: { name: 'Mundano' }, subclass: { name: 'Nenhum' } },
      ancestry: { name: 'Humano' },
      community: { name: 'Acadêmico' },
      domains: ['aptidao'],
      traits: { agility: { value: 2 }, strength: { value: 1 }, finesse: { value: 1 }, instinct: { value: 0 }, presence: { value: 0 }, knowledge: { value: -1 } },
      levelData: { level: { current: 1 } },
      tier: 1,
      evasion: 9,
      proficiency: 1,
      damageThresholds: { major: 1, severe: 2 },
      bonuses: { roll: { bonus: 0 } },
      gold: { coins: 0, handfuls: 1, bags: 0, chests: 0 },
      experiences: { e1: { name: '1', value: 2 } },
      resources: {
        hitPoints: { value: 0, max: 3 }, stress: { value: 0, max: 6 }, hope: { value: 6, max: 6 }, armor: { value: 1, max: 1 },
      },
      usesUnarmed: false,
      updateArmorValue: vi.fn(async ({ value }) => {
        actor.system.resources.armor.value += value;
      }),
    },
    update: vi.fn(async (changes) => {
      for (const [path, value] of Object.entries(changes)) foundry.utils.setProperty(actor, path, value);
    }),
    updateEmbeddedDocuments: vi.fn(async (_type, updates) => {
      for (const { _id, ...changes } of updates) {
        const target = items.find((entry) => entry.id === _id);
        for (const [path, value] of Object.entries(changes)) foundry.utils.setProperty(target, path, value);
      }
    }),
    allApplicableEffects: () => [
      { id: 'passivo', name: 'Flexível', disabled: false, isTemporary: false, statuses: new Set() },
      { id: 'vuln', name: 'Vulnerável', disabled: false, isTemporary: false, statuses: new Set(['vulnerable']) },
    ],
  };
  return actor;
}

const draftOf = (actor, extra = {}) => ({
  id: 'draft-1',
  gameSystem: 'daggerheart',
  updatedAt: '2026-01-01T10:00:00.000Z',
  concept: { name: 'Kirito' },
  daggerheart: { sheet: readDaggerheartSheet(actor, (p) => p), live: readDaggerheartLive(actor) },
  ...extra,
});

beforeEach(() => {
  installFoundryGlobals();
  global.game = {
    system: { id: 'daggerheart', settings: { homebrew: { maxLoadout: 5, maxFear: 12 } } },
    i18n: { localize: (key) => key },
    user: { id: 'gm', isGM: true },
    users: { activeGM: { id: 'gm' } },
    actors: [],
    messages: { contents: [] },
    settings: { get: vi.fn() },
  };
  global.CONFIG = {
    DH: {
      DOMAIN: { allDomains: () => ({ aptidao: { label: 'Aptidão', src: 'dominios/aptidao.webp' } }), cardTypes: { ability: { label: 'Talento' } } },
      GENERAL: { range: { melee: { label: 'Corpo a Corpo' } } },
    },
  };
  global.Roll = { replaceFormulaData: (text, data) => text.replace(/@prof/g, data.prof), safeEval: (text) => Function(`return (${text})`)() };
  global.ChatMessage = { getSpeaker: () => ({}), create: vi.fn(async () => ({})) };
});

describe('leitura do Ator', () => {
  const read = (actor) => readDaggerheartSheet(actor, (path) => path);

  it('Sacrifício Glorioso: avisa do crítico garantido e mostra o efeito', () => {
    const actor = makeActor();
    expect(read(actor).guaranteedCritical).toBeUndefined();
    const effect = { id: 'g', name: 'Sacrifício Glorioso', img: '', statuses: new Set(), isSuppressed: false, disabled: false, system: { changes: [{ key: 'system.rules.roll.guaranteedCritical', value: 1 }] } };
    actor.appliedEffects = [effect];
    actor.system.scars = 2;
    expect(read(actor)).toMatchObject({ guaranteedCritical: true, scars: 2 });
  });

  it('carta com teste de conjuração vira um teste dela, com o atributo da subclasse', () => {
    const actor = makeActor();
    const cast = { roll: { type: 'spellcast', trait: null, bonus: 0 }, range: 'melee', damage: { main: { value: formula('@profd8 + 2') } }, getRollData: () => ({ prof: 1 }) };
    actor.items.push(item('raio', 'domainCard', 'Raio Luminoso', { domain: 'codice', type: 'spell', level: 1, recallCost: 1, actions: new Map([['a', cast]]) }));
    actor.system.resolveTrait = (trait) => (trait === 'spellcast' ? null : trait);
    expect(read(actor).attacks.some(({ id }) => id === 'raio')).toBe(false);
    actor.system.resolveTrait = (trait) => (trait === 'spellcast' ? 'agility' : trait);
    expect(read(actor).attacks.find(({ id }) => id === 'raio')).toMatchObject({ name: 'Raio Luminoso', trait: 'agility', bonus: 2, damage: '1d8 + 2', cast: true });
  });

  it('efeito ativo entra no ataque e no dano só da arma dele', () => {
    const actor = makeActor();
    class Effect {
      static getChangeValue = (_actor, change) => change.value;
      constructor(changes, extra = {}) {
        Object.assign(this, { id: 'x', name: 'x', statuses: new Set(), ...extra });
        this.system = { changes, testConditionals: extra.test ?? (() => true) };
      }
    }
    const change = (key, value, type = 'add') => ({ key: `system.bonuses.${key}`, value, type });
    actor.allApplicableEffects = () => [
      new Effect([change('damage.bonus', 2), change('roll.bonus', 1)]),
      new Effect([change('damage.dice', '1d4')]),
      new Effect([change('damage.bonus', 1, 'subtract')]),
      new Effect([change('damage.bonus', 50)], { disabled: true }),
      new Effect([change('damage.bonus', 70)], { test: () => false }),
    ];
    expect(read(actor).attacks[0]).toMatchObject({ bonus: 2, damage: '1d10 + 3 + 2 + 1d4 - 1' });
  });

  it('mundo sem limite de cartas manda null, e os dados de Dualidade vêm do Ator', () => {
    const actor = makeActor();
    expect(read(actor)).toMatchObject({ loadout: 5, dice: { hope: 12, fear: 12 } });
    actor.system.rules = { dualityRoll: { defaultHopeDice: 20, defaultFearDice: 12 } };
    for (const none of [0, Infinity]) {
      game.system.settings.homebrew.maxLoadout = none;
      expect(read(actor)).toMatchObject({ loadout: null, dice: { hope: 20, fear: 12 } });
    }
  });

  it.each([
    ['Você pode marcar 1 Ponto de Fadiga para agir.', [{ key: 'stress', value: 1 }]],
    ['Ao acertar um alvo, você pode marcar 1 Fadiga.', [{ key: 'stress', value: 1 }]],
    ['Marque uma Fadiga para empurrar.', [{ key: 'stress', value: 1 }]],
    ['Em um sucesso, o alvo deve marcar 1 Ponto de Fadiga.', []],
    ['O inimigo deve marcar 1 Fadiga. Você pode gastar 2 Esperança.', [{ key: 'hope', value: 2 }]],
  ])('custo escrito no texto: %s', (description, cost) => {
    const actor = makeActor();
    actor.items = [item('f', 'feature', 'F', { description })];
    expect(read(actor).features[0].cost).toEqual(cost);
  });

  it.each([
    ['(1 + 2)d8 + 2 * 3', '3d8 + 6'],
    ['1d8 + -1', '1d8 - 1'],
    ['2d6kh + 1', '2d6kh + 1'],
    ['1d8 + 3', '1d8 + 3'],
  ])('fórmula %s vira %s', (from, to) => expect(simpleFormula(from)).toBe(to));

  it('arte da carta e símbolo do domínio vêm do Foundry', () => {
    const actor = makeActor();
    const card = readDaggerheartSheet(actor, (path) => `ref:${path}`).cards[0];
    const { img } = [...actor.items].find((entry) => entry.type === 'domainCard');
    expect(card).toMatchObject({ img: `ref:${img}`, domainImg: 'ref:dominios/aptidao.webp' });
    expect(extraImagePaths(actor)).toContain('dominios/aptidao.webp');
    expect(largeImagePaths(actor)).toContain(img);
  });

  it('traz os valores prontos e os nomes do Foundry', () => {
    const sheet = readDaggerheartSheet(makeActor(), (path) => `ref:${path}`);
    expect(sheet).toMatchObject({
      className: 'Mundano',
      ancestry: 'Humano',
      domains: [{ id: 'aptidao', label: 'Aptidão', img: 'ref:dominios/aptidao.webp' }],
      evasion: 9,
      max: { hitPoints: 3, stress: 6, hope: 6, armor: 1 },
      attacks: [{ id: 'bastao', trait: 'strength', range: 'Corpo a Corpo', bonus: 1, damage: '1d10 + 3', img: 'ref:icons/bastao.webp' }],
    });
    expect(sheet.effects.map((effect) => effect.id)).toEqual(['vuln']);
  });

  it('acha o custo na ação e, sem ela, no texto', () => {
    const { features } = readDaggerheartSheet(makeActor(), (p) => p);
    expect(features.map(({ name, groupName, cost }) => [name, groupName, cost])).toEqual([
      ['Destemido', 'Humano', [{ key: 'stress', value: 2 }]],
      ['Saber é Poder', 'Acadêmico', [{ key: 'stress', value: 1 }]],
    ]);
  });

  it('diz o que o consumível cura', () => {
    const { inventory } = readDaggerheartSheet(makeActor(), (p) => p);
    expect(inventory.find((entry) => entry.id === 'band').use).toEqual({ resource: 'hitPoints', formula: '1' });
  });

  it('limpa o HTML da descrição', () => {
    expect(plainText('<p>A &amp; B</p><p>veja @UUID[Item.x]{Bola} e [[/r 1d6]]{1d6}</p><ul><li>um</li></ul>')).toBe('A & B\nveja Bola e 1d6\n• um');
    expect(plainText('&lt;img onerror=x&gt;')).toBe('<img onerror=x>');
  });
});

describe('ficha do site no Ator', () => {
  it('ficha nova, sem marcas, não zera o Ator', async () => {
    const actor = makeActor();
    await applyDaggerheartDraft(actor, newDaggerheartDraft(actor), null);
    expect(actor.update).not.toHaveBeenCalled();
    expect(actor.system.updateArmorValue).not.toHaveBeenCalled();
  });

  it('escreve só o que o site mudou, dentro do limite', async () => {
    const actor = makeActor();
    const previous = draftOf(actor);
    const next = structuredClone(previous);
    next.daggerheart.live.marks = { hitPoints: 9, stress: 0, hope: 6, armor: 0 };
    next.daggerheart.live.vault = ['carta1'];
    next.daggerheart.live.stock.band = 0;
    actor.system.resources.stress.value = 4; // edição do Foundry ainda na fila
    await applyDaggerheartDraft(actor, next, previous);
    expect(actor.update).toHaveBeenCalledWith({ 'system.resources.hitPoints.value': 3 });
    expect(actor.system.updateArmorValue).toHaveBeenCalledWith({ value: -1 });
    expect(actor.updateEmbeddedDocuments).toHaveBeenCalledWith('Item', [
      { _id: 'carta1', 'system.inVault': true },
      { _id: 'carta2', 'system.inVault': false },
      { _id: 'band', 'system.quantity': 0 },
    ]);
  });

  it('só o mestre ativo escreve', async () => {
    game.users.activeGM = { id: 'outro' };
    const actor = makeActor();
    const next = draftOf(actor);
    next.daggerheart.live.marks.armor = 0;
    await applyDaggerheartDraft(actor, next, null);
    expect(actor.system.updateArmorValue).not.toHaveBeenCalled();
  });
});

describe('SyncManager num mundo de Daggerheart', () => {
  function setup() {
    const actor = makeActor();
    const patches = [];
    const apiClient = {
      patchDraft: vi.fn(async (_id, patch) => {
        patches.push(patch);
        const { applyPatchLocally } = await import('../../draft-diff.js');
        return { ...applyPatchLocally(manager.lastKnownDraft.get(actor.id), patch), updatedAt: '2026-01-01T10:01:00.000Z' };
      }),
      saveDraft: vi.fn(),
      missingImages: vi.fn(async () => []),
    };
    const manager = new SyncManager(apiClient);
    manager._ensureImages = vi.fn();
    // Base como a ficha fica depois da primeira sincronização.
    const base = draftOf(actor);
    manager._overlayActorOntoDraft(actor, base);
    manager.lastKnownDraft.set(actor.id, base);
    manager.lastAppliedDraft.set(actor.id, base);
    return { actor, apiClient, manager, patches };
  }

  it('Ator igual à ficha não envia nada', async () => {
    const { actor, apiClient, manager } = setup();
    await manager._executeActorUpdate(actor, 'draft-1');
    await manager._executeItemUpdate(actor, 'draft-1');
    expect(apiClient.patchDraft).not.toHaveBeenCalled();
    expect(apiClient.saveDraft).not.toHaveBeenCalled();
  });

  it('marcar Fadiga no Foundry envia só a marca', async () => {
    const { actor, manager, patches } = setup();
    actor.system.resources.stress.value = 2;
    await manager._executeActorUpdate(actor, 'draft-1');
    expect(patches).toEqual([{ set: { 'daggerheart.live.marks.stress': 2 } }]);
  });

  it('marca do site chega ao Ator e não volta como edição', async () => {
    const { actor, apiClient, manager } = setup();
    manager.handleActorUpdate = vi.fn();
    const next = structuredClone(manager.lastKnownDraft.get(actor.id));
    next.daggerheart.live.marks.hitPoints = 2;
    manager.lastKnownDraft.set(actor.id, next);
    await manager._queueRemoteApply(actor);
    expect(actor.system.resources.hitPoints.value).toBe(2);
    expect(manager.handleActorUpdate).toHaveBeenCalledOnce();
    await manager._executeActorUpdate(actor, 'draft-1');
    expect(apiClient.patchDraft).not.toHaveBeenCalled();
  });
});

describe('rolagem no chat', () => {
  const roll = { id: 'r1', kind: 'duality', label: 'Agilidade', dieSize: 12, diceCount: 2, dice: [3, 9], modifier: 2, total: 14 };
  beforeEach(() => {
    global.ui.resources = { updateFear: vi.fn() };
  });
  const withFear = (gm) =>
    game.settings.get.mockImplementation((_scope, key) => (key === 'Automation' ? { hopeFear: { gm } } : 4));

  it('diz se saiu com Esperança ou com Medo', async () => {
    withFear(false);
    await postDaggerheartRoll(makeActor(), roll);
    expect(ChatMessage.create.mock.calls[0][0].flavor).toContain('Agilidade. Esperança 3, Medo 9: com Medo');
    expect(ui.resources.updateFear).not.toHaveBeenCalled();
  });

  it('com a automação ligada soma Medo, e a troca devolve', async () => {
    withFear(true);
    await postDaggerheartRoll(makeActor(), roll);
    expect(ui.resources.updateFear).toHaveBeenLastCalledWith(5);
    await postDaggerheartRoll(makeActor(), { ...roll, id: 'r1:flip', dice: [9, 3], flipOf: 'r1' });
    expect(ui.resources.updateFear).toHaveBeenLastCalledWith(3);
  });

  it('crítico garantido não gera Medo e sai como crítico', async () => {
    withFear(true);
    await postDaggerheartRoll(makeActor(), { ...roll, critical: true });
    const { flavor, flags } = ChatMessage.create.mock.calls[0][0];
    expect(flavor).toContain('Esperança 3, Medo 9: crítico');
    expect(flags['arthinfo-fichas-sync'].critical).toBe(true);
    expect(ui.resources.updateFear).not.toHaveBeenCalled();
  });

  it('com o Medo no máximo, a troca não tira um Medo que não entrou', async () => {
    game.settings.get.mockImplementation((_scope, key) => (key === 'Automation' ? { hopeFear: { gm: true } } : 12));
    await postDaggerheartRoll(makeActor(), roll);
    const flags = ChatMessage.create.mock.calls[0][0].flags;
    expect(flags['arthinfo-fichas-sync'].fearAdded).toBe(false);
    ui.resources.updateFear.mockClear();
    game.messages.contents = [{ flags, getFlag: (scope, key) => flags[scope]?.[key] }];
    await postDaggerheartRoll(makeActor(), { ...roll, id: 'r1:flip', dice: [9, 3], flipOf: 'r1' });
    expect(ui.resources.updateFear).not.toHaveBeenCalled();
  });

  it('teste de reação não gera Medo, e o que entrou no total aparece', async () => {
    withFear(true);
    await postDaggerheartRoll(makeActor(), { ...roll, reaction: true, note: 'vantagem +4' });
    const { flavor } = ChatMessage.create.mock.calls[0][0];
    expect(flavor).toContain('Esperança 3, Medo 9. Inclui vantagem +4');
    expect(flavor).not.toContain('com Medo');
    expect(ui.resources.updateFear).not.toHaveBeenCalled();
  });

  it('rolagem só para o mestre vai sussurrada para mestres e donos', async () => {
    withFear(false);
    const before = game.users;
    const users = [{ id: 'gm', isGM: true }, { id: 'dono' }, { id: 'outro' }];
    game.users = Object.assign(users, { activeGM: before.activeGM });
    const actor = Object.assign(makeActor(), { testUserPermission: (user) => user.id === 'dono' });
    await postDaggerheartRoll(actor, { ...roll, private: true });
    // Rolada pelo mestre: o dono do Ator não vê.
    await postDaggerheartRoll(actor, { ...roll, id: 'r2', private: true, gmOnly: true });
    game.users = before;
    expect(ChatMessage.create.mock.calls[0][0].whisper).toEqual(['gm', 'dono']);
    expect(ChatMessage.create.mock.calls[1][0].whisper).toEqual(['gm']);
  });

  it('dados de tamanhos diferentes mostram a conta certa', async () => {
    withFear(false);
    await postDaggerheartRoll(makeActor(), { ...roll, dieSize: 0, formula: '1d10 + 1d12 + 2' });
    expect(ChatMessage.create.mock.calls[0][0].content).toContain('1d10 + 1d12 + 2');
    expect(ChatMessage.create.mock.calls[0][0].whisper).toBeUndefined();
  });

  it('rolagem já publicada não soma Medo de novo', async () => {
    withFear(true);
    game.messages.contents = [{ getFlag: (_s, key) => (key === 'rollId' ? 'r1' : undefined), flags: { 'arthinfo-fichas-sync': { rollId: 'r1' } } }];
    await postDaggerheartRoll(makeActor(), roll);
    expect(ui.resources.updateFear).not.toHaveBeenCalled();
  });
});

describe('criar a ficha pelo Ator', () => {
  it('cria no site como Daggerheart e vincula', async () => {
    const wait = vi.fn(async () => null);
    global.foundry.applications = { api: { DialogV2: { wait } } };
    const actor = makeActor();
    actor.setFlag = vi.fn();
    const apiClient = { listDrafts: async () => [], saveDraft: vi.fn(async () => ({})) };
    const manager = { startListening: vi.fn() };
    await new DraftSelectorDialog(apiClient, actor, manager, { newDraft: newDaggerheartDraft }).render();
    await wait.mock.calls[0][0].buttons.find((button) => button.action === 'create').callback();
    const [id, draft] = apiClient.saveDraft.mock.calls[0];
    expect(draft).toMatchObject({ id, title: 'Kirito', gameSystem: 'daggerheart' });
    expect(draft.daggerheart).toBeUndefined();
    expect(actor.setFlag).toHaveBeenCalledWith('arthinfo-fichas-sync', 'draftId', id);
    expect(manager.startListening).toHaveBeenCalledWith(actor);
  });
});
