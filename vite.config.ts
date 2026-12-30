import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const LICENSES = 'licenses.txt';

/**
 * `build.license` only lists the JavaScript of the bundle. The styles and the fonts reach the
 * browser too: their packages are found in what the entry style imports and in the files emitted.
 */
function styleLicenses(): Plugin {
  return {
    name: 'style-licenses',
    // Once the file of `build.license` is on disk.
    writeBundle({ dir }, bundle) {
      const style = readFileSync('src/web/index.css', 'utf8');
      const folders = new Set(
        [...style.matchAll(/^@import '((?:@[\w-]+\/)?[\w-][\w.-]*)/gm)].map(
          ([, name]) => `node_modules/${name}`
        )
      );
      for (const file of Object.values(bundle)) {
        if (file.type !== 'asset') continue;
        for (const source of file.originalFileNames) {
          const folder = /^.*node_modules\/(?:@[^/]+\/)?[^/]+/.exec(source);
          if (folder) folders.add(folder[0]);
        }
      }
      for (const folder of [...folders].sort()) {
        const { name, version, license } = JSON.parse(
          readFileSync(join(folder, 'package.json'), 'utf8')
        );
        // A package without this file stops the build: its text then has to come from elsewhere.
        const text = readFileSync(join(folder, 'LICENSE'), 'utf8').trim();
        appendFileSync(join(dir!, LICENSES), `\n## ${name} - ${version} (${license})\n\n${text}\n`);
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), styleLicenses()],
  publicDir: 'src/web/public',
  build: {
    outDir: 'dist/web',
    // The content policy only accepts files of the instance, not `data:` addresses.
    assetsInlineLimit: 0,
    // Served with the interface: the licenses ask for their text to go with the copies.
    license: { fileName: LICENSES },
    // Code of Vite inside the bundle, for old browsers preloading chunks: there is only one.
    modulePreload: { polyfill: false },
  },
  server: {
    port: 5173,
    strictPort: true,
    // An object and not a plain address: that form rewrites the Host header, which the server
    // compares with the origin of the page.
    proxy: { '/api': { target: 'http://127.0.0.1:8080' } },
  },
});
