import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LEGACY_MODULE_ID, MODULE_ID } from './module-id.js';
import { SyncManager, debounceByActor, newerDraft } from './sync-manager.js';
import { UNSUPPORTED } from './draft-diff.js';

function getProperty(object, path) {
  return path.split('.').reduce((value, key) => (value === undefined || value === null ? undefined : value[key]), object);
}

function setProperty(object, path, value) {
  const keys = path.split('.');
  const last = keys.pop();
  const target = keys.reduce((current, key) => {
    if (current[key] === undefined) current[key] = {};
    return current[key];
  }, object);
  target[last] = value;
  return object;
}

beforeEach(() => {
  global.foundry = {
    utils: {
      getProperty,
      setProperty,
      deepClone: (value) => JSON.parse(JSON.stringify(value)),
    },
  };
  global.ui = { notifications: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } };
});

function makeActor() {
  return {
    id: 'actor-1',
    system: {
      abilities: {
        str: { value: 10, proficient: 0 },
        dex: { value: 10, proficient: 0 },
        con: { value: 10, proficient: 0 },
        int: { value: 10, proficient: 0 },
        wis: { value: 10, proficient: 0 },
        cha: { value: 10, proficient: 0 },
      },
      attributes: { hp: { max: 12, value: 12, temp: 0 }, movement: { walk: 30, units: 'ft' } },
      skills: {},
    },
    update: vi.fn(async () => undefined),
  };
}

describe('SyncManager._applyRemoteDraft — hp.max é Foundry -> site só (não corrige de volta)', () => {
  it('não escreve system.attributes.hp.max de volta no Ator mesmo quando o draft remoto traz um valor diferente', async () => {
    const actor = makeActor();
    const manager = new SyncManager({});

    // Site calculou (errado ou não) um maxHp diferente do que o Ator já tem
    // — não deve viajar de volta pro Foundry, que é quem manda nesse valor.
    await manager._applyRemoteDraft(actor, { derivedStats: { maxHp: 2, currentHp: 12 } });

    expect(actor.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ 'system.attributes.hp.max': expect.anything() }),
    );
  });

  it('continua escrevendo hp.value (dano sofrido) e hp.temp de volta no Ator normalmente', async () => {
    const actor = makeActor();
    const manager = new SyncManager({});

    await manager._applyRemoteDraft(actor, { derivedStats: { currentHp: 5, tempHp: 3 } });

    expect(actor.update).toHaveBeenCalledWith(
      expect.objectContaining({
        'system.attributes.hp.value': 5,
        'system.attributes.hp.temp': 3,
      }),
    );
    const updateCall = actor.update.mock.calls[0][0];
    expect(updateCall).not.toHaveProperty('system.attributes.hp.max');
  });

  it('não zera o Ator com o hp.value de um rascunho cujo maxHp é 0 (FDD-90)', async () => {
    const actor = makeActor();
    const manager = new SyncManager({});

    await manager._applyRemoteDraft(actor, { derivedStats: { maxHp: 0, currentHp: 0 } });

    for (const call of actor.update.mock.calls) {
      expect(call[0]).not.toHaveProperty('system.attributes.hp.value');
    }
  });
});

describe('SyncManager._applyRemoteDraft — deslocamento é Foundry -> site só (FDD-47)', () => {
  it('não escreve system.attributes.movement.walk de volta no Ator mesmo com um valor diferente no draft remoto', async () => {
    const actor = makeActor();
    const manager = new SyncManager({});

    // identity.movementSpeed pode vir de uma edição manual antiga do builder
    // (personagem sem Ator vinculado) — não deve sobrescrever o walk que o
    // dnd5e já calculou (raça + efeito ativo + item), mesma regra do hp.max.
    await manager._applyRemoteDraft(actor, { identity: { movementSpeed: 25 } });

    expect(actor.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ 'system.attributes.movement.walk': expect.anything() }),
    );
  });
});

describe('SyncManager — nome do personagem sincroniza nos dois sentidos', () => {
  it('site -> Foundry: renomeia o Ator pro concept.name da ficha', async () => {
    const actor = makeActor();
    actor.name = 'Personagem';
    const manager = new SyncManager({});

    await manager._applyRemoteDraft(actor, { concept: { name: 'Karon' } });

    expect(actor.update).toHaveBeenCalledWith(expect.objectContaining({ name: 'Karon' }));
  });

  it('site -> Foundry: nome em branco na ficha nunca vira nome do Ator', async () => {
    const actor = makeActor();
    actor.name = 'Personagem';
    const manager = new SyncManager({});

    await manager._applyRemoteDraft(actor, { concept: { name: '   ' } });

    const updates = actor.update.mock.calls.map((call) => call[0]);
    expect(updates.some((update) => 'name' in update)).toBe(false);
  });

  it('site -> Foundry: não reescreve o nome quando já é igual', async () => {
    const actor = makeActor();
    actor.name = 'Karon';
    const manager = new SyncManager({});

    await manager._applyRemoteDraft(actor, { concept: { name: 'Karon' } });

    const updates = actor.update.mock.calls.map((call) => call[0]);
    expect(updates.some((update) => 'name' in update)).toBe(false);
  });

  it('Foundry -> site: o overlay do Ator grava o nome atual em concept.name', () => {
    const actor = makeActor();
    actor.name = 'Karon Renomeado';
    actor.img = '';
    actor.classes = {};
    actor.items = [];
    const manager = new SyncManager({});
    const base = { concept: { name: 'Karon', portraitUrl: 'x' }, identity: {} };

    manager._overlayActorOntoDraft(actor, base);

    expect(base.concept.name).toBe('Karon Renomeado');
  });
});

describe('SyncManager._executeActorUpdate — If-Match / 409 (FDD-35)', () => {
  function conflict(current) {
    return Object.assign(new Error('Ficha foi modificada por outra origem desde a última leitura.'), {
      status: 409,
      current,
    });
  }

  it('manda o updatedAt da última cópia conhecida e reaplica HP do Ator em cima do draft do 409', async () => {
    const actor = makeActor();
    actor.name = 'Lyra';
    actor.img = '';
    actor.system.attributes.hp.value = 7;

    const stale = {
      id: 'draft-1',
      updatedAt: '2026-01-01T10:00:00.000Z',
      concept: { name: 'Lyra' },
      derivedStats: { currentHp: 12, maxHp: 12 },
    };
    const fromSite = {
      id: 'draft-1',
      updatedAt: '2026-01-01T10:05:00.000Z',
      concept: { name: 'Lyra' },
      proficiencies: { skills: { athletics: true } },
      derivedStats: { currentHp: 12, maxHp: 12 },
    };
    const saved = {
      ...fromSite,
      updatedAt: '2026-01-01T10:06:00.000Z',
      derivedStats: { currentHp: 7, maxHp: 12 },
    };

    const apiClient = {
      saveDraft: vi.fn().mockRejectedValueOnce(conflict(fromSite)).mockResolvedValueOnce(saved),
    };
    const manager = new SyncManager(apiClient);
    manager.lastKnownDraft.set(actor.id, stale);

    await manager._executeActorUpdate(actor, 'draft-1');

    expect(apiClient.saveDraft).toHaveBeenCalledTimes(2);
    expect(apiClient.saveDraft.mock.calls[0][1].updatedAt).toBe('2026-01-01T10:00:00.000Z');
    const retryPayload = apiClient.saveDraft.mock.calls[1][1];
    expect(retryPayload.updatedAt).toBe('2026-01-01T10:05:00.000Z');
    expect(retryPayload.proficiencies.skills.athletics).toBe(true);
    expect(retryPayload.derivedStats.currentHp).toBe(7);
    expect(manager.lastKnownDraft.get(actor.id)).toEqual(saved);
    expect(ui.notifications.error).not.toHaveBeenCalled();
  });

  it('não tenta de novo sem current no 409 — avisa e relança', async () => {
    const actor = makeActor();
    actor.name = 'Lyra';
    actor.img = '';
    const apiClient = {
      saveDraft: vi.fn().mockRejectedValueOnce(conflict(null)),
    };
    const manager = new SyncManager(apiClient);
    manager.lastKnownDraft.set(actor.id, {
      id: 'draft-1',
      updatedAt: '2026-01-01T10:00:00.000Z',
      derivedStats: { currentHp: 12 },
    });

    await expect(manager._executeActorUpdate(actor, 'draft-1')).rejects.toMatchObject({ status: 409 });
    expect(apiClient.saveDraft).toHaveBeenCalledTimes(1);
    expect(ui.notifications.error).toHaveBeenCalled();
  });
});

describe('SyncManager — escrita parcial por PATCH (FDD-78)', () => {
  function syncedSetup(apiClient) {
    const actor = makeActor();
    actor.name = 'Lyra';
    actor.img = '';
    actor.classes = {};
    actor.items = [];
    const manager = new SyncManager(apiClient);
    // Base já sincronizada: o overlay do Ator em cima dela não muda nada.
    const synced = {
      id: 'draft-1',
      updatedAt: 't0',
      concept: { name: 'Lyra', heroStatement: 'só do site' },
      identity: {},
      description: {},
      equipment: { armorId: 'cota' },
      items: [],
    };
    manager._overlayActorOntoDraft(actor, synced);
    manager._overlayItemsOntoDraft(actor, synced);
    manager.lastKnownDraft.set(actor.id, synced);
    return { actor, manager, synced };
  }

  function apiMock(overrides = {}) {
    return {
      saveDraft: vi.fn(async (_id, payload) => ({ ...payload, updatedAt: 'tPut' })),
      patchDraft: vi.fn(async (_id, _patch, ifMatch) => ({ id: 'draft-1', updatedAt: `after-${ifMatch}` })),
      ...overrides,
    };
  }

  it('manda só o HP que mudou, com o updatedAt da base, e não reenvia items', async () => {
    const api = apiMock();
    const { actor, manager } = syncedSetup(api);
    actor.system.attributes.hp.value = 7;

    await manager._executeActorUpdate(actor, 'draft-1');

    expect(api.saveDraft).not.toHaveBeenCalled();
    expect(api.patchDraft).toHaveBeenCalledTimes(1);
    const [id, patch, ifMatch] = api.patchDraft.mock.calls[0];
    expect(id).toBe('draft-1');
    expect(patch).toEqual({ set: { 'derivedStats.currentHp': 7 } });
    expect(ifMatch).toBe('t0');
    expect(manager.lastKnownDraft.get(actor.id).updatedAt).toBe('after-t0');
  });

  it('não chama a API quando o Ator não mudou nada', async () => {
    const api = apiMock();
    const { actor, manager } = syncedSetup(api);

    await manager._executeActorUpdate(actor, 'draft-1');
    await manager._executeItemUpdate(actor, 'draft-1');

    expect(api.patchDraft).not.toHaveBeenCalled();
    expect(api.saveDraft).not.toHaveBeenCalled();
  });

  it('no 409 troca a base pelo current, recalcula o patch e preserva o que o site mudou', async () => {
    const conflict = Object.assign(new Error('conflito'), {
      status: 409,
      current: { id: 'draft-1', updatedAt: 't5', concept: { name: 'Lyra', heroStatement: 'editado no site' }, identity: {}, description: {}, equipment: { armorId: 'cota' }, items: [] },
    });
    const api = apiMock();
    api.patchDraft = vi
      .fn()
      .mockRejectedValueOnce(conflict)
      .mockResolvedValueOnce({ id: 'draft-1', updatedAt: 't6' });
    const { actor, manager } = syncedSetup(api);
    actor.system.attributes.hp.value = 3;

    await manager._executeActorUpdate(actor, 'draft-1');

    expect(api.patchDraft).toHaveBeenCalledTimes(2);
    const retry = api.patchDraft.mock.calls[1];
    expect(retry[2]).toBe('t5');
    // O current não tem nenhum dos campos do overlay (traits, foundryIdentity...),
    // então o patch do retry leva mais que o HP — e ainda assim nunca o heroStatement.
    expect(retry[1].set['derivedStats.currentHp']).toBe(3);
    expect(JSON.stringify(retry[1])).not.toContain('heroStatement');
    expect(manager.lastKnownDraft.get(actor.id).updatedAt).toBe('t6');
    expect(api.saveDraft).not.toHaveBeenCalled();
  });

  it('item novo no Ator vira upsert por _id', async () => {
    const api = apiMock();
    const { actor, manager } = syncedSetup(api);
    actor.items = [
      {
        id: 'it1',
        name: 'Corda',
        type: 'loot',
        img: '',
        getFlag: () => undefined,
        toObject: () => ({ _id: 'it1', name: 'Corda', type: 'loot', img: '', system: {} }),
      },
    ];

    await manager._executeItemUpdate(actor, 'draft-1');

    const patch = api.patchDraft.mock.calls[0][1];
    expect(patch.lists.items.upsert.map((i) => i._id)).toEqual(['it1']);
    expect(patch.lists.items.remove).toEqual([]);
    expect(api.saveDraft).not.toHaveBeenCalled();
  });

  it('API antiga (404 genérico): cai no PUT e não tenta PATCH de novo', async () => {
    const oldApi = Object.assign(new Error('HTTP 404'), { status: 404 });
    const api = apiMock({ patchDraft: vi.fn().mockRejectedValue(oldApi) });
    const { actor, manager } = syncedSetup(api);
    actor.system.attributes.hp.value = 7;

    await manager._executeActorUpdate(actor, 'draft-1');
    actor.system.attributes.hp.value = 6;
    await manager._executeActorUpdate(actor, 'draft-1');

    expect(api.patchDraft).toHaveBeenCalledTimes(1);
    expect(api.saveDraft).toHaveBeenCalledTimes(2);
    expect(api.saveDraft.mock.calls[0][1].derivedStats.currentHp).toBe(7);
  });

  it('ficha apagada (404 DRAFT_NOT_FOUND) não é recriada por PUT', async () => {
    const gone = Object.assign(new Error('Ficha não encontrada.'), { status: 404, code: 'DRAFT_NOT_FOUND' });
    const api = apiMock({ patchDraft: vi.fn().mockRejectedValue(gone) });
    const { actor, manager } = syncedSetup(api);
    actor.system.attributes.hp.value = 7;

    await expect(manager._executeActorUpdate(actor, 'draft-1')).rejects.toMatchObject({ status: 404 });
    expect(api.saveDraft).not.toHaveBeenCalled();
  });

  it('patch recusado (400) cai no PUT inteiro', async () => {
    const refused = Object.assign(new Error('caminho não permitido'), { status: 400 });
    const api = apiMock({ patchDraft: vi.fn().mockRejectedValue(refused) });
    const { actor, manager } = syncedSetup(api);
    actor.system.attributes.hp.value = 7;

    await manager._executeActorUpdate(actor, 'draft-1');

    expect(api.saveDraft).toHaveBeenCalledTimes(1);
    expect(api.saveDraft.mock.calls[0][1].derivedStats.currentHp).toBe(7);
  });

  it('mudança fora da allowlist vai por PUT sem tentar PATCH', async () => {
    const api = apiMock();
    const { actor, manager } = syncedSetup(api);
    manager.lastKnownDraft.get(actor.id).description = undefined; // overlay recria description {}: diff fora da allowlist
    actor.system.attributes.hp.value = 7;

    await manager._executeActorUpdate(actor, 'draft-1');

    expect(api.patchDraft).not.toHaveBeenCalled();
    expect(api.saveDraft).toHaveBeenCalledTimes(1);
  });

  it('401/403/500 não viram PUT: sobem para o aviso de erro', async () => {
    for (const status of [401, 403, 500]) {
      const api = apiMock({ patchDraft: vi.fn().mockRejectedValue(Object.assign(new Error('x'), { status })) });
      const { actor, manager } = syncedSetup(api);
      actor.system.attributes.hp.value = 7;
      await expect(manager._executeActorUpdate(actor, 'draft-1')).rejects.toMatchObject({ status });
      expect(api.saveDraft).not.toHaveBeenCalled();
    }
  });
});

describe('SyncManager — PUTs do mesmo Ator em fila (FDD-36)', () => {
  function makeSyncActor() {
    const actor = makeActor();
    actor.name = 'Lyra';
    actor.img = '';
    actor.classes = {};
    actor.items = [];
    return actor;
  }

  it('o PUT de itens parte do draft que o PUT do Ator acabou de salvar, sem rodar em paralelo', async () => {
    const actor = makeSyncActor();
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const bases = [];
    let inFlight = 0;
    let maxInFlight = 0;
    const apiClient = {
      saveDraft: vi.fn(async (_id, payload) => {
        bases.push(payload.updatedAt);
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        if (bases.length === 1) await gate;
        inFlight -= 1;
        return { ...payload, updatedAt: `t${bases.length}` };
      }),
    };
    const manager = new SyncManager(apiClient);
    manager.lastKnownDraft.set(actor.id, { id: 'draft-1', updatedAt: 't0', concept: { name: 'Lyra' } });

    const first = manager._executeActorUpdate(actor, 'draft-1');
    const second = manager._executeItemUpdate(actor, 'draft-1');
    await Promise.resolve();
    release();
    await Promise.all([first, second]);

    expect(maxInFlight).toBe(1);
    expect(bases).toEqual(['t0', 't1']);
    expect(manager.lastKnownDraft.get(actor.id).updatedAt).toBe('t2');
  });

  it('um PUT que falha não trava a fila: o próximo ainda roda', async () => {
    const actor = makeSyncActor();
    const apiClient = {
      saveDraft: vi.fn()
        .mockRejectedValueOnce(new Error('rede'))
        .mockResolvedValueOnce({ id: 'draft-1', updatedAt: 't1' }),
    };
    const manager = new SyncManager(apiClient);
    manager.lastKnownDraft.set(actor.id, { id: 'draft-1', updatedAt: 't0' });

    const first = manager._executeActorUpdate(actor, 'draft-1');
    const second = manager._executeItemUpdate(actor, 'draft-1');

    await expect(first).rejects.toThrow('rede');
    await expect(second).resolves.toBeUndefined();
    expect(apiClient.saveDraft).toHaveBeenCalledTimes(2);
  });
});

describe('SyncManager.startListening — evento roll', () => {
  it('não trata payload de roll como atualização de ficha', async () => {
    global.game = { user: { isGM: true }, messages: { contents: [] } };
    global.ChatMessage = {
      getSpeaker: vi.fn(() => ({ alias: 'Karon' })),
      create: vi.fn(async () => ({})),
    };

    const actor = {
      ...makeActor(),
      name: 'Karon',
      getFlag: () => 'draft-1',
    };
    let onMessage;
    const initialDraft = { id: 'draft-1', derivedStats: { currentHp: 12 } };
    const apiClient = {
      clientId: 'foundry-client',
      getDraft: vi.fn().mockResolvedValue(initialDraft),
      openStream: vi.fn(async (_id, handler) => {
        onMessage = handler;
        return { close: vi.fn() };
      }),
    };
    const manager = new SyncManager(apiClient);
    manager._applyRemoteDraft = vi.fn();
    manager._executeActorUpdate = vi.fn();
    manager._executeItemUpdate = vi.fn();

    await manager.startListening(actor);
    expect(manager.lastKnownDraft.get('actor-1')).toEqual(initialDraft);

    await onMessage({
      draftId: 'draft-1',
      roll: { id: 'roll-1', kind: 'damage', label: 'Chama Sagrada (dano)', total: 5, dice: [5] },
      sourceClientId: 'site',
    });

    expect(manager.lastKnownDraft.get('actor-1')).toEqual(initialDraft);
    expect(manager._applyRemoteDraft).toHaveBeenCalledTimes(1);
    expect(ChatMessage.create).toHaveBeenCalledWith(
      expect.objectContaining({
        flags: { 'arthinfo-fichas-sync': { rollId: 'roll-1', kind: 'damage' } },
      }),
    );
  });
});

describe('SyncManager.startListening — evento item-equip', () => {
  it('não trata payload de item-equip como atualização de ficha, aplica no item do Ator', async () => {
    global.game = { user: { id: 'gm-1' }, users: { activeGM: { id: 'gm-1' } } };

    const weapon = {
      id: 'weapon-1',
      system: { equipped: false },
      getFlag: vi.fn(() => undefined),
      update: vi.fn(async () => ({})),
    };
    const actor = {
      ...makeActor(),
      name: 'Karon',
      items: [weapon],
      getFlag: () => 'draft-1',
    };
    let onMessage;
    const initialDraft = { id: 'draft-1', derivedStats: { currentHp: 12 } };
    const apiClient = {
      clientId: 'foundry-client',
      getDraft: vi.fn().mockResolvedValue(initialDraft),
      openStream: vi.fn(async (_id, handler) => {
        onMessage = handler;
        return { close: vi.fn() };
      }),
    };
    const manager = new SyncManager(apiClient);
    manager._applyRemoteDraft = vi.fn();
    manager._executeActorUpdate = vi.fn();
    manager._executeItemUpdate = vi.fn();

    await manager.startListening(actor);

    await onMessage({
      draftId: 'draft-1',
      itemEquip: { itemId: 'weapon-1', equipped: true },
      sourceClientId: 'site',
    });

    expect(weapon.update).toHaveBeenCalledWith({ 'system.equipped': true });
    // _applyRemoteDraft já foi chamado 1x no startListening (aplica o draft
    // inicial) — a mensagem item-equip não deve gerar uma 2ª chamada, ela
    // não é uma atualização de ficha.
    expect(manager._applyRemoteDraft).toHaveBeenCalledTimes(1);
  });
});

describe('SyncManager.startListening — evento item-cast', () => {
  it('não trata payload de item-cast como atualização de ficha, aplica no item/Ator', async () => {
    global.game = { user: { id: 'gm-1' }, users: { activeGM: { id: 'gm-1' } } };

    const spell = {
      id: 'spell-1',
      name: 'Armadura de Mago',
      system: { uses: { spent: 0, max: 1 } },
      getFlag: vi.fn(() => undefined),
      update: vi.fn(async () => ({})),
    };
    const actor = {
      ...makeActor(),
      name: 'Karon',
      items: [spell],
      system: { ...makeActor().system, spells: { spell1: { value: 2, max: 4 } } },
      getFlag: () => 'draft-1',
    };
    let onMessage;
    const initialDraft = { id: 'draft-1', derivedStats: { currentHp: 12 } };
    const apiClient = {
      clientId: 'foundry-client',
      getDraft: vi.fn().mockResolvedValue(initialDraft),
      openStream: vi.fn(async (_id, handler) => {
        onMessage = handler;
        return { close: vi.fn() };
      }),
    };
    const manager = new SyncManager(apiClient);
    manager._applyRemoteDraft = vi.fn();
    manager._executeActorUpdate = vi.fn();
    manager._executeItemUpdate = vi.fn();

    await manager.startListening(actor);

    await onMessage({
      draftId: 'draft-1',
      itemCast: { itemId: 'spell-1', using: 'slot', slotLevel: 1 },
      sourceClientId: 'site',
    });

    expect(actor.update).toHaveBeenCalledWith({ 'system.spells.spell1.value': 1 });
    expect(manager._applyRemoteDraft).toHaveBeenCalledTimes(1);
  });
});

describe('SyncManager._applyRemoteDraft — avanço de classe é do Foundry', () => {
  function actorWithClass(localAdvancement) {
    const actor = makeActor();
    const classItem = {
      id: 'local-class',
      type: 'class',
      getFlag: (scope, key) => (key === 'sourceId' ? 'site-class' : undefined),
      toObject: () => ({
        _id: 'local-class',
        name: 'Mago',
        type: 'class',
        img: 'icons/mago.webp',
        system: { levels: 1, advancement: localAdvancement },
      }),
      update: vi.fn(async () => undefined),
    };
    actor.items = { contents: [classItem] };
    actor.createEmbeddedDocuments = vi.fn(async () => undefined);
    actor.updateEmbeddedDocuments = vi.fn(async () => undefined);
    actor.deleteEmbeddedDocuments = vi.fn(async () => undefined);
    return { actor, classItem };
  }

  const remoteClass = (overrides = {}) => ({
    _id: 'site-class',
    name: 'Mago',
    type: 'class',
    img: 'icons/mago.webp',
    system: {
      levels: 1,
      advancement: { hp1: { _id: 'hp1', type: 'HitPoints', value: { 1: 'max' } } },
    },
    ...overrides,
  });

  it('só o avanço diferente não gera update (o site manda apenas o de PV)', async () => {
    const { actor } = actorWithClass({
      hp1: { _id: 'hp1', type: 'HitPoints', value: { 1: 'max' } },
      asi: { _id: 'asi', type: 'AbilityScoreImprovement' },
    });

    await new SyncManager({})._applyRemoteDraft(actor, { items: [remoteClass()] });

    expect(actor.updateEmbeddedDocuments).not.toHaveBeenCalled();
  });

  it('quando a classe muda de verdade, o update não carrega o avanço (não apaga o real do Ator)', async () => {
    const { actor } = actorWithClass({
      hp1: { _id: 'hp1', type: 'HitPoints', value: { 1: 'max' } },
      asi: { _id: 'asi', type: 'AbilityScoreImprovement' },
    });

    await new SyncManager({})._applyRemoteDraft(actor, {
      items: [remoteClass({ system: { levels: 2, advancement: { hp1: { type: 'HitPoints' } } } })],
    });

    expect(actor.updateEmbeddedDocuments).toHaveBeenCalledOnce();
    const [, payload] = actor.updateEmbeddedDocuments.mock.calls[0];
    expect(payload[0].system.levels).toBe(2);
    expect(payload[0].system).not.toHaveProperty('advancement');
  });
});

describe('SyncManager — magia em cache do dnd5e fica fora da ficha (FDD-117)', () => {
  const cacheFlags = { dnd5e: { cachedFor: '.Item.feat1.Activity.act1' } };

  function localItem(id, name, flags = {}, sourceId) {
    return {
      id,
      type: 'spell',
      flags,
      getFlag: (scope, key) => (key === 'sourceId' ? sourceId : undefined),
      toObject: () => ({ _id: id, name, type: 'spell', img: 'icons/x.webp', system: {}, flags }),
    };
  }

  it('o overlay não manda a magia em cache pro draft', () => {
    const actor = makeActor();
    actor.name = 'Lucas';
    actor.img = '';
    actor.classes = {};
    actor.items = [localItem('i1', 'Marca do Caçador', cacheFlags), localItem('i2', 'Curar Ferimentos')];
    const base = { items: [] };
    new SyncManager({})._overlayItemsOntoDraft(actor, base);
    expect(base.items.map((item) => item.name)).toEqual(['Curar Ferimentos']);
  });

  it('draft que já traz o cache não cria o item no Ator', async () => {
    const actor = makeActor();
    actor.items = { contents: [] };
    actor.createEmbeddedDocuments = vi.fn(async () => undefined);
    actor.updateEmbeddedDocuments = vi.fn(async () => undefined);
    actor.deleteEmbeddedDocuments = vi.fn(async () => undefined);
    await new SyncManager({})._applyRemoteDraft(actor, {
      items: [
        { _id: 'c1', name: 'Marca do Caçador', type: 'spell', system: {}, flags: cacheFlags },
        { _id: 'm1', name: 'Curar Ferimentos', type: 'spell', system: {} },
      ],
    });
    expect(actor.createEmbeddedDocuments).toHaveBeenCalledOnce();
    const [, created] = actor.createEmbeddedDocuments.mock.calls[0];
    expect(created.map((item) => item.name)).toEqual(['Curar Ferimentos']);
  });

  it('cache local com sourceId fora do draft não é apagado do Ator', async () => {
    const actor = makeActor();
    const cache = localItem('i1', 'Marca do Caçador', cacheFlags, 'F1wq75pLRBYHlyyS');
    actor.items = { contents: [cache] };
    actor.createEmbeddedDocuments = vi.fn(async () => undefined);
    actor.updateEmbeddedDocuments = vi.fn(async () => undefined);
    actor.deleteEmbeddedDocuments = vi.fn(async () => undefined);
    await new SyncManager({})._applyRemoteDraft(actor, { items: [] });
    expect(actor.deleteEmbeddedDocuments).not.toHaveBeenCalled();
  });
});

describe('SyncManager._applyRemoteDraft — CA, slots max e recursos max são Foundry -> site só (FDD-38)', () => {
  it('não rebaixa CA, máximo de slot nem de recurso do Ator com o derivado do site', async () => {
    const actor = makeActor();
    actor.system.attributes.ac = { value: 18 };
    actor.system.spells = { spell1: { value: 2, max: 4 }, pact: { value: 1, max: 2 } };
    actor.system.resources = { primary: { value: 1, max: 3, label: 'Fúria' } };
    const manager = new SyncManager({});

    await manager._applyRemoteDraft(actor, {
      derivedStats: { ac: 15 },
      spellSlots: { level1: { current: 1, max: 2 }, pact: { current: 0, max: 1 } },
      resources: { primary: { current: 0, max: 1, name: 'Fúria' } },
    });

    for (const [update] of actor.update.mock.calls) {
      expect(update).not.toHaveProperty('system.attributes.ac.value');
      expect(update).not.toHaveProperty('system.spells.spell1.max');
      expect(update).not.toHaveProperty('system.spells.pact.max');
      expect(update).not.toHaveProperty('system.resources.primary.max');
    }
  });

  it('o gasto em jogo (current) continua indo do site pro Ator', async () => {
    const actor = makeActor();
    actor.system.spells = { spell1: { value: 4, max: 4 } };
    actor.system.resources = { primary: { value: 3, max: 3, label: 'Fúria' } };
    const manager = new SyncManager({});

    await manager._applyRemoteDraft(actor, {
      spellSlots: { level1: { current: 2, max: 4 } },
      resources: { primary: { current: 1, max: 3, name: 'Fúria' } },
    });

    const merged = Object.assign({}, ...actor.update.mock.calls.map(([update]) => update));
    expect(merged['system.spells.spell1.value']).toBe(2);
    expect(merged['system.resources.primary.value']).toBe(1);
  });
});

describe('SyncManager._overlayActorOntoDraft — biografia não atropela o site (FDD-50)', () => {
  function actorWithBio(details) {
    const actor = makeActor();
    actor.name = 'Karon';
    actor.img = '';
    actor.classes = {};
    actor.items = [];
    actor.system.details = details;
    return actor;
  }

  it('um ponto de HP no Foundry não apaga a história editada no site', () => {
    const actor = actorWithBio({ biography: { value: '<p>Texto antigo do Foundry</p>' }, appearance: 'Cicatriz' });
    const manager = new SyncManager({});
    const base = {
      concept: { name: 'Karon' },
      identity: { appearance: 'Alto e forte' },
      description: { backstory: 'História escrita no builder' },
    };

    manager._overlayActorOntoDraft(actor, base); // primeira leitura
    actor.system.attributes.hp.value = 5;
    manager._overlayActorOntoDraft(actor, base); // update de HP

    expect(base.identity.appearance).toBe('Alto e forte');
    expect(base.description.backstory).toBe('História escrita no builder');
  });

  it('na primeira leitura o Foundry preenche o que o site deixou vazio', () => {
    const actor = actorWithBio({ biography: { value: '<p>Da mesa</p>' }, appearance: 'Cicatriz' });
    const manager = new SyncManager({});
    const base = { concept: { name: 'Karon' }, identity: { appearance: '' }, description: {} };

    manager._overlayActorOntoDraft(actor, base);

    expect(base.identity.appearance).toBe('Cicatriz');
    expect(base.description.backstory).toBe('<p>Da mesa</p>');
  });

  it('editar a biografia no Foundry depois da primeira leitura vence e vai pro site', () => {
    const actor = actorWithBio({ biography: { value: '<p>v1</p>' } });
    const manager = new SyncManager({});
    const base = { concept: { name: 'Karon' }, identity: {}, description: { backstory: 'do site' } };

    manager._overlayActorOntoDraft(actor, base);
    expect(base.description.backstory).toBe('do site');

    actor.system.details.biography.value = '<p>v2 editada no Foundry</p>';
    manager._overlayActorOntoDraft(actor, base);

    expect(base.description.backstory).toBe('<p>v2 editada no Foundry</p>');
  });

  it('stopListening esquece a última biografia (relink recomeça preenchendo só o vazio)', () => {
    const actor = actorWithBio({ biography: { value: '<p>Foundry</p>' } });
    actor.id = 'actor-bio';
    const manager = new SyncManager({});
    manager._overlayActorOntoDraft(actor, { concept: {}, identity: {}, description: {} });
    expect(manager.lastBiography.has('actor-bio')).toBe(true);

    manager.stopListening(actor);

    expect(manager.lastBiography.has('actor-bio')).toBe(false);
  });
});

describe('SyncManager — ataque e CD calculados pelo Foundry vão pro site (FDD-54)', () => {
  function weapon(id, labels) {
    return {
      id,
      type: 'weapon',
      labels,
      getFlag: () => undefined,
      toObject: () => ({ _id: id, name: 'Espada Longa', type: 'weapon', img: 'icons/x.webp', system: {}, flags: {} }),
    };
  }

  it('o overlay de itens manda item.computed com o bônus já resolvido', () => {
    const actor = makeActor();
    actor.items = [weapon('w1', { modifier: '+7' })];
    const base = { items: [] };
    new SyncManager({})._overlayItemsOntoDraft(actor, base);
    expect(base.items[0].computed).toEqual({ attackBonus: 7 });
  });

  it('mudança só no Ator refresca computed dos itens que já estão no draft', () => {
    const actor = makeActor();
    actor.name = 'Lyra';
    actor.img = '';
    actor.items = [weapon('w1', { modifier: '+9' })];
    const base = { items: [{ _id: 'w1', name: 'Espada Longa', computed: { attackBonus: 7 } }] };
    new SyncManager({})._refreshItemComputedOntoDraft(actor, base);
    expect(base.items[0].computed).toEqual({ attackBonus: 9 });
  });

  it('computed vindo do site nunca vai pro Ator e a CD de magia não é reescrita', async () => {
    const actor = makeActor();
    actor.system.attributes.spell = { dc: 15, attack: 7 };
    actor.items = { contents: [] };
    actor.createEmbeddedDocuments = vi.fn(async () => undefined);
    actor.updateEmbeddedDocuments = vi.fn(async () => undefined);
    actor.deleteEmbeddedDocuments = vi.fn(async () => undefined);
    await new SyncManager({})._applyRemoteDraft(actor, {
      spellcasting: { saveDc: 8, attackBonus: 0 },
      items: [{ _id: 'w1', name: 'Espada', type: 'weapon', system: {}, computed: { attackBonus: 99 } }],
    });
    const [, created] = actor.createEmbeddedDocuments.mock.calls[0];
    expect(created[0]).not.toHaveProperty('computed');
    const updates = actor.update.mock.calls.flatMap(([data]) => Object.keys(data));
    expect(updates).not.toContain('system.attributes.spell.dc');
    expect(updates).not.toContain('system.attributes.spell.attack');
  });
});

describe('SyncManager — flags.runarcana-sync vira o id atual', () => {
  it('o overlay manda sourceId no escopo novo e não no antigo', () => {
    const actor = makeActor();
    actor.items = [{
      id: 'local-1',
      name: 'Espada',
      type: 'weapon',
      img: 'icons/x.webp',
      flags: { [LEGACY_MODULE_ID]: { sourceId: 'site-1' } },
      getFlag: () => undefined,
      toObject: () => ({
        _id: 'local-1',
        name: 'Espada',
        type: 'weapon',
        img: 'icons/x.webp',
        system: {},
        flags: { [LEGACY_MODULE_ID]: { sourceId: 'site-1' } },
      }),
    }];
    const base = {};
    new SyncManager({})._overlayItemsOntoDraft(actor, base);
    expect(base.items[0]._id).toBe('site-1');
    expect(base.items[0].flags[MODULE_ID].sourceId).toBe('site-1');
    expect(base.items[0].flags).not.toHaveProperty(LEGACY_MODULE_ID);
  });

  it('item igual ainda gera update só pra apagar o escopo antigo no Ator', async () => {
    const actor = makeActor();
    actor.items = {
      contents: [{
        id: 'local-1',
        type: 'weapon',
        flags: { [LEGACY_MODULE_ID]: { sourceId: 'site-1' } },
        getFlag: () => undefined,
        toObject: () => ({
          _id: 'local-1',
          name: 'Espada',
          type: 'weapon',
          img: 'icons/x.webp',
          system: {},
        }),
      }],
    };
    actor.createEmbeddedDocuments = vi.fn(async () => undefined);
    actor.updateEmbeddedDocuments = vi.fn(async () => undefined);
    actor.deleteEmbeddedDocuments = vi.fn(async () => undefined);
    await new SyncManager({})._applyRemoteDraft(actor, {
      items: [{ _id: 'site-1', name: 'Espada', type: 'weapon', img: 'icons/x.webp', system: {} }],
    });
    expect(actor.updateEmbeddedDocuments).toHaveBeenCalledOnce();
    const [, payload] = actor.updateEmbeddedDocuments.mock.calls[0];
    expect(payload[0]._id).toBe('local-1');
    expect(payload[0][`flags.${LEGACY_MODULE_ID}.-=sourceId`]).toBeNull();
    expect(payload[0][`flags.${MODULE_ID}.sourceId`]).toBe('site-1');
    expect(payload[0].flags?.[LEGACY_MODULE_ID]).toBeUndefined();
  });
});

describe('SyncManager — advancementOrigin do dote (FDD-140)', () => {
  function feat(id, sourceId) {
    return {
      id,
      type: 'feat',
      getFlag: (scope, key) => (scope === MODULE_ID && key === 'sourceId' ? sourceId : undefined),
      toObject: () => ({ _id: id, name: 'Iniciado em Magia', type: 'feat', img: 'icons/f.webp', system: {} }),
    };
  }

  function spell(id, sourceId, origin) {
    return {
      id,
      type: 'spell',
      getFlag: (scope, key) => (scope === MODULE_ID && key === 'sourceId' ? sourceId : undefined),
      toObject: () => ({
        _id: id,
        name: 'Orientação',
        type: 'spell',
        img: 'icons/s.webp',
        system: {},
        flags: { dnd5e: { advancementOrigin: origin } },
      }),
    };
  }

  it('cria o dote antes da magia e traduz a origem pro id local', async () => {
    const actor = makeActor();
    actor.items = { contents: [] };
    actor.createEmbeddedDocuments = vi.fn(async (_type, items) => items.map((item, index) => ({
      id: item.type === 'feat' ? 'localFeat1' : `localSpell${index}`,
      type: item.type,
      getFlag: (scope, key) => (
        scope === MODULE_ID && key === 'sourceId' ? item.flags[MODULE_ID].sourceId : undefined
      ),
    })));
    actor.updateEmbeddedDocuments = vi.fn(async () => undefined);
    actor.deleteEmbeddedDocuments = vi.fn(async () => undefined);

    await new SyncManager({})._applyRemoteDraft(actor, {
      items: [
        {
          _id: 'draftSpell',
          name: 'Orientação',
          type: 'spell',
          img: 'icons/s.webp',
          system: {},
          flags: { dnd5e: { advancementOrigin: 'draftFeat.advSpell' } },
        },
        {
          _id: 'draftFeat',
          name: 'Iniciado em Magia',
          type: 'feat',
          img: 'icons/f.webp',
          system: {},
        },
        {
          _id: 'clericClass0000',
          name: 'Clérigo',
          type: 'class',
          img: 'icons/c.webp',
          system: { levels: 1 },
        },
      ],
    });

    expect(actor.createEmbeddedDocuments).toHaveBeenCalledTimes(2);
    const [, feats] = actor.createEmbeddedDocuments.mock.calls[0];
    const [, rest] = actor.createEmbeddedDocuments.mock.calls[1];
    expect(feats.map((item) => item.type)).toEqual(['feat']);
    expect(rest.map((item) => item.type)).toEqual(['spell', 'class']);
    const createdSpell = rest.find((item) => item.type === 'spell');
    expect(createdSpell.flags.dnd5e.advancementOrigin).toBe('localFeat1.advSpell');
    expect(createdSpell.flags[MODULE_ID].sourceId).toBe('draftSpell');
    expect(rest.find((item) => item.type === 'class').flags?.dnd5e?.advancementOrigin).toBeUndefined();
  });

  it('preserva <compendiumId>.adv mesmo com a classe no mesmo passe', async () => {
    const actor = makeActor();
    actor.items = { contents: [] };
    actor.createEmbeddedDocuments = vi.fn(async () => []);
    actor.updateEmbeddedDocuments = vi.fn(async () => undefined);
    actor.deleteEmbeddedDocuments = vi.fn(async () => undefined);
    await new SyncManager({})._applyRemoteDraft(actor, {
      items: [
        { _id: 'clericClass0000', name: 'Clérigo', type: 'class', system: { levels: 1 } },
        {
          _id: 'draftSpell',
          name: 'Orientação',
          type: 'spell',
          system: {},
          flags: { dnd5e: { advancementOrigin: 'clericClass0000.adv' } },
        },
      ],
    });
    const created = actor.createEmbeddedDocuments.mock.calls.flatMap(([, items]) => items);
    const spellItem = created.find((item) => item.type === 'spell');
    expect(spellItem.flags.dnd5e.advancementOrigin).toBe('clericClass0000.adv');
  });

  it('não atualiza a magia quando a origem do draft já é o id local do dote', async () => {
    const actor = makeActor();
    actor.items = {
      contents: [
        feat('localFeat1', 'draftFeat'),
        spell('localSpell', 'draftSpell', 'localFeat1.advSpell'),
      ],
    };
    actor.createEmbeddedDocuments = vi.fn(async () => undefined);
    actor.updateEmbeddedDocuments = vi.fn(async () => undefined);
    actor.deleteEmbeddedDocuments = vi.fn(async () => undefined);
    await new SyncManager({})._applyRemoteDraft(actor, {
      items: [
        { _id: 'draftFeat', name: 'Iniciado em Magia', type: 'feat', img: 'icons/f.webp', system: {} },
        {
          _id: 'draftSpell',
          name: 'Orientação',
          type: 'spell',
          img: 'icons/s.webp',
          system: {},
          flags: { dnd5e: { advancementOrigin: 'draftFeat.advSpell' } },
        },
      ],
    });
    expect(actor.updateEmbeddedDocuments).not.toHaveBeenCalled();
    expect(actor.createEmbeddedDocuments).not.toHaveBeenCalled();
  });

  it('magia já no Ator recebe a origem traduzida no mesmo passe em que o dote nasce', async () => {
    const actor = makeActor();
    actor.items = { contents: [spell('localSpell', 'draftSpell', 'clericClass0000.adv')] };
    actor.createEmbeddedDocuments = vi.fn(async (_type, items) => items.map((item) => ({
      id: 'localFeat1',
      type: item.type,
      getFlag: (scope, key) => (
        scope === MODULE_ID && key === 'sourceId' ? item.flags[MODULE_ID].sourceId : undefined
      ),
    })));
    actor.updateEmbeddedDocuments = vi.fn(async () => undefined);
    actor.deleteEmbeddedDocuments = vi.fn(async () => undefined);
    await new SyncManager({})._applyRemoteDraft(actor, {
      items: [
        { _id: 'draftFeat', name: 'Iniciado em Magia', type: 'feat', img: 'icons/f.webp', system: {} },
        {
          _id: 'draftSpell',
          name: 'Orientação',
          type: 'spell',
          img: 'icons/s.webp',
          system: {},
          flags: { dnd5e: { advancementOrigin: 'draftFeat.advSpell' } },
        },
      ],
    });
    expect(actor.createEmbeddedDocuments).toHaveBeenCalledOnce();
    const [, updated] = actor.updateEmbeddedDocuments.mock.calls[0];
    expect(updated[0]._id).toBe('localSpell');
    expect(updated[0].flags.dnd5e.advancementOrigin).toBe('localFeat1.advSpell');
  });

  it('o overlay destraduz só origem cujo prefixo é o id local de um dote', () => {
    const actor = makeActor();
    actor.items = [
      feat('localFeat1', 'draftFeat'),
      spell('localSpell', 'draftSpell', 'localFeat1.advSpell'),
      spell('localKnown', 'draftKnown', 'clericClass0000.adv'),
    ];
    const base = {};
    new SyncManager({})._overlayItemsOntoDraft(actor, base);
    const byId = Object.fromEntries(base.items.map((item) => [item._id, item]));
    expect(byId.draftSpell.flags.dnd5e.advancementOrigin).toBe('draftFeat.advSpell');
    expect(byId.draftKnown.flags.dnd5e.advancementOrigin).toBe('clericClass0000.adv');
  });
});

describe('SyncManager.startListening — ficha apagada no site (FDD-155)', () => {
  const linkedActor = () => ({ ...makeActor(), name: 'Lucas', getFlag: () => 'draft-apagado', unsetFlag: vi.fn() });

  it('draft 404: não abre o stream, não notifica erro e registra o Ator', async () => {
    global.ui = { notifications: { error: vi.fn(), warn: vi.fn() } };
    const apiClient = { clientId: 'c', getDraft: vi.fn().mockResolvedValue(null), listDrafts: vi.fn().mockResolvedValue([{ id: 'outra' }]), openStream: vi.fn() };
    const manager = new SyncManager(apiClient);
    const actor = linkedActor();

    await manager.startListening(actor);

    expect(apiClient.openStream).not.toHaveBeenCalled();
    expect(ui.notifications.error).not.toHaveBeenCalled();
    expect(manager.streams.has(actor.id)).toBe(false);
    expect(manager.missingDrafts.get(actor.id)).toBe(actor);
  });

  it('404 que a API não confirma (outro servidor na porta) não vira ficha apagada', async () => {
    global.ui = { notifications: { error: vi.fn(), warn: vi.fn() } };
    for (const listDrafts of [vi.fn().mockRejectedValue(Object.assign(new Error('HTTP 404'), { status: 404 })), vi.fn().mockResolvedValue('<html>')]) {
      const manager = new SyncManager({ clientId: 'c', getDraft: vi.fn().mockResolvedValue(null), listDrafts, openStream: vi.fn() });
      const actor = linkedActor();
      await manager.startListening(actor);
      expect(manager.missingDrafts.size).toBe(0);
    }
    expect(ui.notifications.error).toHaveBeenCalledTimes(2);
  });

  it('ficha que a lista da API ainda mostra não é tratada como apagada', async () => {
    global.ui = { notifications: { error: vi.fn(), warn: vi.fn() } };
    const manager = new SyncManager({ clientId: 'c', getDraft: vi.fn().mockResolvedValue(null), listDrafts: vi.fn().mockResolvedValue([{ id: 'draft-apagado' }]), openStream: vi.fn() });
    await manager.startListening(linkedActor());
    expect(manager.missingDrafts.size).toBe(0);
  });

  it('stopListening tira o Ator da lista de fichas apagadas', async () => {
    const manager = new SyncManager({ clientId: 'c', getDraft: vi.fn().mockResolvedValue(null), listDrafts: vi.fn().mockResolvedValue([]), openStream: vi.fn() });
    const actor = linkedActor();
    await manager.startListening(actor);
    manager.stopListening(actor);
    expect(manager.missingDrafts.size).toBe(0);
  });

  it('404 do stream com o Foundry aberto avisa uma vez só', async () => {
    global.ui = { notifications: { error: vi.fn(), warn: vi.fn() } };
    let onError;
    const apiClient = {
      clientId: 'c',
      getDraft: vi.fn().mockResolvedValue({ id: 'draft-apagado' }),
      openStream: vi.fn(async (_id, _msg, errorHandler) => {
        onError = errorHandler;
        return { close: vi.fn() };
      }),
    };
    const manager = new SyncManager(apiClient);
    manager._applyRemoteDraft = vi.fn();
    manager._executeActorUpdate = vi.fn();
    manager._executeItemUpdate = vi.fn();
    await manager.startListening(linkedActor());

    onError(Object.assign(new Error('x'), { status: 404 }));
    onError(Object.assign(new Error('x'), { status: 404 }));

    expect(ui.notifications.warn).toHaveBeenCalledTimes(1);
    expect(ui.notifications.error).not.toHaveBeenCalled();
  });
});

describe('debounceByActor (FDD-75)', () => {
  it('edição contínua não adia o envio além do maxWait', () => {
    vi.useFakeTimers();
    try {
      const fn = vi.fn();
      const debounced = debounceByActor(fn, 1000, 3000);
      for (let i = 0; i < 6; i += 1) {
        debounced({ id: 'a1' }, 'd1');
        vi.advanceTimersByTime(800);
      }
      expect(fn).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('edição de um Ator não cancela a de outro dentro da janela', () => {
    vi.useFakeTimers();
    try {
      const fn = vi.fn();
      const debounced = debounceByActor(fn, 1000);
      debounced({ id: 'a1' }, 'd1');
      debounced({ id: 'a2' }, 'd2');
      debounced({ id: 'a1' }, 'd1');
      vi.advanceTimersByTime(1000);
      expect(fn).toHaveBeenCalledTimes(2);
      expect(fn.mock.calls.map(([actor]) => actor.id).sort()).toEqual(['a1', 'a2']);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('_applyRemoteDraft com a ficha anterior: só o que mudou no site (FDD-162)', () => {
  function actorWithItems(items) {
    const actor = makeActor();
    actor.items = { contents: items };
    actor.createEmbeddedDocuments = vi.fn(async () => undefined);
    actor.updateEmbeddedDocuments = vi.fn(async () => undefined);
    actor.deleteEmbeddedDocuments = vi.fn(async () => undefined);
    return actor;
  }

  function localItem(id, sourceId, name = 'Adaga') {
    return {
      id,
      type: 'weapon',
      getFlag: (scope, key) => (key === 'sourceId' ? sourceId : undefined),
      toObject: () => ({ _id: id, name, type: 'weapon', img: 'icons/x.webp', system: { quantity: 1 } }),
    };
  }

  it('edição local do PV (Ator 9) não é desfeita por ficha que só mudou o PV temporário', async () => {
    const actor = actorWithItems([]);
    actor.system.attributes.hp.value = 9;
    const previous = { derivedStats: { maxHp: 12, currentHp: 12, tempHp: 0 } };
    const remote = { derivedStats: { maxHp: 12, currentHp: 12, tempHp: 3 } };

    await new SyncManager({})._applyRemoteDraft(actor, remote, { previous });

    const [payload] = actor.update.mock.calls[0];
    expect(payload).toEqual({ 'system.attributes.hp.temp': 3 });
  });

  it('campo que o site mudou chega ao Ator mesmo com valor local diferente', async () => {
    const actor = actorWithItems([]);
    actor.system.attributes.hp.value = 9;
    const previous = { derivedStats: { maxHp: 12, currentHp: 12, tempHp: 0 } };
    const remote = { derivedStats: { maxHp: 12, currentHp: 5, tempHp: 0 } };

    await new SyncManager({})._applyRemoteDraft(actor, remote, { previous });

    expect(actor.update.mock.calls[0][0]).toEqual({ 'system.attributes.hp.value': 5 });
  });

  it('sem a ficha anterior (carga inicial), aplica a ficha inteira como antes', async () => {
    const actor = actorWithItems([]);
    actor.system.attributes.hp.value = 9;
    await new SyncManager({})._applyRemoteDraft(actor, { derivedStats: { maxHp: 12, currentHp: 12, tempHp: 0 } });
    expect(actor.update.mock.calls[0][0]).toMatchObject({ 'system.attributes.hp.value': 12 });
  });

  it('item que o site não mexeu não é revertido nem recriado no Ator', async () => {
    const actor = actorWithItems([localItem('l1', 's1', 'Adaga renomeada no Foundry')]);
    const siteItem = { _id: 's1', name: 'Adaga', type: 'weapon', system: { quantity: 1 } };
    const apagadoNoFoundry = { _id: 's2', name: 'Corda', type: 'loot', system: {} };
    const previous = { items: [siteItem, apagadoNoFoundry] };
    const remote = { items: [siteItem, apagadoNoFoundry] };

    await new SyncManager({})._applyRemoteDraft(actor, remote, { previous });

    expect(actor.updateEmbeddedDocuments).not.toHaveBeenCalled();
    expect(actor.createEmbeddedDocuments).not.toHaveBeenCalled();
  });

  it('só sai do Ator o item que o site apagou; item local ainda não enviado fica', async () => {
    const actor = actorWithItems([localItem('l1', 's1'), localItem('l2', 's-novo-local')]);
    const previous = { items: [{ _id: 's1', name: 'Adaga', type: 'weapon', system: { quantity: 1 } }] };
    const remote = { items: [] };

    await new SyncManager({})._applyRemoteDraft(actor, remote, { previous });

    expect(actor.deleteEmbeddedDocuments).toHaveBeenCalledWith('Item', ['l1']);
  });
});

describe('base do "o que mudou no site" (FDD-162)', () => {
  it('newerDraft fica com a versão mais nova pelo updatedAt', () => {
    const v1 = { updatedAt: '2026-11-17T10:00:00.000Z' };
    const v2 = { updatedAt: '2026-11-17T10:00:01.000Z' };
    expect(newerDraft(v2, v1)).toBe(v2);
    expect(newerDraft(v1, v2)).toBe(v2);
    expect(newerDraft(null, v1)).toBe(v1);
    expect(newerDraft(v1, undefined)).toBe(v1);
    expect(newerDraft({ updatedAt: 't0' }, { updatedAt: 'x' }).updatedAt).toBe('x');
  });

  function managerRecordingApplies() {
    const manager = new SyncManager({});
    const calls = [];
    manager._applyRemoteDraft = vi.fn(async (_actor, data, { previous }) => {
      calls.push({ data, previous });
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    return { manager, calls };
  }

  it('evento atrasado: aplica a ficha mais nova conhecida contra a última aplicada', async () => {
    const { manager, calls } = managerRecordingApplies();
    const actor = { id: 'a1', name: 'A' };
    const applied = { updatedAt: '2026-11-17T10:00:01.000Z', items: [] };
    const v3 = { updatedAt: '2026-11-17T10:00:03.000Z', items: [{ _id: 'x' }] }; // veio do 409/save, o Ator ainda não tem
    manager.lastAppliedDraft.set('a1', applied);
    manager.lastKnownDraft.set('a1', newerDraft(v3, { updatedAt: '2026-11-17T10:00:02.000Z', items: [{ _id: 'x' }] }));

    await manager._queueRemoteApply(actor);

    expect(calls).toHaveLength(1);
    expect(calls[0].data).toBe(v3);
    expect(calls[0].previous).toBe(applied);
    expect(manager.lastAppliedDraft.get('a1')).toBe(v3);
  });

  it('fichas seguidas não são aplicadas em paralelo, e a segunda usa a primeira como base', async () => {
    const manager = new SyncManager({});
    let running = 0;
    let maxRunning = 0;
    const previousSeen = [];
    manager._applyRemoteDraft = vi.fn(async (_actor, data, { previous }) => {
      running += 1;
      maxRunning = Math.max(maxRunning, running);
      previousSeen.push(previous?.updatedAt ?? null);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
    });
    const actor = { id: 'a1', name: 'A' };
    manager.lastKnownDraft.set('a1', { updatedAt: 'v1' });
    const first = manager._queueRemoteApply(actor);
    await new Promise((resolve) => setTimeout(resolve, 1));
    manager.lastKnownDraft.set('a1', { updatedAt: 'v2' });
    const second = manager._queueRemoteApply(actor);
    await Promise.all([first, second]);
    expect(maxRunning).toBe(1);
    expect(previousSeen).toEqual([null, 'v1']);
    expect(manager.lastAppliedDraft.get('a1').updatedAt).toBe('v2');
  });

  it('falha no meio não marca a ficha como aplicada', async () => {
    const manager = new SyncManager({});
    manager._applyRemoteDraft = vi.fn(async () => {
      throw new Error('criação de item recusada');
    });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    manager.lastKnownDraft.set('a1', { updatedAt: 'v2' });
    manager.lastAppliedDraft.set('a1', { updatedAt: 'v1' });
    await expect(manager._queueRemoteApply({ id: 'a1', name: 'A' })).rejects.toThrow();
    expect(manager.lastAppliedDraft.get('a1').updatedAt).toBe('v1');
    error.mockRestore();
  });

  it('o que este cliente gravou entra na base aplicada (patch sobre a base atual)', () => {
    const manager = new SyncManager({});
    const applied = { derivedStats: { currentHp: 17, tempHp: 0 } };
    manager.lastAppliedDraft.set('a1', applied);
    manager._recordOwnWrite('a1', { patch: { set: { 'derivedStats.currentHp': 16 } }, applied, target: null });
    expect(manager.lastAppliedDraft.get('a1').derivedStats).toEqual({ currentHp: 16, tempHp: 0 });
    manager._recordOwnWrite('a1', { patch: null });
    expect(manager.lastAppliedDraft.get('a1').derivedStats.currentHp).toBe(16);
  });

  it('PUT (sem patch): usa a projeção do Ator se a base não andou; se andou, zera a base', () => {
    const manager = new SyncManager({});
    const applied = { v: 1 };
    manager.lastAppliedDraft.set('a1', applied);
    manager._recordOwnWrite('a1', { patch: UNSUPPORTED, applied, target: { v: 'ator' } });
    expect(manager.lastAppliedDraft.get('a1')).toEqual({ v: 'ator' });
    manager._recordOwnWrite('a1', { patch: UNSUPPORTED, applied, target: { v: 'x' } });
    expect(manager.lastAppliedDraft.has('a1')).toBe(false);
  });
});

describe('save manda só o que o Ator mudou (FDD-162)', () => {
  function setup() {
    const actor = makeActor();
    actor.name = 'Lyra';
    actor.img = '';
    actor.classes = {};
    actor.items = [];
    const api = {
      patchDraft: vi.fn(async (_id, _patch, ifMatch) => ({ id: 'draft-1', updatedAt: `after-${ifMatch}` })),
      saveDraft: vi.fn(),
    };
    const manager = new SyncManager(api);
    const applied = { id: 'draft-1', updatedAt: 't0', concept: {}, identity: {}, description: {}, items: [] };
    manager._overlayActorOntoDraft(actor, applied);
    manager._overlayItemsOntoDraft(actor, applied);
    return { actor, api, manager, applied };
  }

  it('campo que o site mudou e o Ator ainda não recebeu não volta com o valor velho', async () => {
    const { actor, api, manager, applied } = setup();
    manager.lastAppliedDraft.set(actor.id, applied);
    // Servidor já tem o tempHp 5 do site (veio de um 409, por exemplo).
    const server = structuredClone(applied);
    server.updatedAt = 't1';
    server.derivedStats.tempHp = 5;
    manager.lastKnownDraft.set(actor.id, server);
    actor.system.attributes.hp.value = 7;

    await manager._executeActorUpdate(actor, 'draft-1');

    const [, patch, ifMatch] = api.patchDraft.mock.calls[0];
    expect(patch).toEqual({ set: { 'derivedStats.currentHp': 7 } });
    expect(ifMatch).toBe('t1');
    expect(manager.lastAppliedDraft.get(actor.id).derivedStats.currentHp).toBe(7);
  });

  it('Ator igual à base aplicada: não chama a API mesmo com o servidor mais novo', async () => {
    const { actor, api, manager, applied } = setup();
    manager.lastAppliedDraft.set(actor.id, applied);
    manager.lastKnownDraft.set(actor.id, { ...structuredClone(applied), updatedAt: 't1', title: 'mudado no site' });

    await manager._executeActorUpdate(actor, 'draft-1');

    expect(api.patchDraft).not.toHaveBeenCalled();
  });
});
