// Menu do item na ficha do site: enviar ao chat, editar, remover e equipar (FDD-172).
import { escapeChatHtml } from '../../chat-roll.js';
import { secretBlocks } from './sheet-mapper.js';

// Um GM só: dois publicariam a mensagem em dobro.
const isActiveGM = () => game.user?.id === game.users?.activeGM?.id;

const paragraphs = (text) =>
  text
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => `<p>${escapeChatHtml(line.trim())}</p>`)
    .join('');

export async function applyItemCommand(actor, { itemId, action, name, text }) {
  if (!isActiveGM()) return;
  const item = actor.items.get(itemId);
  if (!item) return;
  if (action === 'chat') await item.toChat(item.uuid);
  else if (action === 'delete') await item.delete();
  else if (action === 'edit') {
    // Só o que a pessoa mudou: o texto do site é simples e apagaria a formatação.
    const update = {};
    if (name) update.name = name;
    if (typeof text === 'string') {
      // A ficha não mostra o que o mestre escondeu; editar não pode apagar isso.
      update['system.description'] = paragraphs(text) + secretBlocks(item.system.description).join('');
    }
    if (Object.keys(update).length) await item.update(update);
  }
}

export async function applyDaggerheartEquip(actor, { itemId, equipped }) {
  if (!isActiveGM()) return;
  const item = actor.items.get(itemId);
  if (!['weapon', 'armor'].includes(item?.type) || item.system.equipped === equipped) return;
  // Mesmo caminho da ficha do sistema: uma armadura só, e a regra de mãos é dele.
  if (equipped && item.type === 'armor') await actor.system.armor?.update({ 'system.equipped': false });
  if (equipped && item.type === 'weapon') await actor.system.constructor.unequipBeforeEquip?.call(actor.system, item);
  await item.update({ 'system.equipped': equipped });
}
