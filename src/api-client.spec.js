import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ArthinfoApiClient } from './api-client.js';

class MockEventSource {
  constructor(url) {
    this.url = url;
    this.onopen = null;
    this.onmessage = null;
    this.onerror = null;
    this.closed = false;
    this.readyState = 0;
    this.listeners = {};
    MockEventSource.instances.push(this);
  }

  addEventListener(type, fn) {
    (this.listeners[type] ??= []).push(fn);
  }

  emit(type, event) {
    for (const fn of this.listeners[type] ?? []) fn(event);
  }

  close() {
    this.closed = true;
    this.readyState = 2;
  }
}
MockEventSource.instances = [];
MockEventSource.CONNECTING = 0;
MockEventSource.OPEN = 1;
MockEventSource.CLOSED = 2;

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

function makeClient(overrides = {}) {
  return new ArthinfoApiClient({
    mesaKey: 'ra_mesa_abc',
    baseUrl: 'https://api.runarcana.org/',
    ...overrides,
  });
}

beforeEach(() => {
  global.foundry = { utils: { randomID: () => 'client-test-id' } };
  global.fetch = vi.fn();
  MockEventSource.instances = [];
  global.EventSource = MockEventSource;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ArthinfoApiClient', () => {
  it('envia X-Mesa-Key e Authorization Bearer ao listar fichas', async () => {
    fetch.mockResolvedValue(jsonResponse([]));
    await makeClient().listDrafts();

    expect(fetch).toHaveBeenCalledWith('https://api.runarcana.org/api/drafts', {
      signal: expect.any(AbortSignal),
      headers: {
        'X-Mesa-Key': 'ra_mesa_abc',
        Authorization: 'Bearer ra_mesa_abc',
      },
    });
  });

  it('envia os mesmos headers no GET e PUT de uma ficha, com X-Client-Id no PUT', async () => {
    fetch.mockResolvedValue(jsonResponse({ id: 'd1' }));
    const client = makeClient();

    await client.getDraft('d1');
    expect(fetch).toHaveBeenLastCalledWith('https://api.runarcana.org/api/drafts/d1', {
      signal: expect.any(AbortSignal),
      headers: {
        'X-Mesa-Key': 'ra_mesa_abc',
        Authorization: 'Bearer ra_mesa_abc',
      },
    });

    await client.saveDraft('d1', { title: 'A', assignedUserId: 'player-1', updatedAt: '2026-01-01T10:00:00.000Z' });
    expect(fetch).toHaveBeenLastCalledWith('https://api.runarcana.org/api/drafts/d1', {
      signal: expect.any(AbortSignal),
      method: 'PUT',
      headers: {
        'X-Mesa-Key': 'ra_mesa_abc',
        Authorization: 'Bearer ra_mesa_abc',
        'Content-Type': 'application/json',
        'X-Client-Id': 'client-test-id',
        'If-Match': '2026-01-01T10:00:00.000Z',
      },
      body: JSON.stringify({ title: 'A', updatedAt: '2026-01-01T10:00:00.000Z' }),
    });
  });

  it('em 409 expõe o draft atual do servidor sem descartar o status', async () => {
    fetch.mockResolvedValue(
      jsonResponse(
        {
          error: 'Ficha foi modificada por outra origem desde a última leitura.',
          current: { id: 'd1', updatedAt: '2026-01-01T10:05:00.000Z', concept: { name: 'Lyra' } },
        },
        409,
      ),
    );

    await expect(
      makeClient().saveDraft('d1', { title: 'A', updatedAt: '2026-01-01T10:00:00.000Z' }),
    ).rejects.toMatchObject({
      status: 409,
      current: { id: 'd1', updatedAt: '2026-01-01T10:05:00.000Z', concept: { name: 'Lyra' } },
    });
  });

  it('PATCH da ficha manda só o patch, com If-Match e X-Client-Id (FDD-78)', async () => {
    fetch.mockResolvedValue(jsonResponse({ id: 'd1', updatedAt: 't1' }));

    const saved = await makeClient().patchDraft(
      'd1',
      { set: { 'derivedStats.currentHp': 5 } },
      '2026-01-01T10:00:00.000Z',
    );

    expect(saved).toEqual({ id: 'd1', updatedAt: 't1' });
    expect(fetch).toHaveBeenLastCalledWith('https://api.runarcana.org/api/drafts/d1', {
      signal: expect.any(AbortSignal),
      method: 'PATCH',
      headers: {
        'X-Mesa-Key': 'ra_mesa_abc',
        Authorization: 'Bearer ra_mesa_abc',
        'Content-Type': 'application/json',
        'X-Client-Id': 'client-test-id',
        'If-Match': '2026-01-01T10:00:00.000Z',
      },
      body: JSON.stringify({ set: { 'derivedStats.currentHp': 5 } }),
    });
  });

  it('PATCH em 409 expõe o current; em 404 expõe o code; em HTML (API antiga) só o status', async () => {
    fetch.mockResolvedValueOnce(jsonResponse({ error: 'x', current: { id: 'd1', updatedAt: 't9' } }, 409));
    await expect(makeClient().patchDraft('d1', { set: {} }, 't0')).rejects.toMatchObject({
      status: 409,
      current: { id: 'd1', updatedAt: 't9' },
    });

    fetch.mockResolvedValueOnce(jsonResponse({ error: 'Ficha não encontrada.', code: 'DRAFT_NOT_FOUND' }, 404));
    await expect(makeClient().patchDraft('d1', { set: {} }, 't0')).rejects.toMatchObject({
      status: 404,
      code: 'DRAFT_NOT_FOUND',
    });

    fetch.mockResolvedValueOnce({
      ok: false,
      status: 404,
      json: async () => {
        throw new Error('not json');
      },
    });
    const error = await makeClient().patchDraft('d1', { set: {} }, 't0').catch((e) => e);
    expect(error.status).toBe(404);
    expect(error.code).toBeUndefined();
  });

  it('retorna null quando o GET da ficha responde 404', async () => {
    fetch.mockResolvedValue(jsonResponse(null, 404));
    expect(await makeClient().getDraft('missing')).toBeNull();
  });

  it('falha sem chave da mesa, sem chamar fetch', async () => {
    const client = makeClient({ mesaKey: '  ' });
    await expect(client.listDrafts()).rejects.toThrow('Chave da mesa não configurada.');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('PUT de compêndio sem chave da mesa falha sem chamar fetch', async () => {
    fetch.mockResolvedValue(jsonResponse({ ok: true }));

    await expect(makeClient({ mesaKey: '' }).putCompendiumItemsBatch([{ name: 'Adaga' }])).rejects.toThrow(
      'Chave da mesa não configurada.',
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it('PUT de compêndio nunca manda X-Sync-Key, mesmo que o cliente receba uma (FDD-74)', async () => {
    fetch.mockResolvedValue(jsonResponse({ ok: true }));

    await makeClient({ syncKey: 'global-sync' }).putCompendiumItemsBatch([{ name: 'Adaga' }]);
    expect(fetch.mock.calls[0][1].headers['X-Sync-Key']).toBeUndefined();
    expect(fetch.mock.calls[0][1].headers['X-Mesa-Key']).toBe('ra_mesa_abc');
  });

  it('getMyCompendium consulta /compendium/mine com a chave da mesa', async () => {
    fetch.mockResolvedValue(jsonResponse({ total: 3, packs: [{ packId: 'world.a', count: 3 }] }));

    const result = await makeClient().getMyCompendium();
    expect(result.total).toBe(3);
    expect(fetch.mock.calls[0][0]).toBe('https://api.runarcana.org/api/compendium/mine');
    expect(fetch.mock.calls[0][1].headers['X-Mesa-Key']).toBe('ra_mesa_abc');
  });

  it('clearMyCompendium: DELETE sem filtro e com packId codificado', async () => {
    fetch.mockResolvedValue(jsonResponse({ deleted: 5 }));

    expect(await makeClient().clearMyCompendium()).toEqual({ deleted: 5 });
    expect(fetch.mock.calls[0][0]).toBe('https://api.runarcana.org/api/compendium/items');
    expect(fetch.mock.calls[0][1].method).toBe('DELETE');

    await makeClient().clearMyCompendium('world.meu pack');
    expect(fetch.mock.calls[1][0]).toBe('https://api.runarcana.org/api/compendium/items?packId=world.meu%20pack');
  });

  it('clearMyCompendium propaga o status quando a API recusa', async () => {
    fetch.mockResolvedValue(jsonResponse({ error: 'x' }, 401));
    const error = await makeClient().clearMyCompendium().catch((e) => e);
    expect(error.status).toBe(401);
  });

  it('PUT de compêndio só com chave da mesa: compêndio escopado à mesa', async () => {
    fetch.mockResolvedValue(jsonResponse({ ok: true }));

    await makeClient().putCompendiumItemsBatch([{ name: 'Adaga Homebrew' }]);
    expect(fetch.mock.calls[0][1].headers).toEqual({
      'Content-Type': 'application/json',
      'X-Mesa-Key': 'ra_mesa_abc',
      Authorization: 'Bearer ra_mesa_abc',
    });
  });
});

describe('openStream — ticket em vez da chave na URL (FDD-46)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function ticketResponse(ticket = 'tkt-1') {
    return jsonResponse({ ticket, expiresAt: '2026-01-01T10:02:00.000Z' }, 201);
  }

  it('pede o ticket por POST com a chave no header e abre o SSE só com ?ticket=', async () => {
    fetch.mockResolvedValue(ticketResponse('tkt-1'));
    const handle = await makeClient().openStream('d1', () => {}, () => {});

    expect(fetch).toHaveBeenCalledWith('https://api.runarcana.org/api/drafts/d1/stream-ticket', {
      signal: expect.any(AbortSignal),
      method: 'POST',
      headers: {
        'X-Mesa-Key': 'ra_mesa_abc',
        Authorization: 'Bearer ra_mesa_abc',
      },
    });
    expect(MockEventSource.instances).toHaveLength(1);
    expect(MockEventSource.instances[0].url).toBe(
      'https://api.runarcana.org/api/drafts/d1/stream?ticket=tkt-1',
    );
    expect(MockEventSource.instances[0].url).not.toContain('ra_mesa_');

    handle.close();
    expect(MockEventSource.instances[0].closed).toBe(true);
  });

  it('falha na primeira conexão propaga o status pro chamador (chave inválida = 401)', async () => {
    fetch.mockResolvedValue(jsonResponse({ error: 'Token inválido ou ausente.' }, 401));

    await expect(makeClient().openStream('d1', () => {}, () => {})).rejects.toMatchObject({ status: 401 });
    expect(MockEventSource.instances).toHaveLength(0);
  });

  it('entrega mensagens parseadas ao onMessage', async () => {
    fetch.mockResolvedValue(ticketResponse());
    const onMessage = vi.fn();
    await makeClient().openStream('d1', onMessage, () => {});

    MockEventSource.instances[0].onmessage({ data: JSON.stringify({ draftId: 'd1', data: { hp: 3 } }) });

    expect(onMessage).toHaveBeenCalledWith({ draftId: 'd1', data: { hp: 3 } });
  });

  it('entrega evento SSE nomeado "roll" ao onMessage', async () => {
    fetch.mockResolvedValue(ticketResponse());
    const onMessage = vi.fn();
    await makeClient().openStream('d1', onMessage, () => {});

    MockEventSource.instances[0].emit('roll', {
      data: JSON.stringify({ draftId: 'd1', roll: { kind: 'damage', total: 7 } }),
    });

    expect(onMessage).toHaveBeenCalledWith({ draftId: 'd1', roll: { kind: 'damage', total: 7 } });
  });

  it('entrega evento SSE nomeado "item-equip" ao onMessage', async () => {
    fetch.mockResolvedValue(ticketResponse());
    const onMessage = vi.fn();
    await makeClient().openStream('d1', onMessage, () => {});

    MockEventSource.instances[0].emit('item-equip', {
      data: JSON.stringify({ draftId: 'd1', itemEquip: { itemId: 'item-1', equipped: true } }),
    });

    expect(onMessage).toHaveBeenCalledWith({ draftId: 'd1', itemEquip: { itemId: 'item-1', equipped: true } });
  });

  it('entrega evento SSE nomeado "item-cast" ao onMessage', async () => {
    fetch.mockResolvedValue(ticketResponse());
    const onMessage = vi.fn();
    await makeClient().openStream('d1', onMessage, () => {});

    MockEventSource.instances[0].emit('item-cast', {
      data: JSON.stringify({ draftId: 'd1', itemCast: { itemId: 'spell-1', using: 'slot', slotLevel: 1 } }),
    });

    expect(onMessage).toHaveBeenCalledWith({
      draftId: 'd1',
      itemCast: { itemId: 'spell-1', using: 'slot', slotLevel: 1 },
    });
  });

  it('entrega eventos SSE nomeados "rest" e "spell-slot" ao onMessage', async () => {
    fetch.mockResolvedValue(ticketResponse());
    const onMessage = vi.fn();
    await makeClient().openStream('d1', onMessage, () => {});

    MockEventSource.instances[0].emit('rest', {
      data: JSON.stringify({ draftId: 'd1', rest: { type: 'long' } }),
    });
    MockEventSource.instances[0].emit('spell-slot', {
      data: JSON.stringify({ draftId: 'd1', spellSlot: { level: 2, value: 1 } }),
    });

    expect(onMessage).toHaveBeenCalledWith({ draftId: 'd1', rest: { type: 'long' } });
    expect(onMessage).toHaveBeenCalledWith({ draftId: 'd1', spellSlot: { level: 2, value: 1 } });
  });

  it('onStatus (FDD-75): connecting → open → reconnecting → open → closed', async () => {
    fetch.mockResolvedValue(ticketResponse());
    const onStatus = vi.fn();
    const handle = await makeClient().openStream('d1', () => {}, () => {}, { onStatus });
    const source = MockEventSource.instances[0];

    source.onopen();
    source.readyState = 0;
    source.onerror(new Error('API reiniciando'));
    source.onopen();
    handle.close();

    expect(onStatus.mock.calls.map(([state]) => state)).toEqual(['connecting', 'open', 'reconnecting', 'open', 'closed']);
  });

  it('onStatus (FDD-75): ticket recusado com 403 na reconexão vira closed', async () => {
    fetch.mockResolvedValueOnce(ticketResponse('tkt-1')).mockResolvedValueOnce(jsonResponse({ error: 'sem acesso' }, 403));
    const onStatus = vi.fn();
    await makeClient().openStream('d1', () => {}, () => {}, { onStatus });
    const source = MockEventSource.instances[0];
    source.readyState = 2;
    source.onerror(new Error('401'));
    await vi.advanceTimersByTimeAsync(2000);

    expect(onStatus.mock.calls.at(-1)[0]).toBe('closed');
  });

  it('ticket vencido (EventSource CLOSED) → reabre com ticket novo depois do backoff', async () => {
    fetch.mockResolvedValueOnce(ticketResponse('tkt-1')).mockResolvedValueOnce(ticketResponse('tkt-2'));
    const onError = vi.fn();
    await makeClient().openStream('d1', () => {}, onError);
    const first = MockEventSource.instances[0];

    first.readyState = 2;
    first.onerror(new Error('401'));

    expect(onError).toHaveBeenCalledTimes(1);
    expect(first.closed).toBe(true);
    expect(MockEventSource.instances).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(2000);

    expect(fetch).toHaveBeenCalledTimes(2);
    expect(MockEventSource.instances).toHaveLength(2);
    expect(MockEventSource.instances[1].url).toContain('ticket=tkt-2');
  });

  it('queda curta (EventSource CONNECTING) deixa o nativo reconectar — não pede ticket novo', async () => {
    fetch.mockResolvedValue(ticketResponse());
    await makeClient().openStream('d1', () => {}, () => {});
    const source = MockEventSource.instances[0];

    source.readyState = 0;
    source.onerror(new Error('blip'));
    await vi.advanceTimersByTimeAsync(60_000);

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(MockEventSource.instances).toHaveLength(1);
    expect(source.closed).toBe(false);
  });

  it('POST do ticket com 403/404 na reconexão não fica em loop', async () => {
    fetch
      .mockResolvedValueOnce(ticketResponse('tkt-1'))
      .mockResolvedValueOnce(jsonResponse({ error: 'Sem permissão para esta ficha.' }, 403));
    const onError = vi.fn();
    await makeClient().openStream('d1', () => {}, onError);

    MockEventSource.instances[0].readyState = 2;
    MockEventSource.instances[0].onerror(new Error('401'));
    await vi.advanceTimersByTimeAsync(120_000);

    expect(fetch).toHaveBeenCalledTimes(2);
    expect(MockEventSource.instances).toHaveLength(1);
    expect(onError).toHaveBeenLastCalledWith(expect.objectContaining({ status: 403 }));
  });

  it('close() cancela a reconexão pendente e não reabre nada', async () => {
    fetch.mockResolvedValue(ticketResponse());
    const handle = await makeClient().openStream('d1', () => {}, () => {});

    MockEventSource.instances[0].readyState = 2;
    MockEventSource.instances[0].onerror(new Error('401'));
    handle.close();
    await vi.advanceTimersByTimeAsync(120_000);

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(MockEventSource.instances).toHaveLength(1);
  });
});

describe('getHealth e getMesaPresence (FDD-75)', () => {
  it('getHealth não lança: rede fora vira ok=false', async () => {
    fetch.mockRejectedValueOnce(new Error('Failed to fetch'));
    await expect(makeClient().getHealth()).resolves.toMatchObject({ ok: false, error: 'Failed to fetch' });
  });

  it('getHealth lê versão e estado do banco', async () => {
    fetch.mockResolvedValueOnce(jsonResponse({ ok: true, version: '0.0.53', db: 'ok' }));
    await expect(makeClient().getHealth()).resolves.toMatchObject({ ok: true, version: '0.0.53', db: 'ok' });
    fetch.mockResolvedValueOnce(jsonResponse({ ok: false, version: '0.0.53', db: 'indisponivel' }, 503));
    await expect(makeClient().getHealth()).resolves.toMatchObject({ ok: false, db: 'indisponivel', error: 'HTTP 503' });
  });

  it('getMesaPresence usa a chave no header e propaga o status no erro', async () => {
    fetch.mockResolvedValueOnce(jsonResponse({ mesaId: 'm1', online: [] }));
    await expect(makeClient().getMesaPresence('m1')).resolves.toEqual({ mesaId: 'm1', online: [] });
    expect(fetch.mock.calls[0][0]).toBe('https://api.runarcana.org/api/mesas/m1/presence');
    expect(fetch.mock.calls[0][1].headers['X-Mesa-Key']).toBe('ra_mesa_abc');

    fetch.mockResolvedValue(jsonResponse({ error: 'x' }, 403));
    await expect(makeClient().getMesaPresence('m1')).rejects.toMatchObject({ status: 403 });
  });
});

describe('listDrafts', () => {
  it('propaga o status HTTP no erro para a UI distinguir chave inválida', async () => {
    fetch.mockResolvedValue(jsonResponse({ error: 'Token inválido ou ausente.' }, 401));

    await expect(makeClient().listDrafts()).rejects.toMatchObject({ status: 401 });
  });

  it('propaga o status também quando a falha não é de autenticação', async () => {
    fetch.mockResolvedValue(jsonResponse({}, 500));

    await expect(makeClient().listDrafts()).rejects.toMatchObject({ status: 500 });
  });
});

describe('timeout das requisições (FDD-42)', () => {
  function hangingFetch() {
    return vi.fn((_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }));
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('GET que nunca responde estoura em 20s, tenta de novo uma vez e então erra com TIMEOUT', async () => {
    global.fetch = hangingFetch();
    const pending = makeClient().getDraft('d1').catch((error) => error);

    await vi.advanceTimersByTimeAsync(20_000);
    expect(fetch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(20_000);

    const error = await pending;
    expect(error.code).toBe('TIMEOUT');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('PUT não repete sozinho: um timeout e pronto', async () => {
    global.fetch = hangingFetch();
    const pending = makeClient().saveDraft('d1', { updatedAt: 'x' }).catch((error) => error);

    await vi.advanceTimersByTimeAsync(20_000);

    const error = await pending;
    expect(error.code).toBe('TIMEOUT');
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe('postFoundryPresence (FDD-125)', () => {
  it('manda o estado com a chave da mesa e repassa keepalive', async () => {
    fetch.mockResolvedValue(jsonResponse({ state: 'offline' }));
    await makeClient().postFoundryPresence('offline', { keepalive: true });
    const [url, options] = fetch.mock.calls[0];
    expect(url).toBe('https://api.runarcana.org/api/foundry-presence');
    expect(options.method).toBe('POST');
    expect(options.keepalive).toBe(true);
    expect(options.headers['X-Mesa-Key']).toBe('ra_mesa_abc');
    expect(JSON.parse(options.body)).toEqual({ state: 'offline' });
  });

  it('propaga o status HTTP no erro', async () => {
    fetch.mockResolvedValue(jsonResponse({}, 404));
    await expect(makeClient().postFoundryPresence('online')).rejects.toMatchObject({ status: 404 });
  });
});

describe('putFoundryChat (FDD-172)', () => {
  it('manda a lista com a chave da mesa e repassa o status no erro', async () => {
    fetch.mockResolvedValueOnce(jsonResponse({ ok: true }));
    await makeClient().putFoundryChat([{ id: 'm1' }]);
    const [url, options] = fetch.mock.calls[0];
    expect(url).toBe('https://api.runarcana.org/api/foundry-chat');
    expect(options.method).toBe('PUT');
    expect(options.headers['X-Mesa-Key']).toBe('ra_mesa_abc');
    expect(JSON.parse(options.body)).toEqual({ messages: [{ id: 'm1' }] });
    fetch.mockResolvedValue(jsonResponse({}, 403));
    await expect(makeClient().putFoundryChat([])).rejects.toMatchObject({ status: 403 });
  });
});
