<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/atlas-logo-dark.png" />
    <img src="public/atlas-logo-light.png" alt="Atlas Commerce" width="320" />
  </picture>
  <h1>Atlas Commerce</h1>
  <p><strong>ERP, caisse et facturation auto-hébergés pour les commerces et grossistes</strong><br />Stock multi-dépôts · ventes · factures · achats · rapports · application mobile</p>

  <!-- Badges: the sync markers keep the version on the first row. -->
  <p>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-yellow.svg" alt="MIT license" /></a>
    <a href="LICENSE-APACHE"><img src="https://img.shields.io/badge/License-Apache--2.0-blue.svg" alt="Apache 2.0 license" /></a>
    <!-- SUPPORT-SYNC:badge:start -->
  <img src="https://img.shields.io/badge/version-0.9.9--alpha.1-blue" alt="Version 0.9.9-alpha.1" />
<!-- SUPPORT-SYNC:badge:end -->
  </p>

  <p><a href="https://github.com/Etherealmber/atlas-commerce/issues/new">Signaler un problème</a> · <a href="SETUP.md">Guide de déploiement</a> · Maintenu par <a href="https://github.com/Etherealmber">Etherealmber</a></p>
</div>

Atlas Commerce est un ERP/POS conçu pour les commerces, grossistes et entrepôts au Maroc. Il regroupe le catalogue, les stocks, la caisse, les factures et les opérations courantes dans une application web auto-hébergeable, avec une PWA mobile et un client Android natif séparé.

## Fonctionnalités

| Domaine | Fonctions |
| --- | --- |
| Stock | Multi-dépôts, mouvements, transferts, inventaires, lots et seuils |
| Ventes | Caisse, tickets, factures, devis, avoirs et remboursements |
| Achats | Fournisseurs, factures d'achat et réceptions |
| Gestion | Clients, employés, paie, trésorerie et rapports |
| Mobile | PWA installable, scan de codes-barres, catalogue mis en cache et file de mouvements hors ligne |
| Sécurité | Rôles, OTP, sessions, audit et options WebAuthn désactivées par défaut |

Les opérations stock saisies hors ligne restent **en attente** jusqu'à l'accusé de réception du serveur. La reprise est ordonnée et idempotente ; les conflits de révision et les erreurs terminales sont présentés pour résolution au lieu d'être rejoués silencieusement. Le contrat et les limites sont décrits dans [`docs/offline-operations.md`](docs/offline-operations.md). Au démarrage, les pages protégées restent fermées tant que la session et les rôles ne sont pas vérifiés ; en cas de déconnexion, une nouvelle tentative est proposée et lancée automatiquement au retour du réseau.

## Captures

Captures de l'interface de démonstration avec données fictives :

| Web | Mobile |
| --- | --- |
| ![Tableau de bord Atlas Commerce](public/shots/site-dashboard-light.webp) | ![Accueil mobile Atlas Commerce](public/shots/phone-home-demo.webp) |
| ![Catalogue de démonstration](public/shots/desktop-products-demo.webp) | ![Catalogue mobile de démonstration](public/shots/phone-products-demo.webp) |

## Architecture

- **Client** : React, TypeScript et Vite ; PWA avec cache d'interface statique.
- **API** : Cloudflare Workers, Hono et D1 (SQLite).
- **Fichiers** : Cloudflare R2 ; le Worker sert aussi les mises à jour Android configurées.
- **Cache et coordination** : KV pour les usages opérationnels directs ; certains services optionnels utilisent Upstash ou Rivet lorsqu'ils sont configurés.
- **Mesures de requête** : sur certains GET instrumentés, `Server-Timing` peut inclure `dbQueryMs` et `rivetMs` pour les appels D1 et Rivet observés. La couverture est partielle et les durées cumulées peuvent se chevaucher ; elles ne s'additionnent donc pas nécessairement à la durée totale. Les mesures non observées sont omises. La liste non filtrée des emplacements contourne la barrière de migration et indique `autoMigration;desc="bypassed"` sans durée.
- **Android natif** : dépôt séparé, [Etherealmber/atlas-commerce-android](https://github.com/Etherealmber/atlas-commerce-android).

## Développement local

Prérequis : Node.js 20 ou plus récent et npm.

```bash
git clone https://github.com/Etherealmber/atlas-commerce.git
cd atlas-commerce
npm install

# Secrets locaux seulement ; .dev.vars est ignoré par Git.
cat > .dev.vars <<'EOF'
ADMIN_USERNAME=admin
ADMIN_PASSWORD=ChangeMe-with-a-long-random-password
JWT_SECRET=replace-with-a-long-random-random-secret
EOF

# Créer la base locale depuis la chaîne de migrations, puis lancer l'app.
npx wrangler d1 migrations apply DB --local
npm run dev -- --port 36521
```

Ouvrez <http://localhost:36521>. Le serveur de développement Vite/Cloudflare utilise la même origine pour l'API et D1 local. N'ajoutez jamais de secret de production au fichier `.dev.vars` ou au dépôt.

Vérifications courantes :

```bash
npx tsc --noEmit
npm test
npm run lint
```

Pour exécuter les scénarios API et préparer des captures, consultez les scripts et prérequis listés dans [`package.json`](package.json). Le mode démo nécessite en plus un `RIVET_TOKEN` local valide ; sans cette configuration, il reste désactivé.

## Déploiement

Le guide [`SETUP.md`](SETUP.md) est la référence pour créer les ressources Cloudflare, configurer les bindings et secrets, appliquer les migrations, puis déployer. Les migrations D1 doivent être appliquées dans l'ordre depuis une base vierge ; ne pré-remplissez pas la base en exécutant `schema.sql` avant la chaîne de migrations.

## Documentation maintenue

- [Installation et déploiement](SETUP.md)
- [Sécurité et signalement privé](SECURITY.md)
- [Contributions](CONTRIBUTING.md)
- [API partenaire](PARTNER_API.md)
- [Contrat de synchronisation stock hors ligne](docs/offline-operations.md)
- [API finance](docs/api-finance.md)
- [Sauvegardes et planification](docs/backup-scheduling.md)
- [Rapports GitHub](docs/reports-github.md)
- [WebAuthn / passkeys](docs/webauthn.md)
- [Contribution aux traductions](docs/localization-contributing.md)
- [Migrations D1](migrations/README.md)
- [Service Rivet Actors](services/rivet-actors/README.md)

Les notes de version visibles pour les utilisateurs sont dans l'application (**Nouveautés**). Ce README ne conserve pas un changelog parallèle.

## Version et support

<!-- SUPPORT-SYNC:support:start -->
Version actuelle : **0.9.9-alpha.1** (gelée jusqu'au prochain ordre de push).

> **Politique de support** : seule la mineure courante (**0.9**) reçoit correctifs et mises à jour de sécurité. Dès la sortie de la mineure suivante (ex. 0.10.0), la mineure précédente passe immédiatement en fin de support — 0.8.x l'est depuis 0.9.0. Les versions 0.8.x et antérieures ne sont plus supportées.
<!-- SUPPORT-SYNC:support:end -->

## Traductions

L'interface comprend des catalogues français, anglais et arabe sous [`src/i18n/catalogs/`](src/i18n/catalogs/). Pour contribuer, voir le [guide de localisation](docs/localization-contributing.md), puis lancer `npm run i18n:validate`.

## Licence

Distribué au choix sous licence [MIT](LICENSE) ou [Apache License 2.0](LICENSE-APACHE). Consultez les notices correspondantes et [`CONTRIBUTING.md`](CONTRIBUTING.md) avant de soumettre des modifications.
