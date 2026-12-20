import { CreateTableCommand, waitUntilTableExists } from '@aws-sdk/client-dynamodb';
import { rawClient } from '../functions/api/src/lib/db.js';
import { TABLE_DEFINITIONS } from '../functions/api/src/schema.js';

export async function createTables() {
  for (const def of TABLE_DEFINITIONS) {
    try {
      await rawClient.send(new CreateTableCommand(def));
      await waitUntilTableExists({ client: rawClient, maxWaitTime: 30 }, { TableName: def.TableName });
      console.log(`created ${def.TableName}`);
    } catch (err) {
      if (err.name === 'ResourceInUseException') console.log(`exists  ${def.TableName}`);
      else throw err;
    }
  }
}

import { fileURLToPath } from 'node:url';
if (process.argv[1] === fileURLToPath(import.meta.url)) await createTables();
