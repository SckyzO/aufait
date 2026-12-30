/**
 * Just enough of GraphQL to answer what aufait asks. It gives the fields that are asked for and no
 * other, and refuses those it does not know: a field forgotten in a query fails here too.
 */
type Args = Record<string, unknown>;
type Field = { kind: 'field'; key: string; name: string; args: Args; fields: Selection[] | null };
type Fragment = { kind: 'fragment'; on: string; fields: Selection[] };
type Selection = Field | Fragment;
export type Resolvers = { [field: string]: unknown };
export type GraphqlError = { type?: string; path?: (string | number)[]; message: string };

export class Refused extends Error {}
/** What a resolver gives for what the token may not read. GitHub answers the rest, and says so. */
export const FORBIDDEN = Symbol('forbidden');
type Place = { path: (string | number)[]; errors: GraphqlError[] };

const TOKENS = /\.\.\.|[A-Za-z_]\w*|\$[A-Za-z_]\w*|-?\d+|"[^"]*"|[{}()[\]:!=,]/g;

export function parse(document: string, variables: Args): { name: string; fields: Selection[] } {
  const tokens = (document.match(TOKENS) ?? []).filter((token) => token !== ',');
  let at = 0;
  const next = () => tokens[at++] ?? '';
  const accept = (token: string) => tokens[at] === token && ++at > 0;
  const expect = (token: string) => {
    if (!accept(token)) throw new Refused(`Expected ${token}, found ${tokens[at] ?? 'the end'}`);
  };

  function value(): unknown {
    const token = next();
    if (token === '[') {
      const list: unknown[] = [];
      while (!accept(']')) list.push(value());
      return list;
    }
    if (token.startsWith('$')) {
      if (!declared.has(token.slice(1))) throw new Refused(`Variable ${token} is not declared`);
      return variables[token.slice(1)];
    }
    if (token.startsWith('"')) return token.slice(1, -1);
    return /^-?\d+$/.test(token) ? Number(token) : token;
  }
  function selections(): Selection[] {
    const list: Selection[] = [];
    while (!accept('}')) {
      if (accept('...')) {
        expect('on');
        const on = next();
        expect('{');
        list.push({ kind: 'fragment', on, fields: selections() });
        continue;
      }
      const key = next();
      if (!/^\w+$/.test(key)) throw new Refused(`Expected a field, found ${key || 'the end'}`);
      const name = accept(':') ? next() : key;
      const args: Args = {};
      if (accept('(')) {
        while (!accept(')')) {
          const arg = next();
          expect(':');
          args[arg] = value();
        }
      }
      list.push({ kind: 'field', key, name, args, fields: accept('{') ? selections() : null });
    }
    return list;
  }

  expect('query');
  const name = next();
  const declared = new Set<string>();
  if (accept('(')) {
    while (!accept(')')) {
      const token = next();
      if (token.startsWith('$')) declared.add(token.slice(1));
    }
  }
  for (const given of Object.keys(variables)) {
    if (!declared.has(given)) throw new Refused(`Variable $${given} is not declared`);
  }
  expect('{');
  return { name, fields: selections() };
}

export function select(
  source: Resolvers,
  fields: Selection[],
  { path, errors }: Place
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of fields) {
    if (field.kind === 'fragment') {
      if (field.on === source.__typename)
        Object.assign(out, select(source, field.fields, { path, errors }));
      continue;
    }
    const found = source[field.name];
    if (found === undefined) {
      const type = String(source.__typename ?? 'this object');
      throw new Refused(`Field '${field.name}' doesn't exist on type '${type}'`);
    }
    const value = typeof found === 'function' ? found(field.args) : found;
    out[field.key] = shape(value, field, { path: [...path, field.key], errors });
  }
  return out;
}

function shape(value: unknown, field: Field, { path, errors }: Place): unknown {
  if (value === FORBIDDEN) {
    errors.push({ type: 'FORBIDDEN', path, message: 'Resource not accessible' });
    return null;
  }
  if (value === null) return null;
  if (Array.isArray(value)) {
    return value.map((one, index) => shape(one, field, { path: [...path, index], errors }));
  }
  if ((typeof value === 'object') !== (field.fields !== null)) {
    throw new Refused(`Field '${field.name}' must ${field.fields ? 'not ' : ''}have selections`);
  }
  return field.fields ? select(value as Resolvers, field.fields, { path, errors }) : value;
}

/** A page of a list. GitHub refuses one without a size, or of more than a hundred. */
export function connection(list: unknown[], { first, last, after, before }: Args): Resolvers {
  const size = Number(first ?? last ?? 0);
  if (size > 100) throw new Refused(`Requesting ${size} records exceeds the limit of 100`);
  const start = after ? Number(after) : 0;
  const end = before ? Number(before) : list.length;
  const from = first === undefined ? Math.max(start, end - size) : start;
  const to = first === undefined ? end : Math.min(end, start + size);
  return {
    totalCount: list.length,
    pageInfo: {
      hasNextPage: to < list.length,
      hasPreviousPage: from > 0,
      startCursor: from < to ? String(from) : null,
      endCursor: from < to ? String(to) : null,
    },
    nodes: () => {
      if (size === 0) throw new Refused('You must provide a `first` or `last` value');
      return list.slice(from, to);
    },
  };
}
