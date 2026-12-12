// Bundles server and client entry points into dist/. Type checking is separate: `npm run typecheck`.
const esbuild = require('esbuild');

const watch = process.argv.includes('--watch');

const targets = [
  {
    entryPoints: ['src/server/main.ts'],
    outfile: 'dist/server.js',
    platform: 'node',
    target: 'node16',
    format: 'cjs',
  },
  {
    entryPoints: ['src/client/main.ts'],
    outfile: 'dist/client.js',
    platform: 'browser',
    target: 'es2020',
    format: 'iife',
  },
];

async function run() {
  const contexts = await Promise.all(
    targets.map((t) => esbuild.context({ ...t, bundle: true, sourcemap: 'inline', logLevel: 'info' })),
  );

  if (watch) {
    await Promise.all(contexts.map((c) => c.watch()));
    return;
  }

  await Promise.all(contexts.map((c) => c.rebuild()));
  await Promise.all(contexts.map((c) => c.dispose()));
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
