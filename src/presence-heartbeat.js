// Heartbeat de presença do Foundry (FDD-125): enquanto o mundo está aberto,
// o GM ativo avisa a API a cada 30s que o módulo está vivo; ao fechar a aba
// manda "offline" na hora. Sem isso, a ficha do jogador no site ficaria com HP
// e slots congelados sem aviso quando o mestre fecha o mundo.
//
// Só o GM ativo manda (mesmo critério dos apply-*.js): com dois GMs, um
// "offline" do que sai faria os jogadores verem "Foundry offline" com o mundo
// aberto. No pagehide, quem sai só manda "offline" se não restar outro GM.
export const HEARTBEAT_INTERVAL_MS = 30_000;

// Recusa da API (chave ou rota) não some sozinha na maioria das vezes, então
// espaçamos as tentativas para não sujar o console; mas nunca paramos: uma recusa
// passageira deixaria o site em "Foundry offline" até alguém recarregar o mundo.
const REFUSED_STATUSES = new Set([401, 403, 404]);
// 10 intervalos = 5 min entre tentativas.
const MAX_INTERVALS_BETWEEN_TRIES = 10;

/**
 * Quantos intervalos esperar após N recusas seguidas: 1, 2, 4, 8, 10. A primeira
 * nova tentativa vem no intervalo normal porque a API dá o Foundry como offline
 * após 90s sem sinal: uma recusa isolada não pode chegar lá.
 */
function intervalsUntilRetry(refusals) {
  return Math.min(2 ** (refusals - 1), MAX_INTERVALS_BETWEEN_TRIES);
}

/**
 * @param {{ postFoundryPresence: (state: 'online'|'offline', options?: object) => Promise<unknown> }} apiClient
 * @param {{ isActiveGM: () => boolean, otherGmActive: () => boolean,
 *   setInterval?: Function, clearInterval?: Function,
 *   addPageHideListener?: (fn: () => void) => void, onError?: (error: Error) => void }} deps
 */
export function startPresenceHeartbeat(apiClient, deps) {
  const {
    isActiveGM,
    otherGmActive,
    setInterval: setIntervalFn = globalThis.setInterval,
    clearInterval: clearIntervalFn = globalThis.clearInterval,
    addPageHideListener = (fn) => globalThis.addEventListener?.('pagehide', fn),
    onError = (error) => console.warn('Arthinfo Fichas | Falha ao enviar a presença do Foundry:', error?.message ?? error),
  } = deps;

  let stopped = false;
  let timer = null;
  let refusals = 0;
  let ticksToSkip = 0;
  const stop = () => {
    stopped = true;
    if (timer !== null) clearIntervalFn(timer);
  };

  const beat = () => {
    if (stopped || !isActiveGM()) return;
    if (ticksToSkip > 0) {
      ticksToSkip -= 1;
      return;
    }
    Promise.resolve(apiClient.postFoundryPresence('online')).then(
      () => {
        refusals = 0;
        ticksToSkip = 0;
      },
      (error) => {
        // Rede fora ou 5xx: segue no intervalo normal.
        refusals = REFUSED_STATUSES.has(error?.status) ? refusals + 1 : 0;
        ticksToSkip = refusals > 0 ? intervalsUntilRetry(refusals) - 1 : 0;
        onError(error);
      },
    );
  };

  beat();
  timer = setIntervalFn(beat, HEARTBEAT_INTERVAL_MS);

  // keepalive deixa o fetch terminar mesmo com a página fechando.
  addPageHideListener(() => {
    if (stopped || !isActiveGM() || otherGmActive()) return;
    Promise.resolve(apiClient.postFoundryPresence('offline', { keepalive: true })).catch(() => {});
  });

  return { stop };
}
