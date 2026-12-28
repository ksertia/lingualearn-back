const express = require('express');
const { authController } = require('./auth.controller');
const { authMiddleware, allowRoles } = require('../../middleware/authMiddleware');

const router = express.Router();

/**
 * @swagger
 * tags:
 *   name: Authentication
 *   description: User authentication and account management
 */

/**
 * @swagger
 * components:
 *   schemas:
 *     UserRegistration:
 *       type: object
 *       required:
 *         - firstName
 *         - lastName
 *         - password
 *         - accountType
 *         - termsVersion
 *       properties:
 *         firstName:
 *           type: string
 *           example: John
 *         lastName:
 *           type: string
 *           example: Doe
 *         email:
 *           type: string
 *           format: email
 *           example: user@example.com
 *         phone:
 *           type: string
 *           example: "+22670123456"
 *         password:
 *           type: string
 *           format: password
 *           example: password123
 *         username:
 *           type: string
 *           nullable: true
 *           example: null
 *         accountType:
 *           type: string
 *           enum: [admin, learner, plateform_manager, teacher]
 *           default: learner
 *         termsVersion:
 *           type: string
 *           description: Version des CGU acceptée par l'utilisateur — doit correspondre à la version courante retournée par GET /api/v1/auth/terms, sinon l'inscription est refusée (code TERMS_VERSION_MISMATCH)
 *           example: "1.0"
 *       description: "Note: email ou phone est obligatoire"
 *
 *     UserLogin:
 *       type: object
 *       properties:
 *         loginInfo:
 *           type: string
 *           example: "user@example.com"
 *           description: Can be email, username, or phone number
 *         password:
 *           type: string
 *           format: password
 *           example: password
 *         device:
 *           type: object
 *           description: Infos de l'appareil qui se connecte (app mobile) — optionnel, stocké dans la session pour la gestion multi-appareils
 *           properties:
 *             deviceId:
 *               type: string
 *               description: UUID propre à l'installation
 *               example: "550e8400-e29b-41d4-a716-446655440000"
 *             deviceName:
 *               type: string
 *               example: "Téléphone Android"
 *             platform:
 *               type: string
 *               example: "android"
 *           required:
 *             - deviceId
 *       required:
 *         - loginInfo
 *         - password
 *
 *     ForgotPassword:
 *       type: object
 *       properties:
 *         loginInfo:
 *           type: string
 *           example: user@example.com
 *           description: Peut être email, username ou numéro de téléphone
 *       required:
 *         - loginInfo
 *
 *     ResetPassword:
 *       type: object
 *       properties:
 *         token:
 *           type: string
 *           example: "a1b2c3d4e5f6g7h8i9j0"
 *         password:
 *           type: string
 *           format: password
 *           example: password
 *       required:
 *         - token
 *         - password
 *
 *     VerifyAccount:
 *       type: object
 *       properties:
 *         token:
 *           type: string
 *           example: "123456"
 *       required:
 *         - token
 *
 *     ChangePassword:
 *       type: object
 *       properties:
 *         currentPassword:
 *           type: string
 *           format: password
 *           example: Oldpassword
 *         newPassword:
 *           type: string
 *           format: password
 *           example: Newpassword
 *       required:
 *         - currentPassword
 *         - newPassword
 *
 *     RefreshToken:
 *       type: object
 *       properties:
 *         refreshToken:
 *           type: string
 *           example: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
 *       required:
 *         - refreshToken
 */

/**
 * @swagger
 * /api/v1/auth/terms:
 *   get:
 *     tags: [Authentication]
 *     summary: Version courante des CGU
 *     description: À appeler avant l'inscription pour afficher les CGU et récupérer la version à renvoyer dans termsVersion. Public, aucune authentification requise.
 *     responses:
 *       200:
 *         description: Version courante
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 data:
 *                   type: object
 *                   properties:
 *                     version:
 *                       type: string
 *                       example: "1.0"
 */
router.get('/terms', authController.getTerms);

/**
 * @swagger
 * /api/v1/auth/register:
 *   post:
 *     tags: [Authentication]
 *     summary: Register a new user
 *     description: Create a new user account with email/phone and password
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/UserRegistration'
 *     responses:
 *       201:
 *         description: User successfully registered
 *       400:
 *         description: Bad request - invalid input, ou version des CGU perimee (code TERMS_VERSION_MISMATCH)
 *       409:
 *         description: Conflict - email or phone already exists
 */
router.post('/register', authController.register);


/**
 * @swagger
 * /api/v1/auth/login:
 *   post:
 *     tags: [Authentication]
 *     summary: Login user
 *     description: |
 *       Authenticate user with loginInfo (email, username, or phone) and password.
 *
 *       Pendant le délai de grâce de 30 jours suivant une demande de suppression (voir DELETE
 *       /users/me), le compte reste actif : l'utilisateur peut se connecter normalement et
 *       `data.user.deletionRequestedAt` sera non-null, ce qui permet au frontend d'afficher un
 *       bouton pour annuler la demande via POST /users/me/cancel-deletion.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/UserLogin'
 *     responses:
 *       200:
 *         description: Login successful
 *       401:
 *         description: Unauthorized - invalid credentials
 */
router.post('/login', authController.login);

/**
 * @swagger
 * /api/v1/auth/forgot-password:
 *   post:
 *     tags: [Authentication]
 *     summary: Request password reset
 *     description: Send a password reset link to the user's email or phone
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/ForgotPassword'
 *     responses:
 *       200:
 *         description: Reset link sent to email/phone
 */
router.post('/forgot-password', authController.forgotPassword);

/**
 * @swagger
 * /api/v1/auth/verify-otp:
 *   post:
 *     summary: Verify OTP for password reset
 *     tags: [Authentication]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [loginInfo, otp]
 *             properties:
 *               loginInfo:
 *                 type: string
 *                 example: kagamaboubacar@gmail.com
 *                 description: Email, téléphone ou username
 *               otp:
 *                 type: string
 *                 example: "123456"
 *     responses:
 *       200:
 *         description: OTP verified successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 message:
 *                   type: string
 *                   example: Code verified successfully
 *       400:
 *         description: Code invalide ou expiré
 */
router.post('/verify-otp', authController.verifyOTP);

/**
 * @swagger
 * /api/v1/auth/reset-password:
 *   post:
 *     tags: [Authentication]
 *     summary: Reset user password
 *     description: Reset the password of a user using a valid OTP code
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - loginInfo
 *               - otp
 *               - password
 *             properties:
 *               loginInfo:
 *                 type: string
 *                 example: "kagamaboubacar@gmail.com"
 *                 description: Email, téléphone ou username
 *               otp:
 *                 type: string
 *                 example: "792604"
 *                 description: OTP code sent to user's email or phone
 *               password:
 *                 type: string
 *                 example: "NouveauMotDePasse123"
 *                 description: New password to set
 *     responses:
 *       200:
 *         description: Password successfully reset
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 message:
 *                   type: string
 *                   example: "Password reset successfully"
 *       400:
 *         description: Invalid request or OTP expired
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: false
 *                 error:
 *                   type: string
 *                   example: "Invalid or expired code"
 */
router.post('/reset-password', authController.resetPassword);


/**
 * @swagger
 * /api/v1/auth/verify-account:
 *   post:
 *     tags: [Authentication]
 *     summary: Verify user account
 *     description: Verify user account with verification token
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/VerifyAccount'
 *     responses:
 *       200:
 *         description: Account successfully verified
 *       400:
 *         description: Invalid verification token
 */
router.post('/verify-account', authController.verifyAccount);

/**
 * @swagger
 * /api/v1/auth/refresh-token:
 *   post:
 *     tags: [Authentication]
 *     summary: Refresh access token
 *     description: Get a new access token using a refresh token
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/RefreshToken'
 *     responses:
 *       200:
 *         description: New access token generated
 *       401:
 *         description: Invalid refresh token
 */
router.post('/refresh-token', authController.refreshToken);

/**
 * @swagger
 * /api/v1/auth/logout:
 *   post:
 *     tags: [Authentication]
 *     summary: Logout user
 *     description: Invalidate user session and tokens
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               refreshToken:
 *                 type: string
 *                 example: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
 *               sessionToken:
 *                 type: string
 *                 example: "abc123..."
 *     responses:
 *       200:
 *         description: User successfully logged out
 */
router.post('/logout', authController.logout);

/**
 * @swagger
 * /api/v1/auth/profile:
 *   get:
 *     tags: [Authentication]
 *     summary: Get user profile
 *     description: Get authenticated user's profile information
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: User profile retrieved successfully
 *       401:
 *         description: Unauthorized - missing or invalid token
 */
router.get('/profile', authMiddleware, authController.getProfile);

/**
 * @swagger
 * /api/v1/auth/change-password:
 *   post:
 *     tags: [Authentication]
 *     summary: Change password
 *     description: Change authenticated user's password
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/ChangePassword'
 *     responses:
 *       200:
 *         description: Password successfully changed
 *       401:
 *         description: Unauthorized
 *       400:
 *         description: Current password is incorrect
 */
router.post('/change-password', authMiddleware, authController.changePassword);

/**
 * @swagger
 * /api/v1/auth/sessions:
 *   get:
 *     tags: [Authentication]
 *     summary: Liste des appareils connectés
 *     description: Retourne l'appareil actuel (celui qui fait la requête) séparément de l'historique des autres sessions actives. Les sessions expirées sont nettoyées (supprimées et déconnectées) avant de construire la réponse — seules des sessions valides sont retournées.
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Liste retournée
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 data:
 *                   type: object
 *                   properties:
 *                     current:
 *                       type: object
 *                       nullable: true
 *                       description: Session de la requête en cours (null si le token a été émis avant l'ajout de ce suivi)
 *                     history:
 *                       type: array
 *                       items:
 *                         type: object
 *       401:
 *         description: Unauthorized
 */
router.get('/sessions', authMiddleware, authController.getSessions);

/**
 * @swagger
 * /api/v1/auth/sessions/{id}:
 *   delete:
 *     tags: [Authentication]
 *     summary: Déconnecter un appareil à distance
 *     description: Révoque immédiatement la session d'un autre appareil (effet immédiat, même si son access token n'a pas encore expiré). Pour déconnecter l'appareil courant, utiliser /auth/logout à la place.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: id de session retourné par GET /auth/sessions
 *     responses:
 *       200:
 *         description: Appareil déconnecté
 *       400:
 *         description: Tentative de révoquer l'appareil courant — utiliser /auth/logout
 *       401:
 *         description: Unauthorized
 *       404:
 *         description: Session introuvable ou n'appartenant pas à l'utilisateur
 */
router.delete('/sessions/:id', authMiddleware, authController.revokeSession);

/**
 * @swagger
 * /api/v1/auth/admin/sessions:
 *   get:
 *     tags: [Authentication]
 *     summary: "Admin : vue globale de toutes les sessions actives"
 *     description: Liste plate et paginée de toutes les sessions actives, tous utilisateurs confondus, avec les infos de base de l'utilisateur propriétaire de chaque session. Réservé à admin/plateform_manager.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: page
 *         schema:
 *           type: integer
 *           default: 1
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           default: 20
 *     responses:
 *       200:
 *         description: Liste paginée retournée
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Réservé à admin/plateform_manager
 */
router.get('/admin/sessions', authMiddleware, allowRoles('admin', 'plateform_manager'), authController.getAllSessions);

/**
 * @swagger
 * /api/v1/auth/users/{userId}/sessions:
 *   get:
 *     tags: [Authentication]
 *     summary: "Admin : liste des appareils connectés d'un utilisateur"
 *     description: Identique à GET /auth/sessions mais pour n'importe quel utilisateur. Réservé à admin/plateform_manager.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: userId
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Liste retournée (current sera toujours null — l'admin n'est pas connecté sur ces sessions)
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Réservé à admin/plateform_manager
 */
router.get('/users/:userId/sessions', authMiddleware, allowRoles('admin', 'plateform_manager'), authController.getUserSessions);

/**
 * @swagger
 * /api/v1/auth/users/{userId}/sessions/{id}:
 *   delete:
 *     tags: [Authentication]
 *     summary: "Admin : déconnecter à distance un appareil d'un utilisateur"
 *     description: Identique à DELETE /auth/sessions/{id} mais pour n'importe quel utilisateur. Réservé à admin/plateform_manager.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: userId
 *         required: true
 *         schema:
 *           type: string
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: id de session retourné par GET /auth/users/{userId}/sessions
 *     responses:
 *       200:
 *         description: Appareil déconnecté
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Réservé à admin/plateform_manager
 *       404:
 *         description: Session introuvable ou n'appartenant pas à cet utilisateur
 */
router.delete('/users/:userId/sessions/:id', authMiddleware, allowRoles('admin', 'plateform_manager'), authController.revokeUserSession);

/**
 * @swagger
 * /api/v1/auth/check-auth:
 *   get:
 *     tags: [Authentication]
 *     summary: Check authentication status
 *     description: Verify if user is authenticated
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: User is authenticated
 *       401:
 *         description: User is not authenticated
 */
router.get('/check-auth', authMiddleware, authController.checkAuth);

/**
 * @swagger
 * /api/v1/auth/children:
 *   post:
 *     tags: [Authentication]
 *     summary: Create a child account (parent only)
 *     description: Allows an authenticated learner to create a sub_account_learner. Requires a subscription plan with available child account slots.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [firstName, lastName, password]
 *             properties:
 *               firstName:
 *                 type: string
 *                 example: Awa
 *               lastName:
 *                 type: string
 *                 example: Diallo
 *               password:
 *                 type: string
 *                 example: motdepasse123
 *               email:
 *                 type: string
 *                 format: email
 *                 example: awa@example.com
 *               phone:
 *                 type: string
 *                 example: "+22670123456"
 *     responses:
 *       201:
 *         description: Child account created successfully
 *       403:
 *         description: Not a learner, no active subscription, subscription expired/inactive, or child account limit reached for the plan (maxSubAccounts)
 *       400:
 *         description: Email or phone already in use
 */
router.post('/children', authMiddleware, allowRoles('learner'), authController.addChildAccount);

/**
 * @swagger
 * /api/v1/auth/children/{childId}/reset-password:
 *   patch:
 *     tags: [Authentication]
 *     summary: Reset child account password (parent only)
 *     description: Allows an authenticated learner (parent) to reset the password of one of their child accounts.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: childId
 *         required: true
 *         schema:
 *           type: string
 *         description: ID of the child account
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [newPassword]
 *             properties:
 *               newPassword:
 *                 type: string
 *                 example: nouveaumotdepasse123
 *                 minLength: 6
 *     responses:
 *       200:
 *         description: Password reset successfully
 *       400:
 *         description: Password too short
 *       403:
 *         description: Not a learner account
 *       404:
 *         description: Child not found or does not belong to you
 */
router.patch('/children/:childId/reset-password', authMiddleware, allowRoles('learner'), authController.resetChildPassword);

module.exports = router;
