// Apoio compartilhado pelos specs do SyncManager (sync-manager.*.spec.js).
import { vi } from 'vitest';

function getProperty(object, path) {
  return path.split('.').reduce((value, key) => (value === undefined || value === null ? undefined : value[key]), object);
}

function setProperty(object, path, value) {
  const keys = path.split('.');
  const last = keys.pop();
  const target = keys.reduce((current, key) => {
    if (current[key] === undefined) current[key] = {};
    return current[key];
  }, object);
  target[last] = value;
  return object;
}

// Globais do Foundry que o SyncManager usa nos testes (chame no beforeEach).
export function installFoundryGlobals() {
  global.foundry = {
    utils: {
      getProperty,
      setProperty,
      deepClone: (value) => JSON.parse(JSON.stringify(value)),
    },
  };
  global.ui = { notifications: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } };
}

export function makeActor() {
  return {
    id: 'actor-1',
    system: {
      abilities: {
        str: { value: 10, proficient: 0 },
        dex: { value: 10, proficient: 0 },
        con: { value: 10, proficient: 0 },
        int: { value: 10, proficient: 0 },
        wis: { value: 10, proficient: 0 },
        cha: { value: 10, proficient: 0 },
      },
      attributes: { hp: { max: 12, value: 12, temp: 0 }, movement: { walk: 30, units: 'ft' } },
      skills: {},
    },
    update: vi.fn(async () => undefined),
  };
}
