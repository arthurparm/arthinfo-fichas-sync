import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SyncManager } from './sync-manager.js';
import {  } from './draft-diff.js';
import { installFoundryGlobals, makeActor } from './sync-manager.test-support.js';

beforeEach(installFoundryGlobals);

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

describe('SyncManager.startListening — item no mundo Daggerheart (FDD-172)', () => {
  it('comando e equipar vão para as regras do sistema, sem virar atualização de ficha', async () => {
    global.game = {
      system: { id: 'daggerheart' },
      user: { id: 'gm-1' },
      users: { activeGM: { id: 'gm-1' } },
    };
    const item = { id: 'i1', type: 'feature', name: 'Destemido', system: {}, update: vi.fn(), delete: vi.fn() };
    const weapon = { id: 'w1', type: 'weapon', system: { equipped: true }, update: vi.fn() };
    const items = [item, weapon];
    items.get = (id) => items.find((entry) => entry.id === id);
    const unequipBeforeEquip = vi.fn();
    const actor = {
      ...makeActor(),
      name: 'Kirito',
      items,
      system: { constructor: { unequipBeforeEquip } },
      getFlag: () => 'draft-1',
    };
    let onMessage;
    const manager = new SyncManager({
      clientId: 'foundry-client',
      getDraft: vi.fn().mockResolvedValue({ id: 'draft-1', gameSystem: 'daggerheart' }),
      openStream: vi.fn(async (_id, handler) => {
        onMessage = handler;
        return { close: vi.fn() };
      }),
    });
    manager._applyRemoteDraft = vi.fn();
    await manager.startListening(actor);
    const applied = manager._applyRemoteDraft.mock.calls.length;

    const send = (data) => onMessage({ draftId: 'draft-1', sourceClientId: 'site', ...data });
    await send({ itemCommand: { itemId: 'i1', action: 'edit', name: 'Sem medo' } });
    expect(item.update).toHaveBeenCalledWith({ name: 'Sem medo' });
    await send({ itemCommand: { itemId: 'i1', action: 'delete' } });
    expect(item.delete).toHaveBeenCalledTimes(1);
    await send({ itemEquip: { itemId: 'w1', equipped: false } });
    expect(weapon.update).toHaveBeenCalledWith({ 'system.equipped': false });
    expect(manager._applyRemoteDraft).toHaveBeenCalledTimes(applied);
  });
});
