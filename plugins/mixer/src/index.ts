// Mixer: per-app volume across the whole deck. Launched by OpenDeck with the standard -port/-pluginUUID/... arguments.

import { OpenActionClient, createLogger, parsePluginArgs } from '@miwoli/deck-core';
import { keyAction } from './actions/key.ts';

const log = createLogger('mixer');
const client = new OpenActionClient(parsePluginArgs(process.argv.slice(2)), { logger: log });
const key = keyAction({ client, log });

client.register(key);
client.on('gaveUp', () => {
  key.dispose();
  process.exit(1);
});

function shutdown(): void {
  key.dispose();
  client.close();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

client.connect();
