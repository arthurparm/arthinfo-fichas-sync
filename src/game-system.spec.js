import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { draftBlockReason, worldBlockReason, worldGameSystem } from './game-system.js';
import { SyncManager } from './sync-manager.js';
import { DraftSelectorDialog } from './draft-selector.js';
import { installFoundryGlobals, makeActor } from './sync-manager.test-support.js';

beforeEach(installFoundryGlobals);
afterEach(() => {
  delete global.game;
});

describe('trava de sistema de jogo (FDD-170)', () => {
  it('só libera mundo com mapeamento; ficha sem o campo conta como D&D', () => {
    expect(worldBlockReason('dnd5e')).toBeNull();
    expect(worldBlockReason('daggerheart')).toBeNull();
    expect(worldBlockReason('pf2e')).toMatch(/pf2e/);
    expect(draftBlockReason({}, 'dnd5e')).toBeNull();
    expect(draftBlockReason({ gameSystem: 'daggerheart' }, 'dnd5e')).toMatch(/Daggerheart.*D&D/);
    expect(draftBlockReason({}, 'daggerheart')).toMatch(/D&D.*Daggerheart/);
  });

  it('lê o sistema do mundo aberto', () => {
    global.game = { system: { id: 'daggerheart' } };
    expect(worldGameSystem()).toBe('daggerheart');
  });

  it('Ator já vinculado a ficha de outro sistema: não aplica, não salva e não abre stream', async () => {
    global.game = { system: { id: 'dnd5e' }, user: { isGM: true } };
    const actor = { ...makeActor(), name: 'Kirito', getFlag: () => 'draft-1' };
    const apiClient = {
      getDraft: vi.fn(async () => ({ id: 'draft-1', gameSystem: 'daggerheart' })),
      openStream: vi.fn(),
    };
    const manager = new SyncManager(apiClient);
    manager._applyRemoteDraft = vi.fn();
    manager._executeActorUpdate = vi.fn();
    manager.debouncedActorUpdate = vi.fn();
    manager.debouncedItemUpdate = vi.fn();

    await manager.startListening(actor);
    await manager.handleActorUpdate(actor, {});
    await manager.handleItemUpdate(actor);

    expect(manager._applyRemoteDraft).not.toHaveBeenCalled();
    expect(manager._executeActorUpdate).not.toHaveBeenCalled();
    expect(apiClient.openStream).not.toHaveBeenCalled();
    expect(manager.debouncedActorUpdate).not.toHaveBeenCalled();
    expect(manager.debouncedItemUpdate).not.toHaveBeenCalled();
    expect(actor.update).not.toHaveBeenCalled();
    const [entry] = manager.status.snapshot().actors;
    expect(entry).toMatchObject({ stream: 'closed', state: 'error' });
    expect(entry.lastError.message).toMatch(/Daggerheart/);
  });

  it('o seletor não deixa escolher ficha de outro sistema', async () => {
    global.game = { system: { id: 'dnd5e' }, actors: [] };
    const wait = vi.fn(async () => null);
    global.foundry.applications = { api: { DialogV2: { wait, prompt: vi.fn() } } };
    const apiClient = {
      listDrafts: async () => [
        { id: 'a', title: 'Karon' },
        { id: 'b', title: 'Kirito', gameSystem: 'daggerheart' },
      ],
    };
    await new DraftSelectorDialog(apiClient, makeActor(), null).render();
    const { content } = wait.mock.calls[0][0];
    expect(content).toMatch(/<option value="a" >Karon/);
    expect(content).toMatch(/<option value="b" disabled>Kirito.*Daggerheart/);
  });
});
