// foundry-module/src/index.js
import { ArthinfoApiClient } from './api-client.js';
import { DraftSelectorDialog, getDraftIdsLinkedToOtherActors } from './draft-selector.js';
import { CompendiumSyncDialog } from './compendium-sync-dialog.js';
import {
  actorsSharingDraftId,
  inheritedDraftId,
  keepOldestActor,
  shouldStripInheritedDraftId,
  stripInheritedDraftFlagSource,
} from './draft-link.js';
import { SyncManager, worldAdapter } from './sync-manager.js';
import { runLegacyMigration } from './legacy-migration.js';
import { isCachedSpell } from './systems/dnd5e/cached-spell.js';
import { newDaggerheartDraft } from './systems/daggerheart/new-draft.js';
import { MODULE_ID, clearFlag, readFlag } from './module-id.js';
import { BACKEND_URL } from './backend-url.js';
import { getStatusPanelClass } from './status-panel.js';
import { gameSystemLabel, worldBlockReason, worldGameSystem } from './game-system.js';
import { startPresenceHeartbeat } from './presence-heartbeat.js';
import { startChatFeed } from './chat-feed.js';

let apiClient = null;
let syncManager = null;
let chatFeed = null;

function getStringSetting(key) {
  const value = game.settings.get(MODULE_ID, key);
  return typeof value === 'string' ? value.trim() : '';
}

// Mundo de um sistema que o módulo não sincroniza (FDD-170): avisa e diz que parou.
function warnBlockedWorld() {
  const reason = worldBlockReason();
  if (reason) ui.notifications.warn(`Arthinfo Fichas: ${reason}`);
  return Boolean(reason);
}

function openCompendiumSyncDialog() {
  if (warnBlockedWorld()) return;
  // O compêndio alimenta o criador de fichas do site, que é só do D&D.
  if (worldGameSystem() !== 'dnd5e') {
    ui.notifications.warn(`Arthinfo Fichas: o compêndio da mesa é só de D&D 5e; este mundo usa ${gameSystemLabel(worldGameSystem())}.`);
    return;
  }
  const mesaKey = getStringSetting('mesaKey');
  if (!mesaKey) {
    ui.notifications.warn('Cole a chave da mesa nas configurações do módulo para sincronizar o compêndio.');
    return;
  }
  const client = new ArthinfoApiClient({
    mesaKey,
    baseUrl: BACKEND_URL,
  });
  new CompendiumSyncDialog(client, { imageStore: syncManager?.images }).render();
}

// Painel de status do mestre (FDD-75). Uma janela só: reabrir traz a mesma pra frente.
let statusPanel = null;
function openStatusPanel() {
  if (!game.user.isGM) {
    ui.notifications.warn('Arthinfo Fichas: o painel de status é só do mestre.');
    return;
  }
  if (warnBlockedWorld()) return;
  const Panel = getStatusPanelClass(() => ({ apiClient, syncManager }));
  if (!statusPanel) statusPanel = new Panel();
  statusPanel.render({ force: true });
}

// Botão do painel de configurações do módulo (game.settings.registerMenu exige
// uma classe de aplicação). Não é uma janela: ao ser aberta, só chama `open`.
// ApplicationV2 (v13+); o FormApplication antigo é deprecado e sai na v16.
// Criada no `init`, quando foundry.applications.api já existe.
function createMenuApp(open) {
  const { ApplicationV2 } = foundry.applications.api;
  return class ArthinfoMenuApp extends ApplicationV2 {
    async render() {
      open();
      return this;
    }
  };
}

async function unlinkActor(actor, message) {
  syncManager?.stopListening(actor);
  await clearFlag(actor, 'draftId');
  ui.notifications.info(message ?? `${actor.name}: desvinculado da ficha.`);
}

// FDD-155: Atores vinculados a uma ficha apagada no site. Uma pergunta por
// mundo (não um erro por Ator); só o GM pode desvincular. "Manter" não muda
// nada e a pergunta volta na próxima carga, porque o vínculo continua quebrado.
async function offerUnlinkMissingDrafts() {
  const missing = [...(syncManager?.missingDrafts.values() ?? [])];
  if (!missing.length || !game.user.isGM) return;
  const names = missing
    .map(actor => `<li>${foundry.utils.escapeHTML(actor.name)} <code>${foundry.utils.escapeHTML(String(readFlag(actor, 'draftId')))}</code></li>`)
    .join('');
  const { DialogV2 } = foundry.applications.api;
  const unlink = await DialogV2.confirm({
    window: { title: 'Fichas apagadas no site' },
    content: `<p>Estes Atores estão vinculados a uma ficha que não existe mais no site:</p><ul>${names}</ul>
      <p>Desvincular agora? O Ator e seus dados no Foundry não são apagados.</p>`,
    yes: { label: 'Desvincular' },
    no: { label: 'Manter vinculados' },
  });
  if (!unlink) return;
  let done = 0;
  for (const actor of missing) {
    try {
      console.info(`Arthinfo Fichas | Desvinculando ${actor.name} da ficha apagada ${readFlag(actor, 'draftId')}.`);
      await clearFlag(actor, 'draftId');
      syncManager.stopListening(actor);
      done += 1;
    } catch (error) {
      console.warn(`Arthinfo Fichas | Não foi possível desvincular ${actor.name}:`, error);
    }
  }
  ui.notifications.info(`Arthinfo Fichas: ${done} de ${missing.length} Ator(es) desvinculado(s) da ficha apagada.`);
}

// Limpeza pra duplicatas que já existiam no mundo antes do hook createActor
// (acima) começar a prevenir isso — ex: Atores duplicados numa sessão
// anterior. Roda a cada `ready`, só pro GM (unsetFlag em Ator de outro dono
// pode não ter permissão), e não faz nada se não achar duplicata.
// Entre Atores vinculados à mesma ficha, mantém o mais antigo
// (_stats.createdTime) e desvincula o(s) resto — o mais antigo é o
// candidato mais provável a ser o original, não a cópia.
async function cleanupDuplicateDraftLinks() {
  if (!game.user.isGM) return;

  for (const actors of actorsSharingDraftId(game.actors)) {
    const [keep, ...duplicates] = keepOldestActor(actors);
    for (const duplicate of duplicates) {
      await unlinkActor(
        duplicate,
        `Arthinfo Fichas: ${duplicate.name} estava vinculado à mesma ficha que ${keep.name} — desvinculado automaticamente (limpeza de duplicata).`,
      );
    }
    ui.notifications.warn(
      `Arthinfo Fichas: ${duplicates.length + 1} Atores compartilhavam a mesma ficha; só ${keep.name} (o mais antigo) permanece vinculado.`,
    );
  }
}

// Ator já vinculado não pode trocar de ficha direto — evita sobrescrever o
// flag em silêncio e deixar o SyncManager escutando o draftId antigo (ver
// issue #13: startListening() já ignora uma segunda chamada se o stream do
// Ator ainda está de pé).
async function openDraftSelector(actor) {
  if (warnBlockedWorld()) return;
  if (!getStringSetting('mesaKey')) {
    return ui.notifications.warn('Cole a chave da mesa nas configurações do módulo');
  }
  if (!apiClient) {
    return ui.notifications.warn('Recarregue o Foundry: a sincronização só liga depois de salvar a chave da mesa.');
  }

  const currentDraftId = readFlag(actor, 'draftId');
  if (currentDraftId) {
    const { DialogV2 } = foundry.applications.api;
    const wantsUnlink = await DialogV2.confirm({
      window: { title: 'Ator já vinculado' },
      content: `<p><strong>${actor.name}</strong> já está vinculado à ficha <code>${currentDraftId}</code>.</p>
        <p>Desvincular agora para escolher outra ficha? A sincronização com a ficha atual para.</p>`,
      yes: { label: 'Desvincular' },
      no: { label: 'Cancelar' },
    });
    if (!wantsUnlink) return;
    await unlinkActor(actor);
  }

  // Ficha de Daggerheart nasce do Ator: o site não tem criador para ela.
  const newDraft = worldGameSystem() === 'daggerheart' ? newDaggerheartDraft : null;
  new DraftSelectorDialog(apiClient, actor, syncManager, { newDraft }).render(true);
}

// Se o botão do menu de configurações não renderizar certinho na sua versão do
// Foundry, use o macro documentado no README
// (game.modules.get(MODULE_ID).api.openCompendiumSync()).

Hooks.once('init', () => {
  game.settings.register(MODULE_ID, 'mesaKey', {
    name: 'Chave da mesa',
    hint: 'Gerada no site, na página da mesa. Cole aqui.',
    scope: 'world',
    config: true,
    type: String,
    default: '',
    requiresReload: true
  });

  // Guarda a última seleção de compêndios pro diálogo de sincronização não
  // precisar remarcar tudo toda vez. Não aparece no painel de config.
  game.settings.register(MODULE_ID, 'compendiumSyncSelection', {
    scope: 'world',
    config: false,
    type: Array,
    default: []
  });

  game.settings.registerMenu(MODULE_ID, 'compendiumSyncMenu', {
    name: 'Sincronizar Compêndio de Itens',
    label: 'Abrir Sincronização',
    hint: 'Escolhe quais compêndios de itens do mundo sincronizar com a sua mesa (usa a Chave da mesa), pra alimentar o seletor de equipamento do site. Também limpa o que você já enviou.',
    icon: 'fas fa-box-open',
    type: createMenuApp(openCompendiumSyncDialog),
    restricted: true
  });

  game.settings.registerMenu(MODULE_ID, 'statusPanelMenu', {
    name: 'Status da sincronização',
    label: 'Abrir painel',
    hint: 'Mostra se a API está no ar, a conexão de cada Ator vinculado, a última sincronização, o erro mais recente e quem da mesa está com a ficha aberta no site.',
    icon: 'fas fa-signal',
    type: createMenuApp(openStatusPanel),
    restricted: true
  });

});

Hooks.once('ready', async () => {
  // Ponto de entrada estável pra abrir a sincronização de compêndio via
  // macro, caso o botão do menu de configurações não apareça na sua versão
  // do Foundry: game.modules.get(MODULE_ID).api.openCompendiumSync()
  const thisModule = game.modules.get(MODULE_ID);
  if (thisModule) {
    thisModule.api = { openCompendiumSync: openCompendiumSyncDialog, openStatusPanel };
  }

  // Traz vínculos e configurações do id antigo ('runarcana-sync'). Precisa vir
  // antes de ler as configurações e de o sync começar a ouvir os Atores.
  await runLegacyMigration(game);

  // Jogadores não usam o módulo (README): a chave da mesa é do mestre. Setting
  // de mundo é legível por qualquer cliente, então ao menos não a lemos nem
  // abrimos streams/escrevemos fichas com ela fora do GM.
  if (!game.user.isGM) return;

  const mesaKey = getStringSetting('mesaKey');

  if (!mesaKey) {
    console.warn('Arthinfo Fichas | Chave da mesa não configurada nas configurações do módulo.');
    return;
  }

  // Sem apiClient e syncManager, nenhum gancho abaixo lê ou escreve ficha.
  if (warnBlockedWorld()) {
    console.warn(`Arthinfo Fichas | Sincronização desligada: ${worldBlockReason()}`);
    return;
  }

  apiClient = new ArthinfoApiClient({
    mesaKey,
    baseUrl: BACKEND_URL,
  });
  syncManager = new SyncManager(apiClient);

  await cleanupDuplicateDraftLinks();
  await Promise.all(game.actors.map(actor => syncManager.startListening(actor)));
  console.log('Arthinfo Fichas | Backend configurado e ouvindo atores vinculados.');

  if (thisModule) {
    thisModule.api.apiClient = apiClient;
    thisModule.api.syncManager = syncManager;
  }

  // FDD-125: o site avisa o jogador quando este sinal para (mundo fechado).
  startPresenceHeartbeat(apiClient, {
    isActiveGM: () => game.user?.id === game.users?.activeGM?.id,
    otherGmActive: () => game.users.some(user => user.isGM && user.active && user.id !== game.user.id),
  });

  // Só sistema que sabe ler o próprio chat manda para a ficha.
  const readMessage = worldAdapter()?.readMessage;
  if (readMessage) {
    chatFeed = startChatFeed(apiClient, {
      read: readMessage,
      images: syncManager.images,
      imgOf: syncManager._imgOf,
      isActiveGM: () => game.user?.id === game.users?.activeGM?.id,
    });
    chatFeed.publish();
  }

  // Sem await: a pergunta não segura a API pública do módulo (macros).
  offerUnlinkMissingDrafts().catch(error => console.warn('Arthinfo Fichas | Falha ao oferecer o desvínculo:', error));
});

// Mensagem de qualquer usuário conta, então nada de `userId` aqui: quem envia é o
// GM ativo. A troca de GM também reenvia, porque o anterior parou de mandar.
for (const hook of ['createChatMessage', 'updateChatMessage', 'deleteChatMessage', 'userConnected']) {
  Hooks.on(hook, () => chatFeed?.publish());
}

// Quem envia a mudança de um Ator é o cliente que a fez. Jogador não tem sincronizador:
// a dele quem envia é o GM ativo, senão ela fica só no Foundry e a ficha do site a
// desfaz na próxima carga. Por enquanto só no Daggerheart, onde foi testado.
function sendsChangesOf(userId) {
  if (!syncManager) return false;
  if (userId === game.user.id) return true;
  const fromPlayer = game.users.get(userId)?.isGM === false;
  return Boolean(worldAdapter()) && fromPlayer && game.user.id === game.users.activeGM?.id;
}

// O mestre mudou a regra do mundo: nenhum Ator muda, então a ficha não saberia.
for (const hook of ['createSetting', 'updateSetting']) {
  Hooks.on(hook, (setting) => {
    if (!syncManager || game.user.id !== game.users.activeGM?.id || !worldAdapter()?.isWorldRule?.(setting.key)) return;
    // O sistema relê a configuração neste mesmo evento.
    setTimeout(() => game.actors.forEach((actor) => syncManager.handleActorUpdate(actor, {})));
  });
}

Hooks.on('updateActor', (actor, changes, options, userId) => {
  if (!sendsChangesOf(userId)) return;
  syncManager.handleActorUpdate(actor, changes);
});

// Duplicar um Ator no Foundry copia os flags junto — inclusive
// <id do módulo>.draftId. O seletor de vínculo já recusa draft ligado a
// outro Ator; Duplicate nativo não passa por ele. Tirar a flag no
// preCreateActor (antes do documento existir) evita que createItem/
// updateActor da cópia façam PUT no mesmo draftId (FDD-25).
Hooks.on('preCreateActor', (document, data, options, userId) => {
  if (userId !== game.user.id) return;
  const draftId = inheritedDraftId(document, data);
  if (!shouldStripInheritedDraftId(game.actors, draftId, document.id)) return;
  try {
    document.updateSource(stripInheritedDraftFlagSource());
  } catch (error) {
    console.warn('Arthinfo Fichas | Não foi possível tirar o draftId herdado antes da criação:', error);
  }
});

Hooks.on('createActor', async (actor, options, userId) => {
  if (userId !== game.user.id) return;
  const draftId = readFlag(actor, 'draftId');
  if (!draftId) return;

  const linkedElsewhere = getDraftIdsLinkedToOtherActors(game.actors, actor.id);
  if (!linkedElsewhere.has(draftId)) return;

  await clearFlag(actor, 'draftId');
  syncManager?.stopListening(actor);
  ui.notifications.warn(
    `Arthinfo Fichas: ${actor.name} veio com um vínculo herdado (provavelmente de uma duplicação) de uma ficha já vinculada a outro Ator — desvinculado automaticamente.`,
  );
});

// Sem isso, apagar o Ator deixava a stream SSE e o lastKnownDraft dele
// vazando pra sempre (nada chamava stopListening).
Hooks.on('deleteActor', (actor, options, userId) => {
  if (userId !== game.user.id || !syncManager) return;
  syncManager.stopListening(actor);
});

Hooks.on('createItem', (item, options, userId) => {
  if (!sendsChangesOf(userId) || !item.parent || isCachedSpell(item)) return;
  syncManager.handleItemUpdate(item.parent);
});

Hooks.on('updateItem', (item, changes, options, userId) => {
  if (!sendsChangesOf(userId) || !item.parent || isCachedSpell(item)) return;
  syncManager.handleItemUpdate(item.parent);
});

Hooks.on('deleteItem', (item, options, userId) => {
  if (!sendsChangesOf(userId) || !item.parent || isCachedSpell(item)) return;
  syncManager.handleItemUpdate(item.parent);
});

function actorOfEffect(effect) {
  const parent = effect?.parent;
  if (!parent) return null;
  if (parent.documentName === 'Actor') return parent;
  if (parent.documentName === 'Item' && parent.parent?.documentName === 'Actor') return parent.parent;
  return null;
}

Hooks.on('createActiveEffect', (effect, options, userId) => {
  if (!sendsChangesOf(userId)) return;
  const actor = actorOfEffect(effect);
  if (actor) syncManager.handleActorUpdate(actor, {});
});

Hooks.on('updateActiveEffect', (effect, changes, options, userId) => {
  if (!sendsChangesOf(userId)) return;
  const actor = actorOfEffect(effect);
  if (actor) syncManager.handleActorUpdate(actor, changes);
});

Hooks.on('deleteActiveEffect', (effect, options, userId) => {
  if (!sendsChangesOf(userId)) return;
  const actor = actorOfEffect(effect);
  if (actor) syncManager.handleActorUpdate(actor, {});
});

// Compatibilidade Ampla: Injetando botão tanto em ApplicationV1 (Legado) quanto ApplicationV2 (Novo v13+)

// Hook para janelas baseadas na API V1 do Foundry (fichas legadas de outros
// sistemas/módulos). Só dispara para elas; a ficha do dnd5e usa o hook V2 abaixo.
Hooks.on('getActorSheetHeaderButtons', (app, buttons) => {
  const actor = app.object;
  if (!actor || actor.documentName !== 'Actor') return;

  const isLinked = !!readFlag(actor, 'draftId');

  buttons.unshift({
    class: 'arthinfo-fichas-sync-btn',
    icon: 'fas fa-sync',
    label: isLinked ? 'Arthinfo (Vinculado)' : 'Arthinfo Fichas Sync',
    onclick: () => openDraftSelector(actor)
  });
});

// Hook para a NOVA API V2 do Foundry (Ficha oficial do D&D 5e v3+ rodando no Foundry v13/v14)
Hooks.on('getHeaderControlsActorSheetV2', (app, controls) => {
  const actor = app.document;
  if (!actor || actor.documentName !== 'Actor') return;

  const isLinked = !!readFlag(actor, 'draftId');

  controls.unshift({
    action: 'arthinfo-fichas-sync',
    icon: 'fas fa-sync',
    label: isLinked ? 'Arthinfo (Vinculado)' : 'Arthinfo Fichas Sync',
    class: 'arthinfo-fichas-sync-btn',
    onClick: () => openDraftSelector(actor)
  });
});

// Atalho no rodapé da aba Atores (só mestre) para o painel de status (FDD-75).
// v13+: html é HTMLElement; v1 legada mandava jQuery.
Hooks.on('renderActorDirectory', (app, html) => {
  if (!game.user.isGM) return;
  const root = html instanceof HTMLElement ? html : html?.[0];
  if (!root || root.querySelector('.arthinfo-fichas-status-btn')) return;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'arthinfo-fichas-status-btn';
  button.innerHTML = '<i class="fas fa-signal"></i> Arthinfo: status';
  button.addEventListener('click', () => openStatusPanel());
  const footer = root.querySelector('.directory-footer') ?? root;
  footer.append(button);
});
