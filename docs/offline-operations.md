# Mouvements de stock hors ligne — contrat Web et Android

Ce document décrit le contrat actuellement implémenté par le Worker et utilisé par la PWA `/m`. Le client Android natif peut utiliser le même mode recommandé, une opération par requête. [`android-offline-inventory-contract.md`](android-offline-inventory-contract.md) en est le résumé anglais. Les deux endpoints exposent aussi un ancien mode par lot, documenté en §7 ; il n'est pas utilisé par la file Web.

Le périmètre couvre les mouvements terrain `receive`, `issue` et `count`. Les réceptions de factures fournisseurs restent dans le flux achats (`POST /api/bills/:id/receive`).

## 1. Lire un stock avec sa révision

Avant une saisie hors ligne, lire les emplacements actifs et le stock du produit :

```http
GET /api/inventory/locations?product_id=42
Authorization: Bearer <session-token>
```

```json
{
  "success": true,
  "data": [
    {
      "location_id": "3",
      "id": 3,
      "code": "MAG",
      "name": "Magasin principal",
      "is_default": 1,
      "quantity": 15,
      "revision": 8
    }
  ]
}
```

`GET /api/inventory/products/:id/placements` fournit aussi les placements du produit avec `quantity` et `revision`, sous `data.placements`. Une révision initiale vaut `0`. La PWA conserve les informations par produit dans IndexedDB quand elles sont lues en ligne. Le total produit seul ne permet pas de reconstruire un stock par emplacement.

- Envoyer le **numéro entier positif** de l'emplacement dans `location_id`, jamais son `code`.
- Pour `count`, conserver la révision lue dans `observed_revision`. Le Worker la compare à la révision courante.
- `observed_quantity` est une observation cliente, pas une valeur faisant autorité. Le Worker ne l'utilise pas pour écraser le stock.
- Si le client ne possède pas de quantité et de révision pour ce produit/emplacement, il doit demander une lecture en ligne avant d'autoriser le mouvement hors ligne. Ne pas inventer une quantité ou une révision égale à zéro.

## 2. Mode recommandé : une opération par requête

```http
POST /api/inventory/offline-operations
Authorization: Bearer <session-token>
Idempotency-Key: 550e8400-e29b-41d4-a716-446655440000
X-Device-Id: phone-01
Content-Type: application/json
```

```json
{
  "operation_id": "550e8400-e29b-41d4-a716-446655440000",
  "kind": "count",
  "product_id": 42,
  "location_id": 3,
  "counted_quantity": 17,
  "observed_quantity": 15,
  "observed_revision": 8,
  "note": "Comptage rayon",
  "client_occurred_at": "2026-12-11T09:30:00Z"
}
```

`operation_id` doit correspondre exactement à l'en-tête `Idempotency-Key`. Le client génère cette clé une fois à la création locale de l'opération et la conserve pour chaque réessai. `X-Device-Id` est facultatif. Rôles d'écriture acceptés : `owner`, `admin`, `secretaire` et `stock`.

Champs selon le type :

| `kind` | Champs métier | Règles |
| --- | --- | --- |
| `receive` | `quantity_delta` | Nombre fini strictement positif. |
| `issue` | `quantity_delta` | Nombre fini strictement positif ; le Worker refuse une sortie qui rend le stock négatif lorsque le paramètre correspondant l'interdit. |
| `count` | `counted_quantity`, `observed_revision` | Quantité finie ≥ 0 et révision entière ≥ 0. La révision doit être celle observée au moment du comptage. |

`product_id` et `location_id` doivent désigner un produit existant et un emplacement actif. `note` est facultatif et limité par le Worker. `client_occurred_at` est une date fournie par le client à titre de traçabilité, pas l'horloge d'autorité.

### Réponse de succès

HTTP `200`, même forme lors de l'application initiale et du rejeu :

```json
{
  "success": true,
  "data": {
    "operation_id": "550e8400-e29b-41d4-a716-446655440000",
    "kind": "count",
    "product_id": 42,
    "location_id": 3,
    "previous_quantity": 15,
    "new_quantity": 17,
    "product_total": 17,
    "movement_id": 99,
    "revision": 9,
    "applied_at": "2026-12-11T09:30:02.120Z",
    "replayed": false
  }
}
```

Si la clé et le corps sont identiques à une opération déjà appliquée pour ce compte : HTTP `200`, `Idempotent-Replay: true`, même résultat enregistré avec `data.replayed: true`, sans deuxième mouvement. Même clé avec corps différent : HTTP `409 IDEMPOTENCY_KEY_REUSED`.

## 3. Écritures concurrentes et conflits

Les écritures de stock sont protégées par une comparaison-échange (CAS) sur la révision de l'emplacement. Les mises à jour de quantité par emplacement, total produit, mouvement et reçu idempotent sont validées ensemble dans le batch D1 conditionnel. Un conflit n'écrase pas le stock concurrent.

Un comptage dont `observed_revision` n'est plus courant renvoie HTTP `409 COUNT_CONFLICT`, avec les champs `current_quantity`, `current_revision` et `product_total` (également présents sous `data`). Une course CAS pendant une autre opération peut renvoyer `409 REVISION_CONFLICT` avec les mêmes valeurs courantes. Le client doit afficher le conflit, actualiser/réconcilier le stock, puis créer une **nouvelle** opération explicite ; ne pas rejouer automatiquement le comptage obsolète avec une révision remplacée.

## 4. File Web `/m` et politique de reprise

La file d'inventaire Web est séparée de la file d'actions/outbox. Elle est persistée dans IndexedDB, avec un numéro de séquence local et un `operation_id` durable.

- Une opération sans réseau est mise en file seulement si le client dispose d'un instantané quantité/révision fiable pour ce placement.
- Quand l'app est en ligne, les opérations sont envoyées une à une, dans l'ordre FIFO. Une réponse réussie retire uniquement cette ligne.
- `COUNT_CONFLICT` et `REVISION_CONFLICT` deviennent des éléments visibles « conflit ». Les autres erreurs `4xx` non classées comme conflit deviennent « échec » terminal.
- Une erreur réseau, `401`, `408`, `425`, `429` ou `5xx` garde l'opération en attente avec le même identifiant et arrête la reprise à cet endroit. Après conflit ou échec, aucune opération suivante ne passe devant ; l'utilisateur doit réconcilier ou retirer la ligne bloquante.
- L'écran mobile affiche le nombre d'opérations en attente, de conflits et d'échecs, les détails disponibles, une action de synchronisation en ligne et une action explicite de retrait pour les conflits/échecs. Retirer une opération ne l'applique pas au serveur.
- La mise à jour en arrière-plan demande la balise `atlas-offline-inv-ops`. Le service worker notifie les pages ouvertes ; la page relance alors la file d'inventaire. Le service worker ne possède ni session utilisateur ni accès API autonome : si aucune page n'est ouverte, la file sera reprise à la prochaine ouverture ou au retour dans une page en ligne.
- Les mouvements Web, la reprise et les retraits partagent un verrou Web Locks exclusif par origine. Une nouvelle saisie en ligne attend la reprise des lignes précédentes ; si la tête reste bloquée, la nouvelle ligne rejoint la fin. Sans Web Locks, ces actions échouent sans envoi plutôt que de risquer un dépassement. Ce verrou ne coordonne pas les autres appareils ou clients natifs.
- Chaque nouvelle ligne mémorise le nom d'utilisateur et l'origine API lors de sa création. Une reprise sous un autre compte ou une autre origine est bloquée avant l'appel réseau ; revenez au contexte d'origine pour la reprendre. Les anciennes lignes dépourvues de ces métadonnées sont bloquées et doivent être vérifiées avant retrait.

Un HTTP `401` peut nécessiter une nouvelle authentification ; l'opération reste en attente, mais ne sera pas rejouée sous un compte/serveur différent. Toute modification de compte/appareil doit être résolue avant de poursuivre.

## 5. Codes et traitement côté client

| HTTP / code | Traitement attendu |
| --- | --- |
| `400 MISSING_IDEMPOTENCY_KEY`, `OPERATION_ID_MISMATCH`, `QTY_INVALID` | Requête invalide ; corriger les données puis créer une nouvelle opération. |
| `401` | Session à renouveler ; garder l'opération, ne pas l'abandonner. |
| `403 FORBIDDEN_ROLE` | Échec terminal pour le rôle courant ; vérifier l'accès avant toute nouvelle opération. |
| `404 PRODUCT_NOT_FOUND`, `LOCATION_NOT_FOUND` | Référence absente/inactive ; échec terminal à résoudre. |
| `409 COUNT_CONFLICT` ou `REVISION_CONFLICT` | Conflit de stock visible ; réconcilier avant de débloquer la file. |
| `409 IDEMPOTENCY_KEY_REUSED` | Échec terminal : ne jamais réutiliser une clé avec un corps différent. |
| `408`, `425`, `429`, `5xx` ou réseau interrompu | Réessai ultérieur avec la même clé et le même corps ; arrêter la FIFO. |
| Autre `4xx` | Échec terminal visible, pas de boucle de réessai automatique. |

Les reçus d'idempotence expirés sont purgés après sept jours. Ne pas conserver une file d'opérations au-delà de cette période sans réconcilier son état : après expiration, la garantie de déduplication d'une clé ancienne n'est plus assurée.

## 6. Portée et invariants du Worker

- L'identité et le rôle viennent de la session Worker, jamais du corps d'opération.
- `products.stock_quantity` est recalculé depuis les quantités des emplacements après une mutation acceptée.
- Une révision change sur les écritures stock qui touchent le placement. Un compte peut observer une réponse intermédiaire si une autre écriture arrive en parallèle ; relire l'état courant après une course.
- Les webhooks stock ne sont émis que pour une mutation acceptée, pas pour un rejeu idempotent.
- Les réceptions d'achats fournisseur ne sont pas des opérations terrain hors ligne et gardent leur flux facture/réception distinct.

## 7. Compatibilité historique : requête par lot

Le Worker accepte aussi un corps avec `operations[]` (maximum 200 lignes), hérité du client Android précédent. Il n'est pas utilisé par la file `/m`. Chaque ligne doit porter sa propre `idempotency_key` ; l'en-tête `Idempotency-Key` sur la requête entière est facultatif et ne remplace pas les clés par opération.

```json
{
  "device_id": "android-old-client",
  "client_ts": "2026-12-11T09:30:00Z",
  "operations": [
    {
      "op": "receive",
      "product_id": 42,
      "location_id": 3,
      "quantity": 5,
      "idempotency_key": "550e8400-e29b-41d4-a716-446655440001",
      "client_ts": "2026-12-11T09:29:00Z",
      "reason": "Réception terrain"
    },
    {
      "op": "count",
      "product_id": 42,
      "location_id": 3,
      "counted_on_hand": 17,
      "expected_revision": 8,
      "idempotency_key": "550e8400-e29b-41d4-a716-446655440002"
    }
  ]
}
```

`issue` utilise aussi `quantity` strictement positif. Un `count` utilise `counted_on_hand` et `expected_revision`. La réponse HTTP `200` contient `data[]` dans l'ordre de traitement, avec un statut par opération (`applied`, `replayed`, `conflict` ou `rejected`) et son propre champ `http`. Un succès partiel est donc possible. Le client qui utilise ce mode doit interpréter chaque résultat et gérer lui-même l'ordre/reprise ; ne pas traiter `success: true` sur l'enveloppe comme la réussite de toutes les lignes. Le Worker traite les lignes en séquence, mais le lot complet n'est pas une transaction atomique unique.
