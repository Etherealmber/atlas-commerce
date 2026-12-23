import { actor, setup } from "rivetkit";
import { db } from "rivetkit/db";
import { journalBuffer } from "./journal-buffer.js";
import { demoHub } from "./demo-hub.js";
import { restoreCoordinator } from "./restore-coordinator.js";
import { authQr } from "./auth-qr.js";
import { readCache } from "./read-cache.js";

const counter = actor({
  db: db({
    onMigrate: async (database) => {
      await database.execute(
        "CREATE TABLE IF NOT EXISTS counter (id INTEGER PRIMARY KEY CHECK (id = 1), count INTEGER NOT NULL)",
      );
      await database.execute("INSERT OR IGNORE INTO counter (id, count) VALUES (1, 0)");
    },
  }),
  actions: {
    getCount: async (c) => {
      const [row] = await c.db.execute("SELECT count FROM counter WHERE id = 1");
      return Number(row?.count ?? 0);
    },
    increment: async (c, amount = 1) => {
      if (!Number.isSafeInteger(amount) || amount < 1 || amount > 1000) {
        throw new Error("amount must be an integer between 1 and 1000");
      }
      const [row] = await c.db.execute(
        "UPDATE counter SET count = count + ? WHERE id = 1 RETURNING count",
        amount,
      );
      const count = Number(row?.count ?? 0);
      c.broadcast("countChanged", count);
      return count;
    },
  },
});

// On a Rivet cluster this process is an Actor node. The cluster injects the
// engine endpoint, token, pool, and metrics port at rollout time.
const isClusterRunner = Boolean(process.env.RIVET_POOL);

export const registry = setup({
  ...(isClusterRunner ? { startEngine: false, startServices: false, runtime: "native" } : {}),
  use: { counter, journalBuffer, demoHub, restoreCoordinator, authQr, readCache },
});
