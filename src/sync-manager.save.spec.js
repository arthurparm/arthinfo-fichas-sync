import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SyncManager, debounceByActor, newerDraft } from './sync-manager.js';
import { UNSUPPORTED } from './draft-diff.js';
import { installFoundryGlobals, makeActor } from './sync-manager.test-support.js';

beforeEach(installFoundryGlobals);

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
