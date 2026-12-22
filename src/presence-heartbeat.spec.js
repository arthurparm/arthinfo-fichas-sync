import { describe, expect, it, vi } from 'vitest';
import { HEARTBEAT_INTERVAL_MS, startPresenceHeartbeat } from './presence-heartbeat.js';

function setup({ active = true, other = false, post } = {}) {
  const apiClient = { postFoundryPresence: post ?? vi.fn(async () => ({})) };
  const state = { active, other };
  let tick = null;
  let pageHide = null;
  const clearInterval = vi.fn();
  const onError = vi.fn();
  const handle = startPresenceHeartbeat(apiClient, {
    isActiveGM: () => state.active,
    otherGmActive: () => state.other,
    setInterval: (fn, ms) => {
      tick = { fn, ms };
      return 7;
    },
    clearInterval,
    addPageHideListener: (fn) => {
      pageHide = fn;
    },
    onError,
  });
  return { apiClient, handle, state, clearInterval, onError, tick: () => tick, pageHide: () => pageHide };
}

describe('startPresenceHeartbeat', () => {
  it('quem não é o GM ativo não manda online nem offline', () => {
    const { apiClient, tick, pageHide } = setup({ active: false });
    tick().fn();
    pageHide()();
    expect(apiClient.postFoundryPresence).not.toHaveBeenCalled();
  });

  it('manda online ao iniciar e a cada intervalo; reavalia o GM ativo a cada sinal', () => {
    const { apiClient, tick, state } = setup();
    expect(apiClient.postFoundryPresence).toHaveBeenCalledWith('online');
    expect(tick().ms).toBe(HEARTBEAT_INTERVAL_MS);
    tick().fn();
    expect(apiClient.postFoundryPresence).toHaveBeenCalledTimes(2);
    state.active = false;
    tick().fn();
    expect(apiClient.postFoundryPresence).toHaveBeenCalledTimes(2);
  });

  it('manda offline com keepalive ao fechar a página quando é o último GM', () => {
    const { apiClient, pageHide } = setup();
    pageHide()();
    expect(apiClient.postFoundryPresence).toHaveBeenLastCalledWith('offline', { keepalive: true });
  });

  it('não manda offline se outro GM continua no mundo', () => {
    const { apiClient, pageHide } = setup({ other: true });
    pageHide()();
    expect(apiClient.postFoundryPresence).toHaveBeenCalledTimes(1);
  });

  it('stop() para os sinais', () => {
    const { apiClient, handle, tick, clearInterval, pageHide } = setup();
    handle.stop();
    tick().fn();
    pageHide()();
    expect(clearInterval).toHaveBeenCalledWith(7);
    expect(apiClient.postFoundryPresence).toHaveBeenCalledTimes(1);
  });

  it('erro de rede não propaga e segue tentando', async () => {
    const post = vi.fn(async () => {
      throw Object.assign(new Error('x'), { status: 500 });
    });
    const { onError, tick, clearInterval } = setup({ post });
    await vi.waitFor(() => expect(onError).toHaveBeenCalled());
    tick().fn();
    expect(post).toHaveBeenCalledTimes(2);
    expect(clearInterval).not.toHaveBeenCalled();
  });

  // post que recusa enquanto `status` estiver definido.
  function refusingPost(status) {
    const api = { status };
    const post = vi.fn(async () => {
      if (api.status) throw Object.assign(new Error('x'), { status: api.status });
      return {};
    });
    return { api, post };
  }

  // Roda N intervalos e devolve em quais deles saiu um sinal.
  async function ticksWithSignal(tick, post, count) {
    const sent = [];
    for (let i = 1; i <= count; i += 1) {
      const before = post.mock.calls.length;
      tick().fn();
      if (post.mock.calls.length > before) sent.push(i);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    return sent;
  }

  it.each([401, 403, 404])('%i passageiro: tenta de novo no intervalo seguinte e volta ao ritmo normal', async (status) => {
    const { api, post } = refusingPost(status);
    const { onError, tick, clearInterval } = setup({ post });
    await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
    api.status = null;
    expect(await ticksWithSignal(tick, post, 4)).toEqual([1, 2, 3, 4]);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(clearInterval).not.toHaveBeenCalled();
  });

  it('recusa que persiste espaça as tentativas até 5 min, sem parar, e se recupera', async () => {
    const { api, post } = refusingPost(401);
    const { onError, tick } = setup({ post });
    await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
    expect(await ticksWithSignal(tick, post, 45)).toEqual([1, 3, 7, 15, 25, 35, 45]);
    api.status = null;
    expect(await ticksWithSignal(tick, post, 12)).toEqual([10, 11, 12]);
    // O recuo recomeça do zero na próxima recusa.
    api.status = 401;
    expect(await ticksWithSignal(tick, post, 4)).toEqual([1, 2, 4]);
  });

  it('durante o recuo, fechar a página ainda manda offline', async () => {
    const { post } = refusingPost(404);
    const { onError, tick, pageHide } = setup({ post });
    await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
    await ticksWithSignal(tick, post, 2);
    pageHide()();
    expect(post).toHaveBeenLastCalledWith('offline', { keepalive: true });
  });
});
