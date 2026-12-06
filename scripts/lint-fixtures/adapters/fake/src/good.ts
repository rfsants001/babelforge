import { readFileSync } from 'node:fs';
import { z } from 'zod';
import type { Segment } from '@babelforge/contracts';
import { kit } from '@babelforge/adapter-kit';

export const good = [readFileSync, z, kit] as unknown as Segment[];
