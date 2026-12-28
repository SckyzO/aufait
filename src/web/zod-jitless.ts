import { config } from 'zod';

// Zod compiles its schemas with `new Function`, which the content policy refuses and reports in the
// console. It checks as soon as a schema is created, so this module has to be imported first.
config({ jitless: true });
