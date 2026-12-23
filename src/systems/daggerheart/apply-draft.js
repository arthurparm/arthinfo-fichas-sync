// Ficha do site -> Ator de Daggerheart: só o bloco `live` (marcas, cofre e
// quantidades). O resto é do Foundry e nunca é escrito daqui.
import { MARKS } from './sheet-mapper.js';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const clamp = (value, max) => Math.max(0, Math.min(Math.trunc(value), max));

/**
 * @param previous ficha que o Ator já reflete: só o que o site mudou desde ela é
 *   escrito. Sem ela (carga inicial), vale tudo que a ficha traz.
 */
export async function applyDaggerheartDraft(actor, draft, previous) {
  // Um GM só: a armadura é escrita como diferença, e dois a gastariam em dobro.
  if (game.user?.id !== game.users?.activeGM?.id) return;
  const live = draft?.daggerheart?.live;
  if (!live) return; // ficha nova: nada marcado no site ainda
  const before = previous?.daggerheart?.live ?? null;
  const { resources } = actor.system;

  const update = {};
  let armor = null;
  for (const key of MARKS) {
    const next = live.marks?.[key];
    if (!Number.isFinite(next) || !resources?.[key]) continue;
    if (before && before.marks?.[key] === next) continue;
    const target = clamp(next, resources[key].max ?? 0);
    if (target === resources[key].value) continue;
    // Marca de armadura mora no item (ou efeito) que dá a armadura.
    if (key === 'armor') armor = target - resources.armor.value;
    else update[`system.resources.${key}.value`] = target;
  }
  if (Object.keys(update).length) await actor.update(update);
  if (armor) await actor.system.updateArmorValue({ value: armor });

  const items = [...(actor.items?.contents ?? actor.items ?? [])];
  const updates = [];
  if (Array.isArray(live.vault) && !(before && same(before.vault, live.vault))) {
    const vault = new Set(live.vault);
    const known = new Set((draft.daggerheart.sheet?.cards ?? []).map((card) => card.id));
    for (const item of items) {
      // Carta que a ficha ainda não conhece (recém-adicionada no Foundry) não muda de lugar.
      if (item.type !== 'domainCard' || !known.has(item.id)) continue;
      if (Boolean(item.system.inVault) !== vault.has(item.id)) {
        updates.push({ _id: item.id, 'system.inVault': vault.has(item.id) });
      }
    }
  }
  for (const item of items) {
    const next = live.stock?.[item.id];
    if (!Number.isFinite(next) || (before && before.stock?.[item.id] === next)) continue;
    const quantity = Math.max(0, Math.trunc(next));
    if (item.system.quantity !== quantity) updates.push({ _id: item.id, 'system.quantity': quantity });
  }
  if (updates.length) await actor.updateEmbeddedDocuments('Item', updates);
}
