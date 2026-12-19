import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { createPgDatabase, type AppDatabase } from './client.js';

export const SYSTEM_WALLET_TYPES = ['MATCH_ESCROW', 'SYSTEM_BONUS', 'SYSTEM_FEE'] as const;
export type SystemWalletType = (typeof SYSTEM_WALLET_TYPES)[number];

export async function seedSystemWallets(db: AppDatabase): Promise<void> {
  for (const accountType of SYSTEM_WALLET_TYPES) {
    await db.execute(sql`
      INSERT INTO wallet_accounts (user_id, account_type, balance)
      VALUES (NULL, ${accountType}, 0)
      ON CONFLICT (account_type) WHERE user_id IS NULL DO NOTHING
    `);
  }
}

async function main(): Promise<void> {
  const connectionString = process.env['DATABASE_URL'];
  if (!connectionString) {
    throw new Error('DATABASE_URL is required to run seed');
  }
  const connection = createPgDatabase(connectionString);
  try {
    await seedSystemWallets(connection.db);
    console.info('System wallets seeded idempotently.');
  } finally {
    await connection.close();
  }
}

const isDirectExecution =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  main().catch((error: unknown) => {
    console.error('Seed failed:', error);
    process.exit(1);
  });
}
