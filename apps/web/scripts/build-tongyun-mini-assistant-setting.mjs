import { build } from 'esbuild';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const PACKAGE_ROOT = new URL('../../../packages/plugins/tongyun-mini-assistant-setting/', import.meta.url);

/** Bundle the client entry into the Loader module shape; React stays runtime-provided. */
async function bundle(root) {
  const result = await build({
    entryPoints: [fileURLToPath(new URL('src/client.tsx', root))],
    bundle: true, write: false, format: 'cjs', platform: 'browser', target: 'es2022',
    external: ['@deepseek-ai/dsh-client-ui-primitives', 'react', 'react-dom', 'react/jsx-runtime'],
  });
  await mkdir(fileURLToPath(new URL('dist/', root)), { recursive: true });
  await writeFile(new URL('dist/client.browser.js', root), `window.__ModuleLoader__.load({id: "workdsh-plugin-tongyun-mini-assistant-setting", factory: function(require) {
const module = { exports: {} };
${result.outputFiles[0].text}
return module.exports;
}});
`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await bundle(PACKAGE_ROOT);
  console.log('tongyun-mini-assistant-setting: client bundle written');
}
