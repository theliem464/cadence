import { config } from 'dotenv';
import { resolve } from 'path';
import { resetDatabase } from './migrate';

config({ path: resolve(__dirname, '../../../.env'), override: false });

if (require.main === module) {
  resetDatabase(process.env.DATABASE_URL ?? '')
    .then((files) => {
      // eslint-disable-next-line no-console
      console.log(`Database reset. Applied: ${files.join(', ')}`);
    })
    .catch((err) => {
      // eslint-disable-next-line no-console
      console.error(err);
      process.exit(1);
    });
}