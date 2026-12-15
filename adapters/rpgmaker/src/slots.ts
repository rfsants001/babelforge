import type { ExtractedSegment, SegmentCategory } from '@babelforge/contracts';
import { z } from 'zod';

export const Json = z.json();
export type Json = z.infer<typeof Json>;
type ObjectData = Record<string, Json>;
export interface Slot { segment: ExtractedSegment; replace: (value: string) => void }

function obj(value: Json | undefined): ObjectData | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
}

const values = (value: Json | undefined): Json[] => Array.isArray(value) ? value : [];
const pointer = (keys: readonly (string | number)[]) => '/' + keys.map((key) => String(key).replaceAll('~', '~0').replaceAll('/', '~1')).join('/');

export const database = ['Actors', 'Classes', 'Skills', 'Items', 'Weapons', 'Armors', 'Enemies', 'States'] as const;
const dbFields = ['name', 'nickname', 'profile', 'description', 'message1', 'message2', 'message3', 'message4'] as const;
const systemFields = ['gameTitle', 'currencyUnit', 'terms', 'skillTypes', 'weaponTypes', 'armorTypes', 'equipTypes', 'elements', 'itemTypes'] as const;
export const gameFile = /^(?:System|CommonEvents|Troops|Map\d+|Actors|Classes|Skills|Items|Weapons|Armors|Enemies|States)\.json$/u;

export function slotsOf(file: string, name: string, root: Json): Slot[] {
  const slots: Slot[] = [];
  const segmentBase = 'rpgmaker:' + file;
  type Keys = (string | number)[];
  function field(container: ObjectData | Json[], key: string | number, keys: Keys, category: SegmentCategory, scene?: string) {
    const index = Number(key);
    const text = Array.isArray(container) ? container[index] : container[String(key)];
    if (typeof text !== 'string' || !/\p{L}/u.test(text)) return;
    const location = pointer([...keys, key]);
    slots.push({
      segment: { id: segmentBase + '#' + location, source: text, tokenProfile: 'rpgmaker',
        context: { file, key: location, category, ...(scene ? { scene } : {}) } },
      replace(value) {
        if (Array.isArray(container)) container[index] = value;
        else container[String(key)] = value;
      },
    });
  }

  function menuTree(container: ObjectData | Json[], key: string | number, keys: Keys) {
    const value = Array.isArray(container) ? container[Number(key)] : container[String(key)];
    if (Array.isArray(value)) {
      value.forEach((_item, i) => menuTree(value, i, [...keys, key]));
    } else {
      const mapped = obj(value);
      if (mapped) Object.keys(mapped).forEach((part) => menuTree(mapped, part, [...keys, key]));
      else field(container, key, keys, 'menu');
    }
  }

  function commands(list: Json | undefined, keys: Keys, scene?: string) {
    values(list).forEach((row, i) => {
      const cmd = obj(row);
      if (!cmd || !Array.isArray(cmd['parameters'])) return;
      const parameters = cmd['parameters'];
      const location = [...keys, i, 'parameters'];
      switch (cmd['code']) {
        case 401: case 405: field(parameters, 0, location, 'dialogue', scene); break;
        case 101: field(parameters, 4, location, 'dialogue', scene); break;
        case 102: {
          const choices = values(parameters[0]);
          choices.forEach((_value, index) => field(choices, index, [...location, 0], 'dialogue', scene));
          break;
        }
      }
    });
  }

  function pages(parent: ObjectData, keys: Keys, scene?: string) {
    values(parent['pages']).forEach((page, index) => commands(obj(page)?.['list'], [...keys, 'pages', index, 'list'], scene));
  }

  if (name === 'System') {
    const system = obj(root);
    if (system) systemFields.forEach((key) => menuTree(system, key, []));
  } else if (name === 'CommonEvents' || name === 'Troops') {
    values(root).forEach((row, i) => {
      const event = obj(row);
      if (!event) return;
      const scene = name + ' ' + i;
      if (name === 'CommonEvents') commands(event['list'], [i, 'list'], scene);
      else pages(event, [i], scene);
    });
  } else if (/^Map\d+$/u.test(name)) {
    const map = obj(root);
    if (map) {
      field(map, 'displayName', [], 'menu');
      values(map['events']).forEach((row, i) => {
        const event = obj(row);
        if (event) pages(event, ['events', i], name + ' · ' + i);
      });
    }
  } else {
    values(root).forEach((row, i) => {
      const entry = obj(row);
      if (entry) dbFields.forEach((key) => field(entry, key, [i], key === 'name' || key === 'nickname' ? 'menu' : 'description'));
    });
  }
  return slots;
}
