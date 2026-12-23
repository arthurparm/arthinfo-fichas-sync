// Caminhos da ficha de D&D que saem por PATCH (FDD-78): a mesma lista de
// arthinfo-fichas-api/src/systems/dnd5e/patch-rules.js.
import { ABILITY_KEYS, SKILL_KEY_MAP } from './data-mapper.js';

const SLOT_KEYS = [...Array.from({ length: 9 }, (_, i) => `level${i + 1}`), 'pact'];
const RESOURCE_KEYS = ['primary', 'secondary', 'tertiary'];

const scalar = [
  ...[
    'currentHp',
    'tempHp',
    'maxHp',
    'initiative',
    'ac',
    'deathSaveSuccesses',
    'deathSaveFailures',
    'exhaustion',
    'inspiration',
  ].map((key) => `derivedStats.${key}`),
  ...['cp', 'sp', 'ep', 'gp', 'pp'].map((key) => `currency.${key}`),
  ...SLOT_KEYS.flatMap((slot) => [`spellSlots.${slot}.current`, `spellSlots.${slot}.max`]),
  ...RESOURCE_KEYS.flatMap((res) => [
    `resources.${res}.current`,
    `resources.${res}.max`,
    `resources.${res}.name`,
  ]),
  'identity.movementSpeed',
  ...ABILITY_KEYS.map(({ firebase }) => `attributes.scores.${firebase}`),
  ...['appearance', 'age', 'sex', 'height', 'weight', 'eyes', 'hair', 'skin'].map(
    (key) => `identity.${key}`,
  ),
  ...['alignment', 'faith', 'ideal', 'bond', 'flaw', 'trait', 'backstory'].map(
    (key) => `description.${key}`,
  ),
  'concept.name',
  'concept.portraitUrl',
  'spellcasting.ability',
  ...ABILITY_KEYS.map(({ firebase }) => `proficiencies.savingThrows.${firebase}`),
  ...SKILL_KEY_MAP.map(({ id }) => `proficiencies.skills.${id}`),
];

// Substituídos inteiros quando mudam (sem id estável por elemento).
const whole = ['conditions', 'effects', 'traits', 'foundryIdentity'];

export const DND_PATCH_PATHS = { scalar, whole };
