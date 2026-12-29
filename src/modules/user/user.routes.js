const express = require('express');
const { userController } = require('./user.controller');
const { authMiddleware, allowRoles, allowSelfOrRoles } = require('../../middleware/authMiddleware');

const router = express.Router();

// Toutes les routes nécessitent une authentification
router.use(authMiddleware);

/**
 * @swagger
 * /api/v1/users/me:
 *   get:
 *     tags:
 *       - Users
 *     summary: Get current user
 *     description: Get the authenticated user's information
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: User information retrieved successfully
 *       401:
 *         description: Unauthorized
 */
router.get('/me', userController.getCurrentUser);

/**
 * @swagger
 * /api/v1/users/my-children:
 *   get:
 *     tags: [Users]
 *     summary: Get my child accounts (parent only)
 *     description: Returns all sub_account_learner accounts created by the authenticated learner.
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: List of child accounts
 *       403:
 *         description: Not a learner account
 */
router.get('/my-children', allowRoles('learner'), (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); }, userController.getMyChildren);

/**
 * @swagger
 * /api/v1/users/my-progress:
 *   get:
 *     summary: Progression actuelle de l'enfant connecté
 *     description: >
 *       Retourne data.stats (XP, pièces, séries, minutes d'étude, exercices/leçons/niveaux complétés,
 *       certificats, badges, taux de réussite — agrégats globaux tous langues confondues) et
 *       data.languages (toutes les langues de l'enfant, chacune avec son statut/XP/temps passé/dates
 *       + le niveau/thème/sous-thème en cours et leur taux de finition). Accessible au parent et à l'enfant.
 *     tags: [Users]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Progression actuelle retournée
 *       403:
 *         description: Réservé aux comptes enfants
 */
router.get('/my-progress', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); }, userController.getMyProgress);

/**
 * @swagger
 * /api/v1/users/me:
 *   put:
 *     tags:
 *       - Users
 *     summary: Update current user
 *     description: Update the authenticated user's own profile (firstName, lastName, email, phone, username). Au moins un champ doit être fourni.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               firstName:
 *                 type: string
 *               lastName:
 *                 type: string
 *               username:
 *                 type: string
 *               email:
 *                 type: string
 *                 format: email
 *               phone:
 *                 type: string
 *     responses:
 *       200:
 *         description: User successfully updated
 *       400:
 *         description: Email/phone/username déjà utilisé, ou aucun champ valide fourni
 *       401:
 *         description: Unauthorized
 */
router.put('/me', userController.updateUser);


/**
 * @swagger
 * /api/v1/users/profile-filters:
 *   get:
 *     tags:
 *       - Users
 *     summary: Get users by profile filters
 *     description: Retrieve users using advanced profile filters
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: country
 *         schema:
 *           type: string
 *         description: Filter by country
 *       - in: query
 *         name: language
 *         schema:
 *           type: string
 *         description: Filter by language
 *       - in: query
 *         name: level
 *         schema:
 *           type: string
 *         description: Filter by language level (A1, A2, B1, B2, C1, C2)
 *       - in: query
 *         name: accountType
 *         schema:
 *           type: string
 *         description: Filter by account type
 *       - in: query
 *         name: minAge
 *         schema:
 *           type: integer
 *         description: Minimum age
 *       - in: query
 *         name: maxAge
 *         schema:
 *           type: integer
 *         description: Maximum age
 *       - in: query
 *         name: search
 *         schema:
 *           type: string
 *         description: Search by username or email
 *       - in: query
 *         name: page
 *         schema:
 *           type: integer
 *         description: Page number
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *         description: Number of results per page
 *     responses:
 *       200:
 *         description: Users retrieved successfully
 *       401:
 *         description: Unauthorized
 */
router.get('/profile-filters', userController.getUsersByProfileFilters);

/**
 * @swagger
 * /api/v1/users/me:
 *   delete:
 *     tags:
 *       - Users
 *     summary: Delete current user (RGPD, avec délai de grâce)
 *     description: Demande de suppression du compte — déconnecte tous les appareils actuels, mais le compte RESTE actif (connexion toujours possible) et ses données personnelles ne sont PAS encore touchées. GET /users/me expose alors deletionRequestedAt (non-null), pour que l'app affiche un bouton d'annulation. Un job planifié anonymise définitivement (email, téléphone, username, nom/prénom) 30 jours après la demande, sauf annulation via POST /me/cancel-deletion entre-temps.
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Suppression demandée, anonymisation définitive dans 30 jours sauf annulation
 *       400:
 *         description: Suppression déjà demandée ou déjà effective
 *       401:
 *         description: Unauthorized
 */
router.delete('/me', userController.deleteUser);

/**
 * @swagger
 * /api/v1/users/me/cancel-deletion:
 *   post:
 *     tags:
 *       - Users
 *     summary: Annuler une demande de suppression de compte
 *     description: Annule la demande (deletionRequestedAt remis à null) pendant le délai de grâce de 30 jours. Impossible une fois l'anonymisation définitive effectuée par le job planifié.
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Suppression annulée
 *       400:
 *         description: Aucune suppression en attente, ou compte déjà définitivement supprimé
 *       401:
 *         description: Unauthorized
 */
router.post('/me/cancel-deletion', userController.cancelAccountDeletion);

/**
 * @swagger
 * /api/v1/users:
 *   get:
 *     tags:
 *       - Users
 *     summary: Get all users
 *     description: Get a list of all users (Admin only)
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: List of users retrieved successfully
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - Admin access required
 */
router.get('/', allowRoles('admin', 'plateform_manager'), userController.getAllUsers);

/**
 * @swagger
 * /api/v1/users/stats:
 *   get:
 *     tags:
 *       - Users
 *     summary: Get user statistics
 *     description: Get user statistics (Admin only)
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Statistics retrieved successfully
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - Admin access required
 */
router.get('/stats', allowRoles('admin'), userController.getStats);

/**
 * @swagger
 * /api/v1/users/{id}:
 *   get:
 *     tags:
 *       - Users
 *     summary: Get user by ID
 *     description: Get a specific user's information
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: User ID
 *     responses:
 *       200:
 *         description: User retrieved successfully
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - can only view your own profile unless admin
 *       404:
 *         description: User not found
 */
router.get('/:id', allowSelfOrRoles('id', 'admin', 'plateform_manager'), userController.getUserById);

/**
 * @swagger
 * /api/v1/users/{id}:
 *   put:
 *     tags:
 *       - Users
 *     summary: Update user by ID
 *     description: Update a specific user's information
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: User ID
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               firstName:
 *                 type: string
 *               lastName:
 *                 type: string
 *               username:
 *                 type: string
 *               email:
 *                 type: string
 *                 format: email
 *               phone:
 *                 type: string
 *     responses:
 *       200:
 *         description: User successfully updated
 *       400:
 *         description: Email/phone/username déjà utilisé, ou aucun champ valide fourni
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - can only update your own profile unless admin
 *       404:
 *         description: User not found
 */
router.put('/:id', allowSelfOrRoles('id', 'admin', 'plateform_manager'), userController.updateUser);

/**
 * @swagger
 * /api/v1/users/{id}:
 *   delete:
 *     tags:
 *       - Users
 *     summary: Delete user by ID (RGPD, avec délai de grâce)
 *     description: Demande de suppression — le compte reste actif, seules ses sessions actuelles sont révoquées. Anonymisation définitive par le job planifié 30 jours après sauf annulation via POST /:id/cancel-deletion.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: User ID
 *     responses:
 *       200:
 *         description: Suppression demandée, anonymisation définitive dans 30 jours sauf annulation
 *       400:
 *         description: Suppression déjà demandée ou déjà effective
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - can only delete your own account unless admin
 *       404:
 *         description: User not found
 */
router.delete('/:id', allowSelfOrRoles('id', 'admin', 'plateform_manager'), userController.deleteUser);

/**
 * @swagger
 * /api/v1/users/{id}/cancel-deletion:
 *   post:
 *     tags:
 *       - Users
 *     summary: Annuler une demande de suppression (par ID)
 *     description: Réactive le compte pendant le délai de grâce de 30 jours.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Suppression annulée, compte réactivé
 *       400:
 *         description: Aucune suppression en attente, ou compte déjà définitivement supprimé
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - can only cancel your own account deletion unless admin
 *       404:
 *         description: User not found
 */
router.post('/:id/cancel-deletion', allowSelfOrRoles('id', 'admin', 'plateform_manager'), userController.cancelAccountDeletion);

module.exports = router;