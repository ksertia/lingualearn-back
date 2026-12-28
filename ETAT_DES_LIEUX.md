# État des lieux — Backend LinguaLearn / Tibi

Audit module par module de l'API, basé sur une lecture directe du code, de l'historique git et du schéma de données (26 novembre 2026).

Légende : ✅ complet et fonctionnel · ⚠️ fonctionnel mais avec un trou ou un résidu · ❌ absent ou vide

## Le plus urgent

### ❌ Trou de sécurité — pas de contrôle de rôle sur le contenu pédagogique

`theme`, `sub-theme`, `content` et `sub-theme-evaluation` exposent leurs routes d'écriture (`POST`/`PATCH`/`DELETE`) sans `allowRoles('admin', 'plateform_manager')`. Concrètement : n'importe quel compte `learner` avec un abonnement actif peut aujourd'hui créer, modifier ou supprimer un thème, un sous-thème, un contenu ou une évaluation via l'API.

C'est le même type de faille déjà corrigée ailleurs cette année (IDOR transversal sur user/subscription/payment/gamification/notification/progress) — juste pas encore appliquée à ces quatre modules-ci.

### ⚠️ Chantier inachevé — ancienne hiérarchie `Module` jamais nettoyée

Le code a basculé vers `Language → Level → Theme → SubTheme`, plus aucune référence à `Module` dans `src/`. Mais le modèle `Module` / `UserModuleProgress` est toujours déclaré dans `prisma/schema.prisma`, et les tables existent toujours en base.

Trois scripts prévus pour ce nettoyage existent déjà : `migrate-module-to-theme.js`, `rollback-module-migration.js`, `cleanup-old-module-hierarchy.js`. Rien n'indique que le dernier ait jamais été lancé.

## Modules — détail

| Module | État | Rôle | Détail |
|---|---|---|---|
| `auth` | ✅ | Inscription, connexion, OTP, refresh token, comptes enfants | — |
| `user` | ✅ | CRUD profil, liste admin, comptes enfants, stats | Endpoints sensibles en `no-store` |
| `Level` | ✅ | Niveaux pédagogiques et progression | Redondance mineure avec des routes dupliquées dans `routes/index.js` |
| `language` | ✅ | Langues, hiérarchie complète, affectation aux enfants | Fichier de routes très chargé (20+ routes), candidat à un découpage |
| `theme` | ⚠️ | Thèmes (regroupement de sous-thèmes) | **Aucun contrôle de rôle** sur l'écriture — voir encadré |
| `sub-theme` | ⚠️ | Sous-thèmes (contenus + évaluation) | Même trou |
| `content` | ⚠️ | Contenus, blocs de contenu, soumission d'exercice | Même trou sur create/update/delete/blocks |
| `sub-theme-evaluation` | ⚠️ | Évaluation de fin de sous-thème | Même trou |
| `progress` | ✅ | Recalcul et lecture de progression, recommandation | — |
| `discover` | ✅ | Découverte publique sans compte | Résidu textuel "Module" dans la doc Swagger (cosmétique) |
| `subscription` / `subscription_plan` | ✅ | Abonnements et plans, coins | — |
| `payment` | ⚠️ | Paiement mobile money (OTP, confirmation, historique, coins) | Orange/Moov ont un vrai provider ; **Coris Money retombe sur un OTP générique**, pas d'intégration réelle |
| `transaction` | ⚠️ | Wallet coins, historique | `transaction.schema.js` **vide (0 octet)**, pas de validation Joi dédiée identifiée |
| `referral` | ✅ | Parrainage (code, récompenses XP/coins) | — |
| `gamification` | ✅ | XP, coins, badges, streak, classement | — |
| `notification` | ✅ | CRUD notifications utilisateur | — |
| `message_ws` | ✅ | Messagerie temps réel (WebSocket + REST) | — |
| `upload` | ✅ | Upload fichiers, transcodage HLS asynchrone | — |
| `standard` | ✅ | Mode Standard — sessions courtes guidées | Chantier le plus récent, bien protégé — référence pour corriger theme/sub-theme/content |
| `admin_dashboard` | ✅ | Statistiques globales plateforme | — |
| `app_setting` | ✅ | Paramètres globaux, ajustement trial | — |
| `certificat` | ❌ | Certificats de complétion | **4 fichiers vides**, module non monté. Modèle Prisma `Certificate`/`UserCertificate` complet mais inexploité |
| `user_dashbord` | ❌ | Tableau de bord utilisateur consolidé | **4 fichiers vides**, module non monté |

## Chronologie des grands chantiers

1. Refonte du contenu de cours + système de blocs (`ContentBlock`)
2. Système de parrainage complet + wallet coins
3. Renommage **LinguaLearn → Tibi** (package, Redis, Cloudinary, Swagger)
4. Refonte de la hiérarchie pédagogique : **Module → Thème → Sous-thème → Contenu + Évaluation**
5. Refonte du module Discover, suppression du module evaluation mort
6. Stockage média local + transcodage HLS asynchrone
7. **Retrait de Module** de la hiérarchie → **Language → Level → Theme → SubTheme**
8. Limite de comptes enfants par abonnement + **audit et correction IDOR transversal** + doc Swagger des réponses 403
9. Backend du **Mode Standard** — chantier le plus récent

## Gaps en un coup d'œil

| Module | Ce qui manque | Impact |
|---|---|---|
| theme / sub-theme / content / evaluation | Aucun `allowRoles` sur les routes d'écriture | N'importe quel abonné peut créer/modifier/supprimer du contenu pédagogique |
| Prisma schema | `Module` / `UserModuleProgress` jamais retirés | Tables mortes en base, schéma incohérent avec le code réel |
| payment | Coris Money sans provider réel | Paiement Coris non fonctionnel en conditions réelles |
| transaction | `schema.js` vide | Pas de validation Joi dédiée identifiée |
| certificat | Module entièrement vide, non monté | Aucune API pour un modèle de données déjà complet |
| user_dashbord | Module entièrement vide, non monté | Pas de tableau de bord consolidé côté API |
| Level / language | Routes dupliquées entre modules et `routes/index.js` | Confusion sur la route "officielle" à utiliser |

---

Audit basé sur une lecture directe du code source, de `git log` et de `prisma/schema.prisma` au 26 novembre 2026. Aucun `TODO`/`FIXME` trouvé dans le code — les seules traces de travail inachevé sont structurelles (fichiers vides, scripts jamais exécutés, schéma non nettoyé).
