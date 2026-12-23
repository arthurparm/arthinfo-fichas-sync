import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyDeathMove, forgetSplit, readDeath } from './death.js';

const MODULE = 'arthinfo-fichas-sync';
let hooks;
let posted;
let taken;
let actor;
let finish;

const makeActor = () => {
  const flags = {};
  return {
    id: 'a1', uuid: 'Actor.a1', flags: { [MODULE]: flags },
    getFlag: (_scope, key) => flags[key],
    setFlag: vi.fn(async (_scope, key, value) => { flags[key] = value; }),
    update: vi.fn(async () => {}),
    system: { deathMoveViable: true, resources: { hitPoints: { value: 3 }, stress: { value: 4 } } },
  };
};

beforeEach(() => {
  hooks = new Map();
  posted = [];
  taken = [];
  finish = () => {};
  actor = makeActor();
  const run = (name, ...args) => [...hooks.values()].filter((hook) => hook.name === name).forEach(({ fn }) => fn(...args));
  class DeathMove {
    constructor(owner) { this.actor = owner; }

    static DEFAULT_OPTIONS = { actions: { async takeMove() {
      const other = { title: 'Outra', dialog: { configure: true } };
      const config = { title: this.selectedMove.name, source: { actor: undefined }, dialog: { configure: true } };
      run('daggerheart.preRoll', other);
      run('daggerheart.preRoll', config);
      taken.push({ id: this.selectedMove.id, configure: config.dialog.configure, actor: config.source.actor, other: other.dialog.configure });
      const animation = { willTrigger3DRoll: true };
      run('diceSoNiceMessagePreProcess', 'm1', animation);
      Object.assign(taken.at(-1), { animated: animation.willTrigger3DRoll });
      run('preCreateChatMessage', { updateSource: (changes) => posted.push(changes) }, { type: 'fateRoll', system: { title: config.title } });
      finish(this);
      const data = { content: '<div class="death-move">…</div>' };
      run('preCreateChatMessage', { updateSource: (changes) => posted.push(changes) }, data);
    } } };
  }
  const move = (id) => ({ id, name: `nome.${id}`, description: `<p>texto ${id}</p>`, img: `${id}.webp` });
  let next = 0;
  global.Hooks = { on: (name, fn) => (hooks.set(++next, { name, fn }), next), off: (_name, id) => hooks.delete(id) };
  global.document = { hidden: true };
  global.CONFIG = { DH: { GENERAL: { deathMoves: { avoidDeath: move('avoidDeath'), riskItAll: move('riskItAll'), blazeOfGlory: move('blazeOfGlory') } } } };
  global.ChatMessage = { getSpeaker: ({ actor: { id } }) => ({ actor: id }), create: vi.fn(async () => {}) };
  global.game = {
    i18n: { localize: (key) => key }, messages: { contents: [] },
    user: { id: 'gm' }, users: { activeGM: { id: 'gm' } },
    system: { api: { applications: { dialogs: { DeathMove } } } },
  };
});

describe('movimento de morte', () => {
  it('a ficha só recebe as opções quando o sistema diz que é a hora', () => {
    expect(readDeath(actor, (path) => `ref:${path}`).moves[0]).toEqual({ id: 'avoidDeath', name: 'nome.avoidDeath', img: 'ref:avoidDeath.webp', text: 'texto avoidDeath' });
    actor.system.deathMoveViable = false;
    expect(readDeath(actor, String)).toBeUndefined();
  });

  it('usa a janela do sistema sem abrir a de rolagem, e o cartão diz de quem é', async () => {
    await applyDeathMove(actor, { move: 'avoidDeath', deathId: 'd1' });
    expect(taken).toEqual([{ id: 'avoidDeath', configure: false, actor: 'Actor.a1', other: true, animated: false }]);
    expect(posted).toEqual([{ speaker: { actor: 'a1' } }, { speaker: { actor: 'a1' }, flags: { [MODULE]: { deathId: 'd1' } } }]);
    expect(hooks.size).toBe(0);
  });

  it('não repete pedido, nem age fora de hora, com movimento desconhecido ou noutro mestre', async () => {
    game.messages.contents = [{ getFlag: (_scope, key) => (key === 'deathId' ? 'd1' : undefined) }];
    await applyDeathMove(actor, { move: 'avoidDeath', deathId: 'd1' });
    await applyDeathMove(actor, { move: 'constructor', deathId: 'd2' });
    game.user.id = 'outro';
    await applyDeathMove(actor, { move: 'avoidDeath', deathId: 'd3' });
    game.user.id = 'gm';
    actor.system.deathMoveViable = false;
    await applyDeathMove(actor, { move: 'avoidDeath', deathId: 'd4' });
    expect(taken).toEqual([]);
  });

  it('dois pedidos seguidos não rolam a morte duas vezes', async () => {
    finish = () => { actor.system.deathMoveViable = false; };
    await Promise.all([applyDeathMove(actor, { move: 'riskItAll', deathId: 'd1' }), applyDeathMove(actor, { move: 'riskItAll', deathId: 'd2' })]);
    expect(taken).toHaveLength(1);
  });

  it('Arriscar Tudo: guarda quanto dividir e só aceita a divisão certa', async () => {
    finish = (dialog) => Object.assign(dialog, { showRiskItAllButton: true, riskItAllHope: 5 });
    await applyDeathMove(actor, { move: 'riskItAll', deathId: 'd1' });
    expect(readDeath(actor, String).split).toBe(5);
    await applyDeathMove(actor, { move: 'split', hitPoints: 1, stress: 1, deathId: 'd2' });
    await applyDeathMove(actor, { move: 'split', hitPoints: 4, stress: 1, deathId: 'd3' });
    expect(actor.update).not.toHaveBeenCalled();
    await applyDeathMove(actor, { move: 'split', hitPoints: 2, stress: 3, deathId: 'd4' });
    expect(actor.update).toHaveBeenCalledWith({
      'system.resources.hitPoints.value': 1, 'system.resources.stress.value': 1, [`flags.${MODULE}.riskItAll`]: 0,
    });
    expect(ChatMessage.create.mock.calls[0][0]).toMatchObject({ content: 'Recuperou 2 PV e 3 de Fadiga.', flags: { [MODULE]: { deathId: 'd4' } } });
  });

  it('o resultado do dado volta para quem pediu, mesmo rolado numa cópia', async () => {
    class Owner { async diceRoll(config) { return { ...config, evaluated: { result: 7 }, resourceUpdates: ['r'] }; } }
    const owner = Object.assign(new Owner(), actor);
    const config = { evaluated: null };
    let filled;
    finish = () => { filled = owner.diceRoll(config); };
    await applyDeathMove(owner, { move: 'riskItAll', deathId: 'd1' });
    await filled;
    expect(config).toEqual({ evaluated: { result: 7 }, resourceUpdates: ['r'] });
    expect(Object.hasOwn(owner, 'diceRoll')).toBe(false);
  });

  it('dividido pelo Foundry, não sobra divisão na ficha', async () => {
    await actor.setFlag(MODULE, 'riskItAll', 5);
    await forgetSplit(actor);
    expect(actor.getFlag(MODULE, 'riskItAll')).toBe(5);
    actor.system.deathMoveViable = false;
    await forgetSplit(actor);
    expect(actor.getFlag(MODULE, 'riskItAll')).toBe(0);
  });
});
