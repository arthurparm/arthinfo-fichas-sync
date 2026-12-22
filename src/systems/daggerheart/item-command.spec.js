import { beforeEach, describe, expect, it, vi } from 'vitest';
import { plainText } from './sheet-mapper.js';
import { applyDaggerheartEquip, applyItemCommand } from './item-command.js';

describe('comandos de item do Daggerheart (FDD-172)', () => {
  let item;
  let actor;
  beforeEach(() => {
    global.game = { user: { id: 'gm' }, users: { activeGM: { id: 'gm' } } };
    item = { id: 'i', uuid: 'Actor.a.Item.i', type: 'weapon', system: { equipped: false }, toChat: vi.fn(), update: vi.fn(), delete: vi.fn() };
    class Character { static unequipBeforeEquip = vi.fn(); }
    actor = { items: new Map([['i', item]]), system: new Character() };
  });

  it('envia ao chat e remove pelo próprio item', async () => {
    await applyItemCommand(actor, { itemId: 'i', action: 'chat' });
    expect(item.toChat).toHaveBeenCalledWith('Actor.a.Item.i');
    await applyItemCommand(actor, { itemId: 'i', action: 'delete' });
    expect(item.delete).toHaveBeenCalled();
  });
  it('editar só o nome não toca na descrição', async () => {
    await applyItemCommand(actor, { itemId: 'i', action: 'edit', name: 'Novo' });
    expect(item.update).toHaveBeenCalledWith({ name: 'Novo' });
  });
  it('texto editado vira parágrafos, sem deixar passar HTML', async () => {
    await applyItemCommand(actor, { itemId: 'i', action: 'edit', text: 'Um\n<img src=x onerror=1>' });
    expect(item.update).toHaveBeenCalledWith({ 'system.description': '<p>Um</p><p>&lt;img src=x onerror=1&gt;</p>' });
  });
  it('editar o texto preserva o trecho secreto do mestre, que a ficha não recebe', async () => {
    const secret = '<section class="secret" id="s1"><p>Traidor</p></section>';
    item.system.description = `<p>Antes</p>${secret}<section class="secret revealed"><p>Público</p></section>`;
    expect(plainText(item.system.description)).toBe('Antes\nPúblico');
    await applyItemCommand(actor, { itemId: 'i', action: 'edit', text: 'Depois' });
    expect(item.update).toHaveBeenCalledWith({ 'system.description': `<p>Depois</p>${secret}` });
  });
  it('item que não existe mais e GM que não é o ativo não fazem nada', async () => {
    await applyItemCommand(actor, { itemId: 'outro', action: 'delete' });
    game.users.activeGM = { id: 'gm2' };
    await applyItemCommand(actor, { itemId: 'i', action: 'delete' });
    await applyDaggerheartEquip(actor, { itemId: 'i', equipped: true });
    expect(item.delete).not.toHaveBeenCalled();
    expect(item.update).not.toHaveBeenCalled();
  });
  it('equipar passa pela regra de mãos do sistema', async () => {
    await applyDaggerheartEquip(actor, { itemId: 'i', equipped: true });
    expect(actor.system.constructor.unequipBeforeEquip).toHaveBeenCalledWith(item);
    expect(item.update).toHaveBeenCalledWith({ 'system.equipped': true });
  });
});
