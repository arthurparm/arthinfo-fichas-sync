import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyDaggerheartRest, readRest } from './rest.js';

const value = (text) => ({ getFormula: () => text });
const healing = (id, applyTo, text, extra = {}) => ({
  _id: id, type: 'healing', name: '', cost: [], effects: [], damage: { resources: { [applyTo]: { applyTo, value: value(text), ...extra } } },
});
const move = (name, actions = [], extra = {}) => ({ name, img: `${name}.webp`, icon: 'fa', description: '', effects: [], actions: new Map(actions.map((action) => [action._id, action])), ...extra });
const names = {
  shortRest: { tendToWounds: { name: 'Tratar Feridas' }, prepare: { name: 'Preparar-se' }, prepareWithFriends: { name: 'Preparar-se (em grupo)' } },
  longRest: { workOnAProject: { name: 'Trabalhar em um Projeto' } },
};
const english = {
  shortRest: { tendToWounds: { name: 'Tend to Wounds' }, prepare: { name: 'Prepare' }, prepareWithFriends: { name: 'Prepare (together)' } },
  longRest: { workOnAProject: { name: 'Work on a Project' } },
};
const find = (tree, key) => key.split('.').reduce((node, part) => node?.[part], tree);

const actor = {
  id: 'a1', uuid: 'Actor.a1', getRollData: () => ({ tier: 2 }), testUserPermission: (user) => user.id === 'dono',
  system: { bonuses: { rest: { shortRest: { shortMoves: 1, longMoves: 1 }, longRest: { shortMoves: 0, longMoves: 0 } } } },
};
let hooks;
let posted;
let downtime;

beforeEach(() => {
  hooks = new Map();
  posted = [];
  class Downtime {
    constructor(owner, short) {
      Object.assign(this, { owner, short });
      downtime = this;
    }

    static DEFAULT_OPTIONS = { actions: { async takeDowntime() {
      const data = { system: { actor: this.owner.uuid, moves: Object.values(this.moveData).flatMap(({ moves }) => Object.values(moves)) } };
      const message = { updateSource: (changes) => posted.push({ ...data, ...changes }) };
      [...hooks.values()].forEach((hook) => hook(message, data));
    } } };
  }
  global.Hooks = { on: (_name, hook) => (hooks.set(hooks.size + 1, hook), hooks.size), off: (_name, id) => hooks.delete(id) };
  global.Roll = { replaceFormulaData: (text, data) => text.replace(/@tier/g, data.tier), safeEval: (text) => Function(`return (${text})`)() };
  global.ChatMessage = { getSpeaker: ({ actor: { id } }) => ({ actor: id }) };
  const i18n = { DAGGERHEART: { APPLICATIONS: { Downtime: names } } };
  global.game = {
    i18n: { localize: (key) => find(i18n, key) ?? key, _fallback: { DAGGERHEART: { APPLICATIONS: { Downtime: english } } } },
    user: { id: 'gm' },
    users: Object.assign([{ id: 'gm', isGM: true }, { id: 'dono' }, { id: 'outro' }], { activeGM: { id: 'gm' } }),
    system: {
      api: { applications: { dialogs: { Downtime } } },
      settings: { homebrew: { restMoves: {
        shortRest: { nrChoices: 2, moves: {
          tendToWounds: move('Tend to Wounds', [healing('a', 'hitPoints', '1d4 + @tier')]),
          prepare: move('Prepare', [healing('b', 'hope', '1'), { ...healing('c', 'hope', '2'), name: 'Prepare (together)' }]),
          canto: move('Cantar', [{ _id: 'd', type: 'effect', name: 'Inspirar' }], { description: '<p>Uma canção.</p>' }),
        } },
        longRest: { nrChoices: 3, moves: { workOnAProject: move('Work on a Project'), cura: move('Curar', [healing('e', 'stress', '', { fullRestore: true })]) } },
      } } },
    },
  };
});

describe('regras de descanso do mundo', () => {
  it('limites somam o bônus do Ator, e o movimento padrão vai só com a chave', () => {
    const rest = readRest(actor, (path) => `ref:${path}`);
    expect(rest.choices).toEqual({ short: { short: 3, long: 1 }, long: { short: 0, long: 3 } });
    expect(rest.moves.short).toEqual([
      { id: 'short.tendToWounds.a', key: 'tendToWounds', heals: [{ resource: 'hitPoints', formula: '1d4 + 2' }] },
      { id: 'short.prepare.b', key: 'prepare', heals: [{ resource: 'hope', formula: '1' }] },
      { id: 'short.prepare.c', key: 'prepareWithFriends', heals: [{ resource: 'hope', formula: '2' }] },
      { id: 'short.canto.d', name: 'Cantar', img: 'ref:Cantar.webp', text: 'Uma canção.' },
    ]);
    expect(rest.moves.long).toEqual([
      { id: 'long.workOnAProject.', key: 'workOnAProject' },
      { id: 'long.cura.e', name: 'Curar', img: 'ref:Curar.webp', text: '', heals: [{ resource: 'stress', full: true }] },
    ]);
  });

  it('o sistema publica o cartão: sem botão do que a ficha já somou, com o do que falta', async () => {
    await applyDaggerheartRest(actor, { type: 'short', restId: 'r1', moves: ['short.tendToWounds.a', 'short.tendToWounds.a', 'short.canto.d', 'short.prepare.c', 'nada'] });
    expect(downtime).toMatchObject({ short: true, nrChoices: { shortRest: { taken: 0, max: 0 }, longRest: { taken: 0, max: 0 } } });
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({
      speaker: { actor: 'a1' },
      flags: { 'arthinfo-fichas-sync': { restId: 'r1' } },
      system: { moves: [{ name: 'Tratar Feridas', selected: 2, actions: [] }, { name: 'Cantar', selected: 1, actions: [{ _id: 'd' }] }, { name: 'Preparar-se (em grupo)', actions: [] }] },
    });
    expect(posted[0].whisper).toBeUndefined();
    expect(hooks.size).toBe(0);
  });

  it('ação com teste, usos ou fórmula que a ficha não soma fica com o botão do Foundry', () => {
    const { moves } = game.system.settings.homebrew.restMoves.shortRest;
    const heals = (extra, text = '1d4') => {
      moves.canto.actions = new Map([['z', { ...healing('z', 'stress', text), ...extra }]]);
      return readRest(actor, String).moves.short.at(-1).heals;
    };
    expect(heals({})).toEqual([{ resource: 'stress', formula: '1d4' }]);
    expect(heals({ roll: { type: 'spellcast' } })).toBeUndefined();
    expect(heals({ uses: { max: '1' } })).toBeUndefined();
    expect(heals({}, '2d6kh')).toBeUndefined();
  });

  it('texto que o mestre editou vai no cartão, mesmo com o nome padrão', async () => {
    game.system.settings.homebrew.restMoves.shortRest.moves.tendToWounds.description = 'Aqui se cura com chá.';
    await applyDaggerheartRest(actor, { type: 'short', restId: 'r', moves: ['short.tendToWounds.a'] });
    expect(posted[0].system.moves[0]).toMatchObject({ name: 'Tratar Feridas', description: 'Aqui se cura com chá.' });
  });

  it('só para o mestre: sussurra a quem pode ver', async () => {
    await applyDaggerheartRest(actor, { type: 'short', restId: 'r', private: true });
    await applyDaggerheartRest(actor, { type: 'short', restId: 'r', private: true, gmOnly: true });
    expect(posted.map(({ whisper }) => whisper)).toEqual([['gm', 'dono'], ['gm']]);
  });

  it('outro mestre não repete, e erro do sistema não deixa o gancho preso', async () => {
    game.user = { id: 'gm2' };
    await applyDaggerheartRest(actor, { type: 'short' });
    expect(posted).toHaveLength(0);
    game.user = { id: 'gm' };
    game.system.api.applications.dialogs.Downtime.DEFAULT_OPTIONS.actions.takeDowntime = vi.fn().mockRejectedValue(new Error('x'));
    await expect(applyDaggerheartRest(actor, { type: 'short' })).rejects.toThrow('x');
    expect(hooks.size).toBe(0);
  });
});
