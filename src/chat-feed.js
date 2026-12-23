// Chat do Foundry -> ficha do site (FDD-172). O GM ativo manda para a API as
// últimas mensagens já com o público de cada uma: só o Foundry sabe quem recebeu
// um sussurro e quem é dono de cada Ator. A API filtra por quem abre a ficha.
import { readFlag } from './module-id.js';

export const CHAT_LIMIT = 50;
const DEBOUNCE_MS = 400;
const RETRY_MS = 30_000;
// Rota ausente (API antiga) ou chave recusada: insistir logo não muda nada, mas pode ser passageiro.
const REFUSED_RETRY_MS = 5 * 60_000;

/** Quem pode ler: todos, o mestre e quais fichas. Na dúvida, fica de fora. */
export function chatAudience(message, { users, actors }) {
  const whisper = message.whisper ?? [];
  if (!whisper.length && !message.blind) return { everyone: true, gm: true, drafts: [] };

  // Rolagem cega: nem quem rolou vê o resultado.
  const readers = new Set(message.blind ? whisper : [...whisper, message.author?.id]);
  const people = [...users];
  const drafts = [];
  for (const actor of actors) {
    const draftId = readFlag(actor, 'draftId');
    if (!draftId || message.blind) continue;
    const owners = people.filter((user) => !user.isGM && actor.testUserPermission(user, 'OWNER'));
    // Dois donos: a API não sabe qual deles abriu a ficha, então precisam ler os dois.
    const allRead = owners.length > 0 && owners.every((user) => readers.has(user.id));
    const ownSiteRoll =
      Boolean(readFlag(message, 'rollId') || readFlag(message, 'restId')) && !readFlag(message, 'gmOnly') && message.speaker?.actor === actor.id;
    if (allRead || ownSiteRoll) drafts.push(draftId);
  }
  // Sussurro entre jogadores não é do mestre, mesmo saindo do computador dele.
  return { everyone: false, gm: people.some((user) => user.isGM && readers.has(user.id)), drafts };
}

/**
 * @param read mensagem -> { kind, title, text, rolls, img, itemImg, domain, ... } do sistema do mundo
 * @returns {{ publish: () => void }} agenda o envio do estado atual do chat
 */
export function startChatFeed(apiClient, { read, images, imgOf, isActiveGM }) {
  let timer = null;
  let sending = false;
  let refusedUntil = 0;

  const schedule = (delay) => {
    if (!isActiveGM()) return;
    clearTimeout(timer);
    timer = setTimeout(send, Math.max(delay, refusedUntil - Date.now()));
  };

  async function send() {
    timer = null;
    if (sending) return schedule(DEBOUNCE_MS);
    sending = true;
    try {
      const entries = [];
      for (const message of game.messages.contents.slice(-CHAT_LIMIT)) {
        try {
          const content = read(message);
          if (content) entries.push({ message, content });
        } catch (error) {
          console.warn(`Arthinfo Fichas | Mensagem ${message.id} do chat não pôde ser lida:`, error);
        }
      }
      await images.ensure(
        entries.flatMap(({ content }) => [content.img, content.itemImg, content.domain?.img]).filter(Boolean),
        // Retrato que o chat subir primeiro é o mesmo da ficha: vai no tamanho dela.
        new Set(entries.map(({ content }) => content.img).filter(Boolean)),
      );
      const messages = entries.map(({ message, content }) => ({
        ...content,
        id: message.id,
        at: message.timestamp,
        name: message.alias || message.speaker?.alias || message.author?.name || '',
        img: imgOf(content.img),
        ...(content.itemImg ? { itemImg: imgOf(content.itemImg) } : {}),
        ...(content.domain ? { domain: { ...content.domain, img: imgOf(content.domain.img) } } : {}),
        // O mestre falando por si, sem personagem.
        ...(message.author?.isGM && !message.speaker?.actor ? { gm: true } : {}),
        // De qual ficha saiu: a API devolve só se é a que está aberta.
        draftId: readFlag(game.actors.get?.(message.speaker?.actor), 'draftId'),
        private: Boolean(message.whisper?.length || message.blind),
        audience: chatAudience(message, game),
      }));
      await apiClient.putFoundryChat(messages);
    } catch (error) {
      const refused = [401, 403, 404].includes(error?.status);
      if (refused) refusedUntil = Date.now() + REFUSED_RETRY_MS;
      schedule(refused ? REFUSED_RETRY_MS : RETRY_MS);
      console.warn('Arthinfo Fichas | O chat não foi enviado para a ficha:', error?.message ?? error);
    } finally {
      sending = false;
    }
  }

  return { publish: () => schedule(DEBOUNCE_MS) };
}
