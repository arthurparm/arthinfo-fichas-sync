// Calcula o PATCH (FDD-78) entre a última ficha conhecida do servidor e a ficha
// com o overlay do Ator aplicado. Os caminhos vêm do sistema da ficha. Só descreve caminhos que a API aceita (a
// allowlist de arthinfo-fichas-api/src/systems/dnd5e/patch-rules.js); qualquer diferença fora
// dela faz buildPatch devolver UNSUPPORTED, e o chamador cai pro PUT inteiro em
// vez de perder a mudança.

export const UNSUPPORTED = Symbol('unsupported');

function getPath(object, path) {
  return path.split('.').reduce((value, key) => (value == null ? undefined : value[key]), object);
}

function setPath(object, path, value) {
  const keys = path.split('.');
  const last = keys.pop();
  let cursor = object;
  for (const key of keys) {
    if (cursor[key] === undefined || cursor[key] === null) cursor[key] = {};
    cursor = cursor[key];
  }
  cursor[last] = value;
}

export function deepEqual(a, b) {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    return a.length === b.length && a.every((entry, index) => deepEqual(entry, b[index]));
  }
  const keysA = Object.keys(a).filter((key) => a[key] !== undefined);
  const keysB = Object.keys(b).filter((key) => b[key] !== undefined);
  return keysA.length === keysB.length && keysA.every((key) => deepEqual(a[key], b[key]));
}

function diffItems(before, after) {
  const prev = Array.isArray(before) ? before : [];
  const next = Array.isArray(after) ? after : [];
  const ids = [...prev, ...next].map((item) => item?._id);
  if (ids.some((id) => typeof id !== 'string' || !id)) return UNSUPPORTED;
  if (new Set(next.map((item) => item._id)).size !== next.length) return UNSUPPORTED;

  const prevById = new Map(prev.map((item) => [item._id, item]));
  const nextIds = new Set(next.map((item) => item._id));
  const upsert = next.filter((item) => !deepEqual(prevById.get(item._id), item));
  const remove = prev.filter((item) => !nextIds.has(item._id)).map((item) => item._id);
  return { upsert, remove };
}

/**
 * @returns {{set?: object, lists?: object} | null | typeof UNSUPPORTED}
 *   null = nada mudou (não precisa chamar a API).
 * @param paths caminhos do sistema da ficha: `scalar` um a um, `whole` trocados inteiros e
 *   `maps` (opcional) chave a chave. Chave que saiu do mapa manda o mapa inteiro.
 */
export function buildPatch(before, after, paths) {
  const set = {};
  for (const path of paths.scalar) {
    const next = getPath(after, path);
    if (next === undefined) continue; // overlay não tocou: não apaga
    if (!deepEqual(getPath(before, path), next)) set[path] = next;
  }
  for (const path of paths.maps ?? []) {
    const next = getPath(after, path);
    if (next === undefined) continue;
    const prev = getPath(before, path);
    if (!prev || Object.keys(prev).some((key) => !(key in next))) {
      if (!deepEqual(prev, next)) set[path] = next;
      continue;
    }
    for (const [key, value] of Object.entries(next)) {
      if (!deepEqual(prev[key], value)) set[`${path}.${key}`] = value;
    }
  }
  for (const path of paths.whole) {
    const next = after[path];
    if (next === undefined) continue;
    if (!deepEqual(before[path], next)) set[path] = next;
  }

  const patch = {};
  if (Object.keys(set).length) patch.set = set;

  if (after.items !== undefined || before.items !== undefined) {
    const items = diffItems(before.items, after.items);
    if (items === UNSUPPORTED) return UNSUPPORTED;
    if (items.upsert.length || items.remove.length) patch.lists = { items };
  }

  if (!patch.set && !patch.lists) {
    // Nada na allowlist mudou. Se mesmo assim a ficha difere, é um campo que o
    // PATCH não cobre: manda o PUT.
    return deepEqual(before, after) ? null : UNSUPPORTED;
  }

  // Rede de segurança: o patch precisa reproduzir exatamente a ficha pretendida.
  // Se o overlay passar a escrever algo fora da allowlist, cai no PUT em vez de
  // perder a mudança em silêncio.
  return deepEqual(applyPatchLocally(before, patch), after) ? patch : UNSUPPORTED;
}

export function applyPatchLocally(base, patch) {
  const next = structuredClone(base);
  for (const [path, value] of Object.entries(patch.set ?? {})) setPath(next, path, structuredClone(value));
  if (patch.lists?.items) {
    const { upsert = [], remove = [] } = patch.lists.items;
    const removed = new Set(remove);
    const byId = new Map(upsert.map((item) => [item._id, item]));
    const used = new Set();
    const items = [];
    for (const item of next.items ?? []) {
      if (removed.has(item._id)) continue;
      if (byId.has(item._id)) {
        items.push(structuredClone(byId.get(item._id)));
        used.add(item._id);
      } else {
        items.push(item);
      }
    }
    for (const item of upsert) if (!used.has(item._id)) items.push(structuredClone(item));
    next.items = items;
  }
  return next;
}
