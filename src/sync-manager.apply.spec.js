import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LEGACY_MODULE_ID, MODULE_ID } from './module-id.js';
import { SyncManager } from './sync-manager.js';
import {  } from './draft-diff.js';
import { installFoundryGlobals, makeActor } from './sync-manager.test-support.js';

beforeEach(installFoundryGlobals);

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
