import { join } from 'node:path';
import { loadConfig } from './config.js';
import { createBridge } from './bridge.js';
import { resolveMedia } from './media.js';
import { createResultStore } from './store.js';

const argv = process.argv.slice(2);

if (argv.includes('--round')) {
  const { main } = await import('./cli.js');
  process.exitCode = await main(argv).catch((e) => {
    console.error(String((e && e.message) || e));
    return 1;
  });
} else {
  const config = loadConfig();
  const store = createResultStore(config.resultsDir);
  const bridge = createBridge({
    config,
    store,
    prepareRound: async (round, cfg) => {
      const resolved = await resolveMedia(round, {
        bridgeMedia: Array.isArray(round.media) ? round.media : [],
        maxBytes: cfg.mediaMaxBytes,
        tmpDir: join(cfg.resultsDir, 'tmp'),
      });
      return { mediaPaths: resolved.paths, cleanup: resolved.cleanup };
    },
  });
  const { port } = await bridge.listen();
  console.log(`auto-poster bridge listening on http://127.0.0.1:${port} (dryRun=${config.dryRun})`);
  const shutdown = () => bridge.close().finally(() => process.exit(0));
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
