import { readdirSync, readFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import { test } from './fixtures.ts';

/** The packages named by the imports of the interface, its styles included. */
function imported() {
  const names = new Set<string>();
  for (const folder of ['src/web', 'src/shared']) {
    for (const file of readdirSync(folder, { recursive: true, encoding: 'utf8' })) {
      if (!/\.(tsx?|css)$/.test(file)) continue;
      const source = readFileSync(`${folder}/${file}`, 'utf8');
      // `import type` delivers nothing to the browser.
      for (const [, name] of source.matchAll(
        /^(?:@?import|export)\s(?!type\s)(?:[^;']*?from\s)?\s*'((?:@[\w-]+\/)?[\w-][\w.-]*)[^']*'/gm
      )) {
        if (!name!.startsWith('node:')) names.add(name!);
      }
    }
  }
  return names;
}

test('every library and font sent to the browser comes with its license', async ({ request }, {
  project,
}) => {
  test.skip(project.name !== 'desktop-en-light', 'one project is enough');

  const page = await (await request.get('/')).text();
  const style = /href="(\/assets\/[^"]+\.css)"/.exec(page)![1]!;
  const css = await (await request.get(style)).text();
  // Fontsource names its files after the family, then the alphabet.
  const fonts = [...css.matchAll(/\/assets\/([a-z-]+?)-(?:latin|cyrillic|greek|vietnamese)-/g)].map(
    ([, family]) => `@fontsource/${family}`
  );
  const delivered = new Set([...imported(), ...fonts]);
  // Fails if the patterns above stop finding anything.
  for (const name of ['react', 'tailwindcss', '@fontsource/outfit']) {
    expect(delivered).toContain(name);
  }

  const answer = await request.get('/licenses.txt');
  expect(answer.headers()['content-type']).toContain('text/plain');
  // One section for each package: "## name - version (license)", then its text.
  const sections = new Map(
    (await answer.text())
      .split(/^## /m)
      .slice(1)
      .map((section) => {
        const [title, ...text] = section.split('\n');
        return [title!.split(' - ')[0]!, { title: title!, text: text.join('\n').trim() }];
      })
  );
  expect([...delivered].filter((name) => !sections.has(name))).toEqual([]);
  // The Unlicense gives the code away and asks for no copy of anything: wouter ships no text.
  const bare = [...sections].filter(
    ([, { title, text }]) => !text && !title.endsWith('(Unlicense)')
  );
  expect(bare.map(([name]) => name)).toEqual([]);
  for (const name of new Set(fonts)) {
    expect(sections.get(name)!.text).toContain('SIL OPEN FONT LICENSE');
  }
});
