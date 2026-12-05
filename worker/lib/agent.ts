/**
 * Atlas Agent — tools, role gates, local helpers (D1).
 * Live LLM chat is Groq only (`assist.ts` + GROQ_API_KEY).
 * Tooling layer for creating/updating clients, products, snapshots, etc.
 */
import type { Env } from '../env';
import { enqueueBufferedJournal } from './journalBuffered';
import { scrubProductForRole } from './inventory-policy';
import { canMutateBusiness, canFloorStock, normalizeRole } from './rbac';


const TOOL_DEFS = [
  {
    type: 'function',
    function: {
      name: 'get_dashboard_snapshot',
      description: 'KPIs du jour: produits, ventes, impayés, devis ouverts, stock bas. Les montants du tableau de bord utilisent la devise currency indiquée dans le résultat.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_products',
      description: 'Recherche produits par nom, SKU ou code-barres',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string' }, limit: { type: 'number' } },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_product',
      description: 'Détail d’un produit par id ou sku',
      parameters: {
        type: 'object',
        properties: { id: { type: 'number' }, sku: { type: 'string' } },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_actions_pending',
      description: 'Actions mobiles en attente (inbox)',
      parameters: { type: 'object', properties: { limit: { type: 'number' } } },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_open_quotes',
      description: 'Devis ouverts (non convertis)',
      parameters: { type: 'object', properties: { limit: { type: 'number' } } },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_unpaid_invoices',
      description: 'Factures impayées ou partielles',
      parameters: { type: 'object', properties: { limit: { type: 'number' } } },
    },
  },
  {
    type: 'function',
    function: {
      name: 'warehouse_stock',
      description: 'Stock par emplacement (code MAG, RES…) ou nom',
      parameters: {
        type: 'object',
        properties: { code: { type: 'string' } },
        required: ['code'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'draft_day_close_report',
      description: 'Rédige un résumé structuré de clôture du jour à partir des chiffres',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'propose_inventory_adjustment',
      description:
        'Propose un ajustement de stock (ne l’exécute pas). PC devra approuver. Args: product_id ou sku, delta (ex -2), note',
      parameters: {
        type: 'object',
        properties: {
          product_id: { type: 'number' },
          sku: { type: 'string' },
          delta: { type: 'number' },
          note: { type: 'string' },
        },
        required: ['delta'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'anomaly_notes',
      description: 'Signale des anomalies simples (stock bas, impayés élevés) en lecture seule',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_low_stock',
      description: 'Liste des produits sous le seuil de stock bas',
      parameters: { type: 'object', properties: { limit: { type: 'number' } } },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_clients',
      description: 'Recherche clients par nom, ICE ou téléphone',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string' }, limit: { type: 'number' } },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_recent_invoices',
      description: 'Dernières factures (hors devis)',
      parameters: { type: 'object', properties: { limit: { type: 'number' } } },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_invoice_brief',
      description: 'Résumé d’une facture par id ou numéro',
      parameters: {
        type: 'object',
        properties: { id: { type: 'number' }, number: { type: 'string' } },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_warehouses',
      description: 'Liste des entrepôts / emplacements de stock',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'summarize_pending_actions',
      description: 'Compte et types des actions mobiles en attente',
      parameters: { type: 'object', properties: {} },
    },
  },

  {
    type: 'function',
    function: {
      name: 'draft_client_message',
      description: 'Brouillon WhatsApp/email pour un client (texte seulement, envoi manuel). Args: client query, channel whatsapp|email, intent unpaid|quote|thanks',
      parameters: {
        type: 'object',
        properties: {
          client_query: { type: 'string' },
          channel: { type: 'string' },
          intent: { type: 'string' },
        },
        required: ['client_query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'propose_quote_lines',
      description: 'Propose des lignes de devis à partir de l’historique / stock (brouillon, non enregistré)',
      parameters: {
        type: 'object',
        properties: {
          client_query: { type: 'string' },
          product_query: { type: 'string' },
          limit: { type: 'number' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'closing_pack',
      description: 'Pack clôture: impayés + stock bas + devis ouverts + actions en une checklist',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'explain_pending_action',
      description: 'Explique une action mobile en attente par id (contexte boîte d’actions)',
      parameters: {
        type: 'object',
        properties: { action_id: { type: 'number' } },
        required: ['action_id'],
      },
    },
  },

  {
    type: 'function',
    function: {
      name: 'create_client',
      description: 'Créer un client (nom requis). Optionnel: ice, phone, email, address, city.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          ice: { type: 'string' },
          phone: { type: 'string' },
          email: { type: 'string' },
          address: { type: 'string' },
          city: { type: 'string' },
        },
        required: ['name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_product',
      description: 'Créer un produit stock (nom requis). Optionnel: sku, barcode, price, stock_quantity, unit, category.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          sku: { type: 'string' },
          barcode: { type: 'string' },
          price: { type: 'number' },
          stock_quantity: { type: 'number' },
          unit: { type: 'string' },
          category: { type: 'string' },
        },
        required: ['name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_client',
      description: 'Modifier un client existant (id ou name). Champs optionnels: name, phone, email, address, city, ice.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'number' },
          name: { type: 'string' },
          phone: { type: 'string' },
          email: { type: 'string' },
          address: { type: 'string' },
          city: { type: 'string' },
          ice: { type: 'string' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_product',
      description: 'Modifier un produit (id ou name). Optionnel: name, price, stock_quantity, sku, barcode, category.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'number' },
          name: { type: 'string' },
          price: { type: 'number' },
          stock_quantity: { type: 'number' },
          sku: { type: 'string' },
          barcode: { type: 'string' },
          category: { type: 'string' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_invoice_draft',
      description: 'Créer une facture brouillon pour un client (client_name ou client_id). Lignes optionnelles.',
      parameters: {
        type: 'object',
        properties: {
          client_name: { type: 'string' },
          client_id: { type: 'number' },
          notes: { type: 'string' },
        },
        required: ['client_name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_quote_draft',
      description: 'Créer un devis pour un client (client_name).',
      parameters: {
        type: 'object',
        properties: {
          client_name: { type: 'string' },
          notes: { type: 'string' },
        },
        required: ['client_name'],
      },
    },
  },

  // Native mobile UI directives (Android / Capacitor) — model emits; client executes
  {
    type: 'function',
    function: {
      name: 'SCAN_BARCODE',
      description:
        'Demander à l’app mobile d’ouvrir le scanneur caméra pour un SKU / code-barres. Réservé client Android/mobile.',
      parameters: {
        type: 'object',
        properties: {
          hint: { type: 'string', description: 'Message court affiché au dessus du scanner' },
          purpose: { type: 'string', description: 'stock_check | product_lookup | receive' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'NAVIGATE',
      description:
        'Naviguer vers un écran mobile Atlas (ex. /m/stock, /m/scan, /m/inbox, /m/agent). Client mobile uniquement.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Chemin mobile, ex. /m/stock' },
          label: { type: 'string' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'HAPTIC_FEEDBACK',
      description: 'Déclencher un retour haptique sur l’appareil mobile (success | warning | error).',
      parameters: {
        type: 'object',
        properties: {
          style: { type: 'string', description: 'success | warning | error | light' },
        },
      },
    },
  },
] as const;

function moneyToolsAllowed(role: string) {
  return canMutateBusiness(role);
}

function toolAllowed(name: string, role: string): boolean {
  const r = normalizeRole(role);
  if (!canFloorStock(r) && r !== 'user') return false;

  const stockTools = new Set([
    'get_dashboard_snapshot',
    'search_products',
    'get_product',
    'list_actions_pending',
    'warehouse_stock',
    'list_warehouses',
    'list_low_stock',
    'propose_inventory_adjustment',
    'anomaly_notes',
    'summarize_pending_actions',
    'explain_pending_action',
    'SCAN_BARCODE',
    'NAVIGATE',
    'HAPTIC_FEEDBACK',
  ]);
  if (r === 'stock') return stockTools.has(name);

  const moneyOnly = new Set([
    'list_unpaid_invoices',
    'list_open_quotes',
    'draft_day_close_report',
    'list_recent_invoices',
    'get_invoice_brief',
    'search_clients',
    'draft_client_message',
    'propose_quote_lines',
    'closing_pack',
    'create_client',
    'update_client',
    'create_invoice_draft',
    'create_quote_draft',
  ]);
  if (moneyOnly.has(name)) return moneyToolsAllowed(r) || r === 'user';

  if (name === 'propose_inventory_adjustment') return canFloorStock(r);
  return true;
}

/** Read tools only (no propose_* write proposals). */
const READ_ONLY_TOOLS = new Set([
  'get_dashboard_snapshot',
  'search_products',
  'get_product',
  'list_actions_pending',
  'list_open_quotes',
  'list_unpaid_invoices',
  'warehouse_stock',
  'list_low_stock',
  'list_warehouses',
  'list_recent_invoices',
  'get_invoice_brief',
  'search_clients',
  'summarize_pending_actions',
  'explain_pending_action',
  'draft_day_close_report',
  'anomaly_notes',
  'closing_pack',
  'draft_client_message',
  'propose_quote_lines', // draft text only, not saved
]);

type AgentPermMode = 'full' | 'read_only' | 'custom';

export function toolsForRole(
  role: string,
  opts?: { mode?: AgentPermMode; customTools?: string[] },
) {
  const mode = opts?.mode || 'full';
  const custom = new Set(opts?.customTools || []);
  return TOOL_DEFS.filter((t) => {
    const name = t.function.name;
    if (!toolAllowed(name, role)) return false;
    if (mode === 'full') return true;
    if (mode === 'read_only') return READ_ONLY_TOOLS.has(name) && !name.startsWith('propose_inventory');
    if (mode === 'custom') return custom.has(name);
    return true;
  });
}

export function listAllToolNames(): string[] {
  return TOOL_DEFS.map((t) => t.function.name);
}

/** v0.7.7 — nom + description de chaque outil (UI Paramètres). */
export function listAllToolsMeta(): { name: string; description: string }[] {
  return TOOL_DEFS.map((t) => ({
    name: t.function.name,
    description: String((t.function as any).description || ''),
  }));
}

async function localDateCasablanca(): Promise<string> {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Africa/Casablanca',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

export async function runAssistTool(
  env: Env,
  name: string,
  args: Record<string, unknown>,
  role: string,
): Promise<{ ok: boolean; data?: unknown; proposal?: Record<string, unknown>; error?: string }> {
  if (!toolAllowed(name, role)) {
    return { ok: false, error: 'Outil non autorisé pour ce rôle.' };
  }
  const db = env.DB;
  const day = await localDateCasablanca();
  const limit = Math.min(Math.max(Number(args.limit) || 8, 1), 20);

  try {
    switch (name) {
      case 'get_dashboard_snapshot': {
        const dash = await db
          .prepare(
            `SELECT
            (SELECT COUNT(*) FROM products) as products,
            (SELECT COUNT(*) FROM clients) as clients,
            (SELECT COUNT(*) FROM invoices WHERE status NOT IN ('quote','devis','cancelled','remboursement') AND date(issue_date) = date(?)) as inv_today,
            (SELECT COALESCE(SUM(total),0) FROM invoices WHERE status NOT IN ('quote','devis','cancelled','remboursement') AND date(issue_date) = date(?) AND COALESCE(doc_kind,'') NOT IN ('remboursement')) as sales_today,
            (SELECT COALESCE(SUM(CASE WHEN COALESCE(doc_kind,'') = 'remboursement' OR status = 'remboursement' THEN 0 ELSE total - amount_paid END),0)
               FROM invoices WHERE status IN ('sent','partial','overdue')) as unpaid,
            (SELECT COUNT(*) FROM invoices WHERE status IN ('quote','devis')) as open_quotes,
            (SELECT COUNT(*) FROM products WHERE COALESCE(stock_quantity,0) <= COALESCE(low_stock_threshold, 5)) as low_stock,
            (SELECT COUNT(*) FROM mobile_actions WHERE status = 'pending') as actions_pending
          `,
          )
          .bind(day, day)
          .first();
        if (normalizeRole(role) === 'stock') {
          return {
            ok: true,
            data: {
              products: dash?.products,
              low_stock: dash?.low_stock,
              actions_pending: dash?.actions_pending,
              note: 'Rôle stock: pas de montants ventes/impayés',
            },
          };
        }
        // Dashboard totals are in the company's configured currency, not the model's locale.
        // If settings cannot be read, do not invent a currency for these amounts.
        let currency: string | null = null;
        try {
          const settings = await db.prepare('SELECT currency FROM company_settings WHERE id = 1').first();
          const value = String(settings?.currency || 'MAD').trim().toUpperCase();
          currency = value === 'DH' || value === 'MADH' ? 'MAD' : /^[A-Z]{3}$/.test(value) ? value : null;
        } catch { /* Currency remains unknown when settings are unavailable. */ }
        return { ok: true, data: { ...dash, currency } };
      }
      case 'search_products': {
        const q = String(args.query || '').trim().slice(0, 80);
        if (!q) return { ok: false, error: 'query requis' };
        const like = `%${q}%`;
        const { results } = await db
          .prepare(
            `SELECT id, name, sku, barcode, stock_quantity, low_stock_threshold, unit_price, category
             FROM products
             WHERE name LIKE ? OR sku LIKE ? OR barcode LIKE ?
             ORDER BY name LIMIT ?`,
          )
          .bind(like, like, like, limit)
          .all();
        // v0.7.1 — inventory privacy in the LLM context as well.
        return { ok: true, data: (results || []).map((r: any) => scrubProductForRole(r, role)) };
      }
      case 'get_product': {
        let row: any = null;
        if (args.id) {
          row = await db.prepare(`SELECT * FROM products WHERE id = ?`).bind(Number(args.id)).first();
        } else if (args.sku) {
          row = await db
            .prepare(`SELECT * FROM products WHERE sku = ? OR barcode = ?`)
            .bind(String(args.sku), String(args.sku))
            .first();
        }
        if (!row) return { ok: false, error: 'Produit introuvable' };
        return { ok: true, data: scrubProductForRole(row as any, role) };
      }
      case 'list_actions_pending': {
        const { results } = await db
          .prepare(
            `SELECT id, type, status, payload, created_at FROM mobile_actions
             WHERE status = 'pending' ORDER BY created_at DESC LIMIT ?`,
          )
          .bind(limit)
          .all();
        return { ok: true, data: results || [] };
      }
      case 'list_open_quotes': {
        const { results } = await db
          .prepare(
            `SELECT id, number, client_name, total, status, issue_date FROM invoices
             WHERE status IN ('quote','devis') ORDER BY issue_date DESC LIMIT ?`,
          )
          .bind(limit)
          .all();
        return { ok: true, data: results || [] };
      }
      case 'list_unpaid_invoices': {
        const { results } = await db
          .prepare(
            `SELECT id, number, client_name, total, amount_paid, status, issue_date FROM invoices
             WHERE status IN ('sent','partial','overdue')
             ORDER BY (total - amount_paid) DESC LIMIT ?`,
          )
          .bind(limit)
          .all();
        return { ok: true, data: results || [] };
      }
      case 'warehouse_stock': {
        const code = String(args.code || '').trim().slice(0, 32);
        const loc = await db
          .prepare(`SELECT id, name, code FROM locations WHERE code = ? OR name LIKE ? LIMIT 1`)
          .bind(code, `%${code}%`)
          .first();
        if (!loc) {
          // fallback aggregate by product if no locations table match
          const { results } = await db
            .prepare(
              `SELECT id, name, sku, stock_quantity FROM products WHERE is_active = 1 ORDER BY name LIMIT ?`,
            )
            .bind(limit)
            .all();
          return { ok: true, data: { location: null, note: 'Emplacement non trouvé — extrait stock global', products: results } };
        }
        try {
          const { results } = await db
            .prepare(
              `SELECT p.id, p.name, p.sku, COALESCE(ps.quantity, p.stock_quantity) as quantity
               FROM products p
               LEFT JOIN product_stocks ps ON ps.product_id = p.id AND ps.location_id = ?
               WHERE p.is_active = 1
               ORDER BY quantity ASC LIMIT ?`,
            )
            .bind(loc.id, limit)
            .all();
          return { ok: true, data: { location: loc, products: results || [] } };
        } catch {
          return { ok: true, data: { location: loc, products: [], note: 'Table product_stocks absente' } };
        }
      }
      case 'draft_day_close_report': {
        const snap = await runAssistTool(env, 'get_dashboard_snapshot', {}, role);
        if (!snap.ok) return snap;
        const currency = (snap.data as any)?.currency || '(devise indisponible)';
        return {
          ok: true,
          data: {
            date: day,
            snapshot: snap.data,
            template_fr: [
              `Clôture du ${day}`,
              `• Ventes du jour : ${(snap.data as any)?.sales_today ?? '—'} ${currency} (${(snap.data as any)?.inv_today ?? 0} pièces)`,
              `• Impayés ouverts : ${(snap.data as any)?.unpaid ?? '—'} ${currency}`,
              `• Stock bas : ${(snap.data as any)?.low_stock ?? 0} article(s)`,
              `• Devis ouverts : ${(snap.data as any)?.open_quotes ?? 0}`,
              `• Actions mobile : ${(snap.data as any)?.actions_pending ?? 0}`,
            ].join('\n'),
          },
        };
      }
      case 'anomaly_notes': {
        const low = await db
          .prepare(
            `SELECT name, sku, stock_quantity FROM products
             WHERE COALESCE(stock_quantity,0) <= COALESCE(low_stock_threshold, 5)
             ORDER BY stock_quantity ASC LIMIT 5`,
          )
          .all();
        const unpaid =
          normalizeRole(role) === 'stock'
            ? { results: [] }
            : await db
                .prepare(
                  `SELECT number, client_name, total - amount_paid as due FROM invoices
                   WHERE status IN ('sent','partial','overdue') ORDER BY due DESC LIMIT 5`,
                )
                .all();
        const pending = await db
          .prepare(`SELECT COUNT(*) as n FROM mobile_actions WHERE status = 'pending'`)
          .first();
        return {
          ok: true,
          data: {
            low_stock: low.results || [],
            top_unpaid: unpaid.results || [],
            actions_pending: Number((pending as any)?.n || 0),
          },
        };
      }
      case 'propose_inventory_adjustment': {
        const delta = Number(args.delta);
        if (!Number.isFinite(delta) || delta === 0) return { ok: false, error: 'delta invalide' };
        let product: any = null;
        if (args.product_id) {
          product = await db.prepare(`SELECT id, name, sku, stock_quantity FROM products WHERE id = ?`).bind(Number(args.product_id)).first();
        } else if (args.sku) {
          product = await db
            .prepare(`SELECT id, name, sku, stock_quantity FROM products WHERE sku = ? OR barcode = ?`)
            .bind(String(args.sku), String(args.sku))
            .first();
        }
        if (!product) return { ok: false, error: 'Produit introuvable pour proposition' };
        const proposal = {
          type: 'inventory_adjustment',
          product_id: product.id,
          product_name: product.name,
          sku: product.sku,
          delta,
          current_stock: product.stock_quantity,
          note: String(args.note || 'Proposition assistant IA').slice(0, 200),
          requires_approval: true,
        };
        return { ok: true, data: proposal, proposal };
      }

      case 'list_low_stock': {
        const { results } = await db
          .prepare(
            `SELECT id, name, sku, stock_quantity, low_stock_threshold, price
             FROM products
             WHERE COALESCE(stock_quantity,0) <= COALESCE(low_stock_threshold, 5)
             ORDER BY stock_quantity ASC LIMIT ?`,
          )
          .bind(limit)
          .all();
        return { ok: true, data: { items: results || [] } };
      }
      case 'search_clients': {
        const q = String(args.query || '').trim();
        if (!q) return { ok: false, error: 'query requis' };
        const rRole = normalizeRole(role);
        const canViewContact = rRole === 'owner' || rRole === 'admin' || rRole === 'secretaire';
        const like = `%${q}%`;
        const { results } = await db
          .prepare(
            `SELECT id, name, ice, phone, email, city FROM clients
             WHERE name LIKE ? OR ice LIKE ? OR phone LIKE ? OR email LIKE ?
             ORDER BY name LIMIT ?`,
          )
          .bind(like, like, like, like, limit)
          .all();
        const items = (results || []).map((c: any) => ({
          id: c.id,
          name: c.name,
          ice: c.ice,
          city: c.city,
          ...(canViewContact ? { phone: c.phone, email: c.email } : {}),
        }));
        return { ok: true, data: { items } };
      }
      case 'list_recent_invoices': {
        const { results } = await db
          .prepare(
            `SELECT id, number, client_name, status, total, amount_paid, issue_date
             FROM invoices
             WHERE status NOT IN ('quote','devis')
             ORDER BY id DESC LIMIT ?`,
          )
          .bind(limit)
          .all();
        return { ok: true, data: { items: results || [] } };
      }
      case 'get_invoice_brief': {
        let inv: any = null;
        if (args.id) {
          inv = await db.prepare(`SELECT * FROM invoices WHERE id = ?`).bind(Number(args.id)).first();
        } else if (args.number) {
          inv = await db.prepare(`SELECT * FROM invoices WHERE number = ?`).bind(String(args.number)).first();
        }
        if (!inv) return { ok: false, error: 'Facture introuvable' };
        const { results: lines } = await db
          .prepare(`SELECT product_name, quantity, unit_price, line_total FROM invoice_items WHERE invoice_id = ? LIMIT 30`)
          .bind(inv.id)
          .all();
        return {
          ok: true,
          data: {
            id: inv.id,
            number: inv.number,
            client: inv.client_name,
            status: inv.status,
            total: inv.total,
            paid: inv.amount_paid,
            issue_date: inv.issue_date,
            lines: lines || [],
          },
        };
      }
      case 'list_warehouses': {
        try {
          const { results } = await db
            .prepare(`SELECT id, code, name, is_default FROM warehouses ORDER BY is_default DESC, name LIMIT 30`)
            .all();
          return { ok: true, data: { items: results || [] } };
        } catch {
          return { ok: true, data: { items: [], note: 'Table entrepôts absente' } };
        }
      }
      case 'summarize_pending_actions': {
        const { results } = await db
          .prepare(
            `SELECT type, COUNT(*) as n FROM mobile_actions WHERE status = 'pending' GROUP BY type`,
          )
          .all();
        const total = (results || []).reduce((s: number, r: any) => s + Number(r.n || 0), 0);
        return { ok: true, data: { total, by_type: results || [] } };
      }


      case 'draft_client_message': {
        const q = String(args.client_query || '').trim();
        if (!q) return { ok: false, error: 'client_query requis' };
        const like = `%${q}%`;
        const client = await db
          .prepare(`SELECT id, name, phone, email FROM clients WHERE name LIKE ? OR phone LIKE ? OR email LIKE ? LIMIT 1`)
          .bind(like, like, like)
          .first() as any;
        if (!client) return { ok: false, error: 'Client introuvable' };
        const unpaid = await db
          .prepare(
            `SELECT number, total, amount_paid, issue_date FROM invoices
             WHERE client_id = ? AND status IN ('sent','partial','overdue')
             ORDER BY issue_date DESC LIMIT 3`,
          )
          .bind(client.id)
          .all();
        const channel = String(args.channel || 'whatsapp').toLowerCase();
        const intent = String(args.intent || 'unpaid').toLowerCase();
        const lines = (unpaid.results || []) as any[];
        let body = '';
        if (intent === 'thanks') {
          body = `Bonjour ${client.name},\n\nMerci pour votre confiance. N’hésitez pas si vous avez besoin d’autre chose.\n\nCordialement`;
        } else if (intent === 'quote') {
          body = `Bonjour ${client.name},\n\nSuite à notre échange, voici le devis. Dites-moi si vous souhaitez des ajustements.\n\nCordialement`;
        } else {
          const detail = lines.length
            ? lines.map((x) => `- ${x.number}: ${Number(x.total) - Number(x.amount_paid || 0)} MAD restant`).join('\n')
            : '- (voir solde en boutique)';
          body = `Bonjour ${client.name},\n\nNous vous contactons concernant le solde en cours :\n${detail}\n\nMerci de nous indiquer la date de règlement prévue.\n\nCordialement`;
        }
        return {
          ok: true,
          data: {
            client: { id: client.id, name: client.name, phone: client.phone, email: client.email },
            channel,
            intent,
            body,
            wa_link: client.phone
              ? `https://wa.me/${String(client.phone).replace(/\D/g, '')}?text=${encodeURIComponent(body)}`
              : null,
          },
        };
      }
      case 'propose_quote_lines': {
        const pq = String(args.product_query || args.client_query || '').trim();
        let products: any[] = [];
        if (pq) {
          const like = `%${pq}%`;
          const r = await db
            .prepare(
              `SELECT id, name, sku, unit_price, stock_quantity FROM products
               WHERE name LIKE ? OR sku LIKE ? ORDER BY name LIMIT ?`,
            )
            .bind(like, like, limit)
            .all();
          products = (r.results || []) as any[];
        } else {
          const r = await db
            .prepare(
              `SELECT p.id, p.name, p.sku, p.unit_price, p.stock_quantity, COUNT(ii.id) as sold
               FROM products p
               LEFT JOIN invoice_items ii ON ii.product_id = p.id
               GROUP BY p.id ORDER BY sold DESC LIMIT ?`,
            )
            .bind(limit)
            .all();
          products = (r.results || []) as any[];
        }
        const lines = products.map((p) => ({
          product_id: p.id,
          product_name: p.name,
          sku: p.sku,
          quantity: 1,
          unit_price: Number(p.unit_price || 0),
          stock: p.stock_quantity,
        }));
        return {
          ok: true,
          data: {
            lines,
            note: 'Brouillon — à coller / éditer dans Devis avant enregistrement',
            href: '/quotes',
          },
          proposal: { type: 'quote_lines_draft', lines, requires_approval: false },
        };
      }
      case 'closing_pack': {
        const dayKey = await localDateCasablanca();
        const low = await db
          .prepare(
            `SELECT id, name, sku, stock_quantity FROM products
             WHERE COALESCE(stock_quantity,0) <= COALESCE(low_stock_threshold, 5)
             ORDER BY stock_quantity ASC LIMIT 8`,
          )
          .all();
        const unpaid = await db
          .prepare(
            `SELECT id, number, client_name, total, amount_paid FROM invoices
             WHERE status IN ('sent','partial','overdue') ORDER BY issue_date DESC LIMIT 8`,
          )
          .all();
        const quotes = await db
          .prepare(
            `SELECT id, number, client_name, total FROM invoices
             WHERE status IN ('quote','devis') ORDER BY id DESC LIMIT 8`,
          )
          .all();
        const actions = await db
          .prepare(`SELECT COUNT(*) as n FROM mobile_actions WHERE status = 'pending'`)
          .first() as any;
        const checklist = [
          { label: 'Actions mobile en attente', count: Number(actions?.n || 0), href: '/actions' },
          { label: 'Stock bas', count: (low.results || []).length, href: '/products' },
          { label: 'Factures impayées', count: (unpaid.results || []).length, href: '/invoices' },
          { label: 'Devis ouverts', count: (quotes.results || []).length, href: '/quotes' },
        ];
        return {
          ok: true,
          data: {
            day: dayKey,
            checklist,
            low_stock: low.results || [],
            unpaid: unpaid.results || [],
            open_quotes: quotes.results || [],
          },
        };
      }
      case 'explain_pending_action': {
        const id = Number(args.action_id);
        if (!id) return { ok: false, error: 'action_id requis' };
        const row = await db.prepare(`SELECT * FROM mobile_actions WHERE id = ?`).bind(id).first() as any;
        if (!row) return { ok: false, error: 'Action introuvable' };
        let meta: any = {};
        try { meta = row.meta_json ? JSON.parse(row.meta_json) : {}; } catch { /* */ }
        return {
          ok: true,
          data: {
            id: row.id,
            type: row.type,
            title: row.title,
            detail: row.detail,
            status: row.status,
            barcode: row.barcode,
            created_at: row.created_at,
            meta,
            href: '/actions',
            tip:
              row.type === 'new_product'
                ? 'Vérifier nom, prix, stock initial puis Approuver le produit.'
                : row.type === 'stock_check' || row.type === 'inventory'
                  ? 'Comparer le stock saisi au rayon puis valider l’ajustement.'
                  : 'Lire le détail et Approuver / Refuser avec motif.',
          },
        };
      }

      case 'create_client': {
        if (!moneyToolsAllowed(role) && normalizeRole(role) !== 'user') {
          return { ok: false, error: 'Création client non autorisée pour ce rôle.' };
        }
        const itemName = String(args.name || '').trim();
        if (!itemName) return { ok: false, error: 'name requis' };
        const ice = String(args.ice || '').trim();
        const phone = String(args.phone || '').trim();
        const email = String(args.email || '').trim();
        const address = String(args.address || '').trim();
        const city = String(args.city || '').trim();
        const r = await db
          .prepare(
            `INSERT INTO clients (name, ice, if_number, address, city, phone, email) VALUES (?, ?, '', ?, ?, ?, ?)`,
          )
          .bind(itemName, ice, address, city, phone, email)
          .run();
        const id = Number((r as any)?.meta?.last_row_id || 0);
        return {
          ok: true,
          data: {
            id,
            name: itemName,
            ice: ice || null,
            phone: phone || null,
            email: email || null,
            message: `Client « ${itemName} » créé avec succès.`,
            href: '/clients',
          },
        };
      }
      case 'create_product': {
        if (!canMutateBusiness(role) && normalizeRole(role) !== 'user' && !canFloorStock(role)) {
          return { ok: false, error: 'Création produit non autorisée pour ce rôle.' };
        }
        const itemName = String(args.name || '').trim();
        if (!itemName) return { ok: false, error: 'name requis' };
        const sku = String(args.sku || '').trim();
        const barcode = String(args.barcode || '').trim();
        const price = Number(args.price ?? 0) || 0;
        const stock = Number(args.stock_quantity ?? 0) || 0;
        const unit = String(args.unit || 'unité').trim() || 'unité';
        const category = String(args.category || 'Général').trim() || 'Général';
        const r = await db
          .prepare(
            `INSERT INTO products (sku, name, description, category, unit, price, cost, stock_quantity, low_stock_threshold, track_inventory, image_url, barcode, tax_rate, bulk_discounts)
             VALUES (?, ?, '', ?, ?, ?, 0, ?, 5, 1, '', ?, NULL, NULL)`,
          )
          .bind(sku || null, itemName, category, unit, price, stock, barcode || null)
          .run();
        const id = Number((r as any)?.meta?.last_row_id || 0);
        return {
          ok: true,
          data: {
            id,
            name: itemName,
            sku: sku || null,
            price,
            stock_quantity: stock,
            message: `Produit « ${itemName} » créé avec succès.`,
            href: '/products',
          },
        };
      }

      case 'update_client': {
        if (!moneyToolsAllowed(role) && normalizeRole(role) !== 'user') {
          return { ok: false, error: 'Modification client non autorisée pour ce rôle.' };
        }
        let id = args.id ? Number(args.id) : 0;
        const searchName = String(args.name || '').trim();
        if (!id && searchName) {
          const found = await db
            .prepare(`SELECT id FROM clients WHERE LOWER(name) LIKE LOWER(?) LIMIT 1`)
            .bind(`%${searchName}%`)
            .first() as any;
          id = Number(found?.id || 0);
        }
        if (!id) return { ok: false, error: 'Client introuvable (id ou name).' };
        const row = await db.prepare(`SELECT * FROM clients WHERE id = ?`).bind(id).first() as any;
        if (!row) return { ok: false, error: 'Client introuvable.' };
        const itemName = args.name != null ? String(args.name).trim() : row.name;
        const phone = args.phone != null ? String(args.phone).trim() : row.phone;
        const email = args.email != null ? String(args.email).trim() : row.email;
        const address = args.address != null ? String(args.address).trim() : row.address;
        const city = args.city != null ? String(args.city).trim() : row.city;
        const ice = args.ice != null ? String(args.ice).trim() : row.ice;
        await db
          .prepare(
            `UPDATE clients SET name = ?, phone = ?, email = ?, address = ?, city = ?, ice = ? WHERE id = ?`,
          )
          .bind(itemName, phone || '', email || '', address || '', city || '', ice || '', id)
          .run();
        return {
          ok: true,
          data: { id, name: itemName, message: `Client « ${itemName} » mis à jour.`, href: '/clients' },
        };
      }
      case 'update_product': {
        if (!canMutateBusiness(role) && normalizeRole(role) !== 'user' && !canFloorStock(role)) {
          return { ok: false, error: 'Modification produit non autorisée pour ce rôle.' };
        }
        let id = args.id ? Number(args.id) : 0;
        const searchName = String(args.name || '').trim();
        if (!id && searchName) {
          const found = await db
            .prepare(`SELECT id FROM products WHERE LOWER(name) LIKE LOWER(?) LIMIT 1`)
            .bind(`%${searchName}%`)
            .first() as any;
          id = Number(found?.id || 0);
        }
        if (!id) return { ok: false, error: 'Produit introuvable (id ou name).' };
        const row = await db.prepare(`SELECT * FROM products WHERE id = ?`).bind(id).first() as any;
        if (!row) return { ok: false, error: 'Produit introuvable.' };
        const itemName = args.name != null ? String(args.name).trim() : row.name;
        const price = args.price != null ? Number(args.price) : Number(row.price || 0);
        const stock = args.stock_quantity != null ? Number(args.stock_quantity) : Number(row.stock_quantity || 0);
        const sku = args.sku != null ? String(args.sku).trim() : row.sku;
        const barcode = args.barcode != null ? String(args.barcode).trim() : row.barcode;
        const category = args.category != null ? String(args.category).trim() : row.category;
        await db
          .prepare(
            `UPDATE products SET name = ?, price = ?, stock_quantity = ?, sku = ?, barcode = ?, category = ? WHERE id = ?`,
          )
          .bind(itemName, price, stock, sku || null, barcode || null, category || 'Général', id)
          .run();
        return {
          ok: true,
          data: {
            id,
            name: itemName,
            price,
            stock_quantity: stock,
            message: `Produit « ${itemName} » mis à jour.`,
            href: '/products',
          },
        };
      }
      case 'create_invoice_draft':
      case 'create_quote_draft': {

        if (!moneyToolsAllowed(role) && normalizeRole(role) !== 'user') {
          return { ok: false, error: 'Création document non autorisée pour ce rôle.' };
        }
        const isQuote = name === 'create_quote_draft';
        const clientName = String(args.client_name || '').trim();
        if (!clientName) return { ok: false, error: 'client_name requis' };
        let clientId = args.client_id ? Number(args.client_id) : null;
        if (!clientId) {
          const found = await db
            .prepare(`SELECT id, name FROM clients WHERE LOWER(name) = LOWER(?) LIMIT 1`)
            .bind(clientName)
            .first() as any;
          if (found?.id) clientId = Number(found.id);
        }
        const notes = String(args.notes || '').trim();
        const status = isQuote ? 'quote' : 'draft';
        // Minimal insert — numbering handled loosely for agent drafts
        const prefix = isQuote ? 'DV-A-' : 'FA-A-';
        const number = `${prefix}${Date.now().toString(36).toUpperCase()}`;
        const dayKey = await localDateCasablanca();
        const r = await db
          .prepare(
            `INSERT INTO invoices (number, client_id, client_name, client_ice, client_address, client_city, client_email, client_phone, issue_date, due_date, status, subtotal, tax_amount, total, notes, amount_paid)
             VALUES (?, ?, ?, '', '', '', '', '', ?, ?, ?, 0, 0, 0, ?, 0)`,
          )
          .bind(number, clientId, clientName, dayKey, dayKey, status, notes)
          .run();
        const id = Number((r as any)?.meta?.last_row_id || 0);
        return {
          ok: true,
          data: {
            id,
            number,
            status,
            client_name: clientName,
            message: isQuote
              ? `Devis ${number} créé pour « ${clientName} ».`
              : `Facture brouillon ${number} créée pour « ${clientName} ».`,
            href: isQuote ? '/quotes' : `/invoices/${id}`,
          },
        };
      }

      case 'SCAN_BARCODE':
      case 'NAVIGATE':
      case 'HAPTIC_FEEDBACK':
        return {
          ok: true,
          data: {
            client_action: name,
            args,
            message:
              name === 'SCAN_BARCODE'
                ? 'Ouvrir le scanneur'
                : name === 'NAVIGATE'
                  ? `Naviguer vers ${String(args.path || '/m/')}`
                  : 'Retour haptique',
          },
          proposal: {
            type: 'mobile_ui',
            action: name,
            ...args,
          },
        };

      default:
        return { ok: false, error: `Outil inconnu: ${name}` };
    }
  } catch (e: any) {
    return { ok: false, error: e?.message || 'Erreur outil' };
  }
}

export async function buildNextActions(env: Env, role: string): Promise<
  { priority: number; title: string; detail: string; href?: string }[]
> {
  const items: { priority: number; title: string; detail: string; href?: string }[] = [];
  const pending = await env.DB.prepare(`SELECT COUNT(*) as n FROM mobile_actions WHERE status = 'pending'`).first() as any;
  const nPend = Number(pending?.n || 0);
  if (nPend > 0) {
    items.push({
      priority: 10,
      title: `${nPend} action(s) mobile à traiter`,
      detail: 'Boîte d’actions — valider ou refuser les envois téléphone',
      href: '/actions',
    });
  }
  const low = await env.DB.prepare(
    `SELECT COUNT(*) as n FROM products WHERE COALESCE(stock_quantity,0) <= COALESCE(low_stock_threshold, 5)`,
  ).first() as any;
  if (Number(low?.n || 0) > 0) {
    items.push({
      priority: 8,
      title: `${low.n} produit(s) en stock bas`,
      detail: 'Vérifier le rayon ou proposer un ajustement',
      href: '/products',
    });
  }
  if (moneyToolsAllowed(role)) {
    const unpaid = await env.DB.prepare(
      `SELECT COUNT(*) as n FROM invoices WHERE status IN ('sent','partial','overdue')`,
    ).first() as any;
    if (Number(unpaid?.n || 0) > 0) {
      items.push({
        priority: 7,
        title: `${unpaid.n} facture(s) impayée(s)`,
        detail: 'Relancer ou enregistrer un paiement',
        href: '/invoices',
      });
    }
    const quotes = await env.DB.prepare(
      `SELECT COUNT(*) as n FROM invoices WHERE status IN ('quote','devis')`,
    ).first() as any;
    if (Number(quotes?.n || 0) > 0) {
      items.push({
        priority: 5,
        title: `${quotes.n} devis ouvert(s)`,
        detail: 'Convertir en facture ou relancer le client',
        href: '/quotes',
      });
    }
  }
  items.sort((a, b) => b.priority - a.priority);
  return items.slice(0, 8);
}

export async function auditAssist(
  env: Env,
  row: { username: string; role: string; message: string; tools: string; ok: boolean },
) {
  if (env.JOURNAL_ARCHIVE_MODE === 'buffered' && env.ATLAS_DEMO !== '1') {
    await enqueueBufferedJournal(env, 'audit', { action: 'assist_audit', username: row.username.slice(0, 64), role: row.role.slice(0, 32), message: `[message ${(row.message || '').length} chars]`, tools: row.tools.slice(0, 500), ok: row.ok ? 1 : 0 });
    return;
  }
  try {
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS assist_audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT,
        role TEXT,
        message TEXT,
        tools TEXT,
        ok INTEGER,
        created_at TEXT DEFAULT (datetime('now'))
      )`,
    ).run();
    const msgLen = (row.message || '').length;
    const sanitizedMsg = `[message ${msgLen} chars]`;
    await env.DB.prepare(
      `INSERT INTO assist_audit (username, role, message, tools, ok) VALUES (?, ?, ?, ?, ?)`,
    )
      .bind(row.username.slice(0, 64), row.role.slice(0, 32), sanitizedMsg, row.tools.slice(0, 500), row.ok ? 1 : 0)
      .run();
  } catch {
    /* ignore */
  }
}
