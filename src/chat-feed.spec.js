import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatAudience, startChatFeed } from './chat-feed.js';

const gm = { id: 'gm', isGM: true };
const ana = { id: 'ana', isGM: false };
const bia = { id: 'bia', isGM: false };
const makeActor = (id, draftId, ...owners) => ({
  id,
  getFlag: (_scope, key) => (key === 'draftId' ? draftId : undefined),
  flags: { 'arthinfo-fichas-sync': { draftId } },
  testUserPermission: (user) => user.isGM || owners.includes(user.id),
});
const message = (extra = {}) => ({ id: 'm', author: gm, whisper: [], blind: false, speaker: {}, flags: {}, getFlag: () => undefined, ...extra });

describe('chatAudience (FDD-172)', () => {
  const world = { users: [gm, ana, bia], actors: [makeActor('a1', 'd-ana', 'ana'), makeActor('a2', 'd-bia', 'bia'), makeActor('a3', 'd-duo', 'ana', 'bia')] };

  it('mensagem comum é de todos', () => {
    expect(chatAudience(message(), world).everyone).toBe(true);
  });
  it('sussurro do mestre para uma jogadora só chega na ficha dela', () => {
    expect(chatAudience(message({ whisper: ['ana'] }), world)).toEqual({ everyone: false, gm: true, drafts: ['d-ana'] });
  });
  it('sussurro entre jogadoras não aparece para o mestre', () => {
    expect(chatAudience(message({ author: ana, whisper: ['bia'] }), world)).toEqual({
      everyone: false,
      gm: false,
      drafts: ['d-ana', 'd-bia', 'd-duo'],
    });
  });
  it('rolagem cega é só do mestre, nem quem rolou vê', () => {
    expect(chatAudience(message({ author: ana, whisper: ['gm'], blind: true }), world)).toEqual({ everyone: false, gm: true, drafts: [] });
  });
  it('sussurro só entre mestres não chega em nenhuma ficha', () => {
    expect(chatAudience(message({ whisper: ['gm'] }), world).drafts).toEqual([]);
  });
  it('rolagem privada feita na ficha volta para ela, mesmo sem jogador dono no Foundry', () => {
    const roll = message({ whisper: ['gm'], speaker: { actor: 'a1' }, getFlag: (_s, key) => (key === 'rollId' ? 'r1' : undefined), flags: { 'arthinfo-fichas-sync': { rollId: 'r1' } } });
    expect(chatAudience(roll, { users: [gm], actors: world.actors }).drafts).toEqual(['d-ana']);
    const byGm = { ...roll, getFlag: (_s, key) => ({ rollId: 'r1', gmOnly: true })[key] };
    expect(chatAudience(byGm, world).drafts).toEqual([]);
  });
});

describe('startChatFeed', () => {
  const putFoundryChat = vi.fn(async () => ({}));
  const deps = (over = {}) => ({ read: (m) => m.content, images: { ensure: vi.fn(async () => {}) }, imgOf: (p) => p, isActiveGM: () => true, ...over });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    putFoundryChat.mockReset().mockResolvedValue({});
    global.game = { users: [gm], actors: [], messages: { contents: [] } };
  });
  afterEach(() => vi.useRealTimers());

  it('junta mudanças seguidas num envio só, com no máximo 50 mensagens', async () => {
    game.messages.contents = Array.from({ length: 60 }, (_, i) => message({ id: `m${i}`, timestamp: i, alias: 'Kirito', content: { title: 't', text: '', rolls: [] } }));
    const feed = startChatFeed({ putFoundryChat }, deps());
    feed.publish();
    feed.publish();
    await vi.advanceTimersByTimeAsync(500);
    expect(putFoundryChat).toHaveBeenCalledTimes(1);
    const sent = putFoundryChat.mock.calls[0][0];
    expect(sent).toHaveLength(50);
    expect(sent[49]).toMatchObject({ id: 'm59', at: 59, name: 'Kirito', title: 't', private: false });
  });
  it('envia as imagens do item e do domínio e diz de qual ficha saiu', async () => {
    const actor = { id: 'a', getFlag: () => 'd-ana' };
    game.actors = Object.assign([actor], { get: (id) => (id === 'a' ? actor : undefined) });
    const content = { title: 't', img: 'eu.webp', itemImg: 'arma.webp', domain: { id: 'blade', img: 'dom.webp' } };
    game.messages.contents = [message({ id: 'm', speaker: { actor: 'a' }, content })];
    const images = { ensure: vi.fn(async () => {}) };
    startChatFeed({ putFoundryChat }, deps({ images, imgOf: (path) => `ref:${path}` })).publish();
    await vi.advanceTimersByTimeAsync(500);
    expect(images.ensure).toHaveBeenCalledWith(['eu.webp', 'arma.webp', 'dom.webp'], new Set(['eu.webp']));
    expect(putFoundryChat.mock.calls[0][0][0]).toMatchObject({
      draftId: 'd-ana', img: 'ref:eu.webp', itemImg: 'ref:arma.webp', domain: { id: 'blade', img: 'ref:dom.webp' },
    });
  });
  it('marca o mestre falando por si, e não quando fala por um Ator', async () => {
    const author = { id: 'gm', name: 'Mestre', isGM: true };
    game.messages.contents = [message({ id: 'a', author, content: {} }), message({ id: 'b', author, content: {}, speaker: { actor: 'x', alias: 'Lobo' } })];
    startChatFeed({ putFoundryChat }, deps()).publish();
    await vi.advanceTimersByTimeAsync(500);
    expect(putFoundryChat.mock.calls[0][0].map(({ gm }) => gm)).toEqual([true, undefined]);
  });
  it('quem não é o GM ativo não envia', async () => {
    startChatFeed({ putFoundryChat }, deps({ isActiveGM: () => false })).publish();
    await vi.advanceTimersByTimeAsync(500);
    expect(putFoundryChat).not.toHaveBeenCalled();
  });
  it('mensagem que não dá para ler não derruba as outras', async () => {
    game.messages.contents = [message({ id: 'ruim' }), message({ id: 'boa', content: { title: 'ok' } })];
    startChatFeed({ putFoundryChat }, deps({ read: (m) => { if (m.id === 'ruim') throw new Error('x'); return m.content; } })).publish();
    await vi.advanceTimersByTimeAsync(500);
    expect(putFoundryChat.mock.calls[0][0].map((m) => m.id)).toEqual(['boa']);
  });
  it('tenta de novo quando a API cai, e espera 5 minutos quando ela recusa', async () => {
    putFoundryChat.mockRejectedValueOnce(new Error('rede'));
    const feed = startChatFeed({ putFoundryChat }, deps());
    feed.publish();
    await vi.advanceTimersByTimeAsync(31_000);
    expect(putFoundryChat).toHaveBeenCalledTimes(2);
    putFoundryChat.mockRejectedValueOnce(Object.assign(new Error('404'), { status: 404 }));
    feed.publish();
    await vi.advanceTimersByTimeAsync(500);
    feed.publish();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(putFoundryChat).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(putFoundryChat).toHaveBeenCalledTimes(4);
  });
});
