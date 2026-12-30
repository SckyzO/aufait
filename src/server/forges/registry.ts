/** The forges aufait can read. To add one: its folder, and its line here. */
import type { Connector } from './connector.ts';
import { github } from './github/index.ts';

export const connectors: Record<string, Connector> = { [github.kind]: github };
