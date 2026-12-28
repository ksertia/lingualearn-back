const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { prisma } = require('../../config/prisma');
const { appConfig } = require('../../config/appConfig');
const { AppError } = require('../../middleware/errorHandler');
const {allowRoles, markSessionRevoked} = require('../../middleware/authMiddleware');
const { emailService } = require('../../utils/emailService');
const { logger } = require('../../utils/logger');
const { cacheGet, cacheSet, cacheDel, TTL } = require('../../utils/cache');
const { createNotification } = require('../notification/notification.service');
const { applyReferralCode, getOrCreateReferralCode } = require('../referral/referral.service');

// Recherche utilisateur par loginInfo (email / phone / username) — 1 requête
async function findUserByLoginInfo(loginInfo, select) {
    if (loginInfo.includes('@')) return prisma.user.findUnique({ where: { email: loginInfo }, select });
    if (/^\+?\d+$/.test(loginInfo)) return prisma.user.findFirst({ where: { phone: loginInfo }, select });
    return prisma.user.findUnique({ where: { username: loginInfo }, select });
}

const TERMS_DEFAULT_VERSION = '1.0';

// Version courante des CGU — configurable par l'admin via PATCH /admin/settings/terms_current_version,
// "1.0" par défaut tant qu'elle n'a jamais été définie.
async function getCurrentTermsVersion() {
    const setting = await prisma.appSetting.findUnique({ where: { key: 'terms_current_version' } });
    return setting?.value || TERMS_DEFAULT_VERSION;
}

class AuthService {
    // Version courante des CGU à afficher/faire accepter avant inscription
    async getTerms() {
        return { version: await getCurrentTermsVersion() };
    }

    // ============ INSCRIPTION (publique — learner, admin, teacher, platform_manager) ============
    async register(data) {
        const { email, phone, password, username, accountType, firstName, lastName, referralCode, termsVersion } = data;

        // sub_account_learner ne peut PAS s'inscrire via la route publique
        if (accountType === 'sub_account_learner') {
            throw new AppError(403, 'Child accounts must be created by the parent. Use POST /api/v1/auth/children');
        }

        const currentTermsVersion = await getCurrentTermsVersion();
        if (termsVersion !== currentTermsVersion) {
            throw new AppError(400, `Terms version mismatch. Current version is "${currentTermsVersion}".`, true, 'TERMS_VERSION_MISMATCH');
        }

        const ACCOUNT_TYPE_MAP = {
            admin: 'admin',
            learner: 'learner',
            teacher: 'teacher',
            plateform_manager: 'plateform_manager',
        };
        const finalAccountType = ACCOUNT_TYPE_MAP[accountType];
        if (!finalAccountType) {
            throw new AppError(400, 'Invalid account type');
        }

        if (!email && !phone) {
            throw new AppError(400, 'Either email or phone must be provided');
        }

        if (email) {
            const existingEmail = await prisma.user.findUnique({ where: { email } });
            if (existingEmail) throw new AppError(400, 'A user already exists with this email');
        }

        if (phone) {
            const existingPhone = await prisma.user.findFirst({ where: { phone } });
            if (existingPhone) throw new AppError(400, 'A user already exists with this phone number');
        }

        const passwordHash = await bcrypt.hash(password, 12);

        // Créer le user + trial dans une transaction atomique
        // La génération du username est dans la transaction pour éviter les race conditions
        const user = await prisma.$transaction(async (tx) => {
            let finalUsername = username ?? null;

            if (finalAccountType === 'learner') {
                const now = new Date();
                const day   = String(now.getDate()).padStart(2, '0');
                const month = String(now.getMonth() + 1).padStart(2, '0');
                const year  = now.getFullYear();
                const baseUsername = `EDU-${day}${month}${year}`;
                let uniqueUsername = baseUsername;
                let suffix = 1;
                while (await tx.user.findUnique({ where: { username: uniqueUsername } })) {
                    uniqueUsername = `${baseUsername}-${suffix}`;
                    suffix++;
                }
                finalUsername = uniqueUsername;
            } else if (finalUsername) {
                const existing = await tx.user.findUnique({ where: { username: finalUsername } });
                if (existing) throw new AppError(400, 'Username already taken');
            }

            const created = await tx.user.create({
                data: {
                    email,
                    phone,
                    username: finalUsername,
                    passwordHash,
                    accountType: finalAccountType,
                    termsAcceptedVersion: termsVersion,
                    termsAcceptedAt: new Date(),
                    profile: { create: { firstName, lastName } }
                },
                include: { profile: true }
            });

            if (finalAccountType === 'learner') {
                await this._createTrialSubscription(created.id, tx);
            }

            return created;
        });

        let trialDays = 14;
        if (finalAccountType === 'learner') {
            try {
                const setting = await prisma.appSetting.findUnique({ where: { key: 'trial_duration_days' } });
                if (setting) trialDays = parseInt(setting.value, 10);
            } catch (_) {}

            // Générer le code de parrainage du nouvel utilisateur
            getOrCreateReferralCode(user.id).catch(() => {});

            // Appliquer le code de parrainage si fourni
            if (referralCode) {
                applyReferralCode(user.id, referralCode.toUpperCase().trim()).catch(() => {});
            }

            // Email de bienvenue
            if (email && user.username) {
                await emailService.sendWelcomeLearnerEmail(email, user.username, trialDays);
            }

            // Notification in-app de bienvenue (non bloquante)
            createNotification({
                userId: user.id,
                notificationType: 'welcome',
                title: 'Bienvenue sur Tibi !',
                message: `Votre essai gratuit de ${trialDays} jours commence maintenant. Bonne découverte !`,
                actionUrl: '/home',
            }).catch(() => {});
        }

        return {
            success: true,
            message: 'User registered successfully',
            username: user.username,
            email: user.email
        };
    }

    // ============ CRÉATION COMPTE ENFANT (réservée au parent connecté) ============
    async addChildAccount(parentId, data) {
        const { password, firstName, lastName, phone, email } = data;

        // Vérifier que le parent existe et est un learner
        const parent = await prisma.user.findUnique({
            where: { id: parentId },
            select: { id: true, accountType: true, phone: true, email: true, profile: { select: { firstName: true, lastName: true } } }
        });

        if (!parent || parent.accountType !== 'learner') {
            throw new AppError(403, 'Only learner accounts can create child accounts');
        }

        // Vérifier l'abonnement actif du parent et le nombre de slots enfants restants
        const subscription = await prisma.subscription.findUnique({
            where: { userId: parentId },
            include: { plan: { select: { maxSubAccounts: true, planName: true } } }
        });

        if (!subscription) {
            throw new AppError(403, 'No active subscription. Subscribe to a plan before creating a child account.');
        }
        if (subscription.status !== 'active') {
            throw new AppError(403, 'Your subscription is inactive or canceled.');
        }
        if (new Date() > new Date(subscription.currentPeriodEnd)) {
            throw new AppError(403, 'Your subscription has expired. Renew it to create a child account.');
        }

        const maxSubAccounts = subscription.plan.maxSubAccounts ?? 0;
        const existingChildrenCount = await prisma.user.count({
            where: { parentId, accountType: 'sub_account_learner' }
        });
        if (existingChildrenCount >= maxSubAccounts) {
            throw new AppError(403, `Child account limit reached for your plan "${subscription.plan.planName}" (${maxSubAccounts} max). Upgrade your plan to add more.`);
        }

        // Vérifier unicité email/phone si fournis
        if (email) {
            const existingEmail = await prisma.user.findUnique({ where: { email } });
            if (existingEmail) throw new AppError(400, 'A user already exists with this email');
        }

        if (phone) {
            const existingPhone = await prisma.user.findFirst({ where: { phone } });
            if (existingPhone) throw new AppError(400, 'A user already exists with this phone number');
        }

        // Génération du username : PRENOM-EDU-001, PRENOM-EDU-002...
        const firstNameClean = firstName
            .toUpperCase()
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')  // retire les accents
            .replace(/[^A-Z]/g, '');           // garde uniquement les lettres
        const baseUsername = `${firstNameClean}-EDU`;
        const existingSiblings = await prisma.user.count({
            where: { parentId, accountType: 'sub_account_learner' }
        });
        let orderNum = existingSiblings + 1;
        let uniqueUsername = `${baseUsername}-${String(orderNum).padStart(3, '0')}`;
        while (await prisma.user.findUnique({ where: { username: uniqueUsername } })) {
            orderNum++;
            uniqueUsername = `${baseUsername}-${String(orderNum).padStart(3, '0')}`;
        }

        const passwordHash = await bcrypt.hash(password, 12);

        const child = await prisma.user.create({
            data: {
                email: email ?? null,
                phone: phone ?? null,
                username: uniqueUsername,
                passwordHash,
                accountType: 'sub_account_learner',
                parentId,
                createdBy: parentId,
                isVerified: true,
                profile: { create: { firstName, lastName } }
            },
            include: { profile: true }
        });

        // Email de bienvenue à l'enfant (si il a un email)
        if (email) {
            await emailService.sendWelcomeChildEmail(email, uniqueUsername);
        }

        // Email de notification au parent avec les infos du sous-compte
        if (parent.email) {
            const parentName = parent.profile?.firstName || 'Parent';
            await emailService.sendParentChildCreatedEmail(
                parent.email,
                parentName,
                uniqueUsername,
                password,
                firstName
            );
        }

        // Notifications in-app (non bloquantes)
        createNotification({
            userId: child.id,
            notificationType: 'welcome',
            title: 'Bienvenue sur Tibi !',
            message: `Ton compte a été créé. Bonne découverte !`,
            actionUrl: '/home',
        }).catch(() => {});

        createNotification({
            userId: parentId,
            notificationType: 'child_account_created',
            title: 'Compte enfant créé',
            message: `Le compte de ${firstName} (${uniqueUsername}) a été créé avec succès.`,
            actionUrl: '/family',
        }).catch(() => {});

        return {
            success: true,
            message: 'Child account created successfully',
            username: uniqueUsername,
            childId: child.id,
            email: child.email ?? null
        };
    }


    // ============ RÉINITIALISATION MOT DE PASSE ENFANT (par le parent) ============
    async resetChildPassword(parentId, childId, newPassword) {
        // Vérifier que l'enfant appartient bien à ce parent
        const child = await prisma.user.findFirst({
            where: { id: childId, parentId, accountType: 'sub_account_learner' },
            select: { id: true, username: true, email: true }
        });

        if (!child) {
            throw new AppError(404, 'Child account not found or does not belong to you');
        }

        // Récupérer les infos du parent
        const parent = await prisma.user.findUnique({
            where: { id: parentId },
            select: { email: true, profile: { select: { firstName: true } } }
        });

        const passwordHash = await bcrypt.hash(newPassword, 12);

        await prisma.user.update({
            where: { id: childId },
            data: { passwordHash }
        });

        // Invalider toutes les sessions actives de l'enfant
        await prisma.session.deleteMany({ where: { userId: childId } });
        await prisma.refreshToken.deleteMany({ where: { userId: childId } });

        // Email de notification au parent avec le nouveau mot de passe
        if (parent?.email) {
            const parentName = parent.profile?.firstName || 'Parent';
            await emailService.sendParentChildPasswordChangedEmail(
                parent.email,
                parentName,
                child.username,
                newPassword
            );
        }

        return {
            success: true,
            message: `Password for ${child.username} has been reset successfully`
        };
    }

    // ============ CONNEXION ============
    async login(data, req) {
        const { loginInfo, password } = data;

        // Rate limiting login via Redis (5 tentatives / 15 min par loginInfo)
        const rateLimitKey = `auth:login:attempts:${loginInfo}`;
        const attempts = await cacheGet(rateLimitKey) || 0;
        if (attempts >= 5) throw new AppError(429, 'Too many login attempts. Try again in 15 minutes.');

        const userSelect = {
            id: true, email: true, phone: true, username: true, passwordHash: true,
            accountType: true, parentId: true, isVerified: true, isActive: true,
            deletionRequestedAt: true,
            firstLogin: true, lastLogin: true,
            languageProgress: { select: { status: true, overallProgress: true, startedAt: true, completedAt: true, lastAccessedAt: true, language: { select: { id: true, name: true, code: true, flagUrl: true } } }, orderBy: { lastAccessedAt: 'desc' } },
            levelProgress: { select: { status: true, progressPercentage: true, startedAt: true, completedAt: true, lastAccessedAt: true, level: { select: { id: true, name: true, code: true, index: true, languageId: true } } }, orderBy: { lastAccessedAt: 'desc' } }
        };

        const user = await findUserByLoginInfo(loginInfo, userSelect);

        if (!user) {
            await Promise.all([
                cacheSet(rateLimitKey, attempts + 1, 15 * 60),
                this.logLoginAttempt(loginInfo, null, false)
            ]);
            throw new AppError(401, 'Invalid credentials');
        }

        if (!user.isActive) {
            this.logLoginAttempt(loginInfo, user.id, false).catch(() => {});
            throw new AppError(401, 'Your account is not active');
        }

        if (!user.isVerified) {
            this.logLoginAttempt(loginInfo, user.id, false).catch(() => {});
            throw new AppError(401, 'Your account is not verified. Please check your email for the activation code.');
        }

        const isPasswordValid = await bcrypt.compare(password, user.passwordHash);
        if (!isPasswordValid) {
            await Promise.all([
                cacheSet(rateLimitKey, attempts + 1, 15 * 60),
                this.logLoginAttempt(loginInfo, user.id, false)
            ]);
            throw new AppError(401, 'Invalid credentials');
        }

        // La session doit exister avant de générer les tokens, pour que l'access
        // token porte son sessionId (permet d'identifier "l'appareil actuel").
        const firstLogin = user.firstLogin;
        const { sessionId } = await this.createSession(user.id, req, data.device);

        const [tokens] = await Promise.all([
            this.generateTokens(user.id, user.accountType, sessionId),
            cacheDel(rateLimitKey),
            prisma.user.update({ where: { id: user.id }, data: { firstLogin: false, lastLogin: new Date(), lastActive: new Date() } }),
            this.logLoginAttempt(loginInfo, user.id, true),
            // Invalider le cache profil utilisateur
            cacheDel(`user:${user.id}:current`, `user:${user.id}:base`),
        ]);

        const { passwordHash, ...userWithoutPassword } = user;

        // Un seul niveau par langue : le plus récemment accédé (accès libre —
        // aucun blocage), puis le plus bas index en cas d'égalité/absence de date.
        const bestLevelByLang = new Map();
        for (const lp of (userWithoutPassword.levelProgress || [])) {
            const langId = lp.level?.languageId;
            if (!langId) continue;
            const existing = bestLevelByLang.get(langId);
            if (!existing) { bestLevelByLang.set(langId, lp); continue; }
            const newDate = lp.lastAccessedAt ? new Date(lp.lastAccessedAt).getTime() : 0;
            const exDate  = existing.lastAccessedAt ? new Date(existing.lastAccessedAt).getTime() : 0;
            if (newDate > exDate || (newDate === exDate && (lp.level?.index ?? 99) < (existing.level?.index ?? 99))) {
                bestLevelByLang.set(langId, lp);
            }
        }
        const deriveState = require('../progress/progress.service').deriveState;
        const filteredLevelProgress = [...bestLevelByLang.values()].map(({ status, ...lp }) => ({ ...lp, state: deriveState(lp) }));
        const languageProgress = (userWithoutPassword.languageProgress || []).map(({ status, ...langProg }) => ({
            ...langProg,
            state: deriveState({ progressPercentage: langProg.overallProgress, startedAt: langProg.startedAt, completedAt: langProg.completedAt })
        }));

        return {
            user: { ...userWithoutPassword, languageProgress, levelProgress: filteredLevelProgress, firstLogin },
            tokens
        };
    }

    // ============ MOT DE PASSE OUBLIÉ ============
    async forgotPassword(loginInfo) {
        // Rate limiting via Redis — évite la requête DB inutile
        const rateLimitKey = `auth:otp:${loginInfo}`;
        const otpCount = await cacheGet(rateLimitKey) || 0;
        if (otpCount >= 3) throw new AppError(429, 'Too many reset requests. Try again later.');

        const user = await findUserByLoginInfo(loginInfo, { id: true, email: true, phone: true });

        // Réponse générique (sécurité — ne pas révéler si le compte existe)
        if (!user) return { success: true, message: 'If an account exists, a code has been sent' };

        const OTP_EXPIRATION_MINUTES = 5;
        const otp = Math.floor(100000 + Math.random() * 900000).toString();
        const expiresAt = new Date(Date.now() + OTP_EXPIRATION_MINUTES * 60 * 1000);

        // Stocker l'OTP haché dans Redis (évite une requête DB à chaque vérification)
        // Format : { hash, expiresAt, attempts }
        const codeHash = await bcrypt.hash(otp, 10);
        await cacheSet(`auth:otp:code:${user.id}`, { hash: codeHash, expiresAt: expiresAt.getTime(), attempts: 0 }, OTP_EXPIRATION_MINUTES * 60);

        // Incrémenter le compteur rate limit
        await cacheSet(rateLimitKey, otpCount + 1, 60 * 60);

        // Supprimer anciens codes DB + créer le nouveau — en parallèle
        await Promise.all([
            prisma.verificationCode.deleteMany({ where: { userId: user.id, type: 'RESET_PASSWORD', isUsed: false } }),
            prisma.verificationCode.create({
                data: {
                    user: { connect: { id: user.id } },
                    contactType: user.email ? 'EMAIL' : 'PHONE',
                    contactValue: user.email || user.phone,
                    codeHash,
                    type: 'RESET_PASSWORD',
                    expiresAt
                }
            }),
            user.email ? emailService.sendPasswordResetOTP(user.email, otp) : Promise.resolve()
        ]);

        return { success: true, message: 'If an account exists, a code has been sent' };
    }


    // ============ Verify code  ============
    async verifyCode(loginInfo, inputOTP) {
        const user = await findUserByLoginInfo(loginInfo, { id: true });
        if (!user) throw new AppError(400, 'Invalid or expired code');

        // Vérifier depuis Redis d'abord (0 requête DB si présent)
        const cached = await cacheGet(`auth:otp:code:${user.id}`);
        if (cached) {
            if (Date.now() > cached.expiresAt) throw new AppError(400, 'Code expired');
            if (cached.attempts >= 5) throw new AppError(429, 'Too many attempts');

            const valid = await bcrypt.compare(inputOTP, cached.hash);
            if (!valid) {
                await cacheSet(`auth:otp:code:${user.id}`, { ...cached, attempts: cached.attempts + 1 }, Math.ceil((cached.expiresAt - Date.now()) / 1000));
                throw new AppError(400, 'Invalid code');
            }
            return { success: true, message: 'Code verified successfully' };
        }

        // Fallback DB si Redis n'a pas le code
        const record = await prisma.verificationCode.findFirst({ where: { userId: user.id, type: 'RESET_PASSWORD', isUsed: false }, orderBy: { createdAt: 'desc' } });
        if (!record) throw new AppError(400, 'Invalid or expired code');
        if (record.expiresAt < new Date()) throw new AppError(400, 'Code expired');
        if (record.attempts >= 5) throw new AppError(429, 'Too many attempts');

        const valid = await bcrypt.compare(inputOTP, record.codeHash);
        if (!valid) {
            await prisma.verificationCode.update({ where: { id: record.id }, data: { attempts: { increment: 1 } } });
            throw new AppError(400, 'Invalid code');
        }

        return { success: true, message: 'Code verified successfully' };
    }


    async resetPassword(loginInfo, otp, password) {
        const user = await findUserByLoginInfo(loginInfo, { id: true, email: true });
        if (!user) throw new AppError(400, 'Invalid request');

        // Vérifier OTP depuis Redis
        const cached = await cacheGet(`auth:otp:code:${user.id}`);
        let valid = false;

        if (cached) {
            if (Date.now() > cached.expiresAt) throw new AppError(400, 'Code expired');
            valid = await bcrypt.compare(otp, cached.hash);
        } else {
            // Fallback DB
            const record = await prisma.verificationCode.findFirst({ where: { userId: user.id, type: 'RESET_PASSWORD', isUsed: false }, orderBy: { createdAt: 'desc' } });
            if (!record || record.expiresAt < new Date()) throw new AppError(400, 'Invalid or expired code');
            valid = await bcrypt.compare(otp, record.codeHash);
            if (valid) await prisma.verificationCode.update({ where: { id: record.id }, data: { isUsed: true } });
        }

        if (!valid) throw new AppError(400, 'Invalid code');

        const passwordHash = await bcrypt.hash(password, 12);

        // Toutes les opérations en parallèle
        await Promise.all([
            prisma.user.update({ where: { id: user.id }, data: { passwordHash } }),
            prisma.session.deleteMany({ where: { userId: user.id } }),
            prisma.refreshToken.deleteMany({ where: { userId: user.id } }),
            cacheDel(`auth:otp:code:${user.id}`, `auth:otp:${loginInfo}`, `user:${user.id}:current`, `user:${user.id}:base`),
            user.email ? emailService.sendPasswordChangedEmail(user.email) : Promise.resolve()
        ]);

        return { success: true, message: 'Password reset successfully' };
    }


    // ============ VERIFY EMAIL/PHONE ============
    async verifyAccount(token) {
        const verification = await prisma.verificationCode.findFirst({
            where: {
                code: token,
                type: 'registration',
                isUsed: false,
                expiresAt: { gt: new Date() },
            },
            include: { user: true },
        });

        if (!verification) {
            throw new AppError(400, 'Invalid or expired verification token');
        }

        // Marquer l'utilisateur comme vérifié
        await prisma.user.update({
            where: { id: verification.userId },
            data: { isVerified: true },
        });

        // Marquer le code comme utilisé
        await prisma.verificationCode.update({
            where: { id: verification.id },
            data: { isUsed: true },
        });

        return { success: true, message: 'Account verified successfully' };
    }

    // ============ CHANGE PASSWORD ============
    async changePassword(userId, data) {
        const { currentPassword, newPassword } = data;

        const user = await prisma.user.findUnique({ where: { id: userId }, select: { passwordHash: true, email: true } });
        if (!user) throw new AppError(404, 'User not found');

        const isPasswordValid = await bcrypt.compare(currentPassword, user.passwordHash);
        if (!isPasswordValid) throw new AppError(400, 'Current password is incorrect');

        const newPasswordHash = await bcrypt.hash(newPassword, 12);

        // Tout en parallèle
        await Promise.all([
            prisma.user.update({ where: { id: userId }, data: { passwordHash: newPasswordHash } }),
            prisma.session.deleteMany({ where: { userId } }),
            prisma.refreshToken.deleteMany({ where: { userId } }),
            cacheDel(`user:${userId}:current`, `user:${userId}:base`),
            user.email ? emailService.sendPasswordChangedEmail(user.email) : Promise.resolve()
        ]);

        return { success: true, message: 'Password changed successfully' };
    }

    // ============ LOGOUT ============
    async logout(userId, refreshToken, sessionToken) {
        // Supprimer le refresh token si fourni
        if (refreshToken) {
            await prisma.refreshToken.deleteMany({ where: { token: refreshToken } });
        }

        // Supprimer la session si fournie
        if (sessionToken) {
            await prisma.session.deleteMany({ where: { sessionToken } });
        }

        return { success: true, message: 'Logged out successfully' };
    }

    // ============ REFRESH TOKEN ============
    async refreshToken(refreshToken) {
        // 1. Vérifier la signature JWT — erreurs JWT catchées séparément
        let decoded;
        try {
            decoded = jwt.verify(refreshToken, appConfig.refreshTokenSecret);
        } catch (err) {
            throw new AppError(401, 'Invalid refresh token');
        }

        if (decoded.tokenType !== 'refresh') {
            throw new AppError(401, 'Invalid refresh token');
        }

        // 2. Vérifier que le token existe en DB
        const storedToken = await prisma.refreshToken.findFirst({
            where: { token: refreshToken },
            include: { user: { select: { id: true, accountType: true, isActive: true } } },
        });

        if (!storedToken) throw new AppError(401, 'Invalid refresh token');
        if (storedToken.expiresAt < new Date()) throw new AppError(401, 'Refresh token expired');
        if (!storedToken.user?.isActive) throw new AppError(401, 'Account disabled');

        // 3. Rotation : supprimer l'ancien puis générer les nouveaux (en conservant le lien de session)
        await prisma.refreshToken.delete({ where: { id: storedToken.id } });
        if (storedToken.sessionId) {
            await prisma.session.update({
                where: { id: storedToken.sessionId },
                data: { lastActivity: new Date() },
            }).catch(() => {}); // la session a pu être supprimée (logout ailleurs) — ne bloque pas le refresh
        }
        return this.generateTokens(storedToken.userId, storedToken.user.accountType, storedToken.sessionId);
    }

    // Supprime (+ révoque dans Redis) les sessions expirées correspondant à `where`,
    // pour ne jamais laisser trainer un appareil "fantôme" dans une liste.
    async _cleanupExpiredSessions(where) {
        const expired = await prisma.session.findMany({
            where: { ...where, expiresAt: { lt: new Date() } },
            select: { id: true },
        });

        if (expired.length === 0) return;

        const expiredIds = expired.map(s => s.id);
        await prisma.$transaction([
            prisma.refreshToken.deleteMany({ where: { sessionId: { in: expiredIds } } }),
            prisma.session.deleteMany({ where: { id: { in: expiredIds } } }),
        ]);
        await Promise.all(expiredIds.map(id => markSessionRevoked(id)));
    }

    // Liste des appareils/sessions de l'utilisateur — l'actuel distingué du reste de
    // l'historique. Les sessions expirées sont nettoyées (supprimées + révoquées) à chaque
    // appel plutôt que simplement masquées, pour ne jamais afficher un appareil "fantôme".
    async getSessions(userId, currentSessionId) {
        await this._cleanupExpiredSessions({ userId });

        const sessions = await prisma.session.findMany({
            where: { userId },
            orderBy: { lastActivity: 'desc' },
            select: {
                id: true,
                deviceInfo: true,
                ipAddress: true,
                lastActivity: true,
                expiresAt: true,
                createdAt: true,
            },
        });

        const formatted = sessions.map(s => ({
            id: s.id,
            isCurrent: s.id === currentSessionId,
            device: s.deviceInfo || null,
            ipAddress: s.ipAddress,
            lastActivity: s.lastActivity,
            createdAt: s.createdAt,
            expiresAt: s.expiresAt,
        }));

        // Un même appareil (deviceId, ou à défaut userAgent) reconnecté plusieurs fois
        // crée plusieurs Session — on n'en garde qu'une par appareil : la session
        // courante si elle en fait partie, sinon la plus récemment active.
        const deviceKey = (s) => s.device?.deviceId || s.device?.userAgent || `no-device:${s.id}`;
        const byDevice = new Map();
        for (const s of formatted) {
            const key = deviceKey(s);
            const existing = byDevice.get(key);
            if (!existing || s.isCurrent || (!existing.isCurrent && s.lastActivity > existing.lastActivity)) {
                byDevice.set(key, s);
            }
        }
        const deduped = [...byDevice.values()].sort((a, b) => b.lastActivity - a.lastActivity);

        return {
            current: deduped.find(s => s.isCurrent) || null,
            history: deduped.filter(s => !s.isCurrent),
        };
    }

    // Admin : liste plate et paginée de toutes les sessions actives, tous utilisateurs
    // confondus, avec les infos de base de l'utilisateur propriétaire. Pas de notion de
    // "current"/"history" ici — c'est une vue globale, pas "mes appareils".
    async getAllSessions({ page = 1, limit = 20 } = {}) {
        await this._cleanupExpiredSessions({});

        const take = parseInt(limit);
        const skip = (parseInt(page) - 1) * take;

        const [sessions, total] = await prisma.$transaction([
            prisma.session.findMany({
                orderBy: { lastActivity: 'desc' },
                skip,
                take,
                select: {
                    id: true,
                    deviceInfo: true,
                    ipAddress: true,
                    lastActivity: true,
                    expiresAt: true,
                    createdAt: true,
                    user: {
                        select: {
                            id: true, email: true, phone: true, username: true, accountType: true,
                            profile: { select: { firstName: true, lastName: true } },
                        },
                    },
                },
            }),
            prisma.session.count(),
        ]);

        return {
            sessions: sessions.map(s => ({
                id: s.id,
                device: s.deviceInfo || null,
                ipAddress: s.ipAddress,
                lastActivity: s.lastActivity,
                createdAt: s.createdAt,
                expiresAt: s.expiresAt,
                user: s.user,
            })),
            pagination: { page: parseInt(page), limit: take, total, pages: Math.ceil(total / take) },
        };
    }

    // Déconnexion à distance d'un appareil (ex: bouton "déconnecter" sur une entrée de
    // l'historique des sessions). Refuse de révoquer l'appareil courant — pour ça il existe
    // déjà /auth/logout, qui a en plus l'avantage de connaître le refreshToken à supprimer.
    async revokeSession(userId, targetSessionId, currentSessionId) {
        if (targetSessionId === currentSessionId) {
            throw new AppError(400, 'Use /auth/logout to disconnect your current device');
        }

        const session = await prisma.session.findUnique({ where: { id: targetSessionId }, select: { id: true, userId: true } });
        if (!session || session.userId !== userId) {
            throw new AppError(404, 'Session not found');
        }

        await prisma.$transaction([
            prisma.refreshToken.deleteMany({ where: { sessionId: targetSessionId } }),
            prisma.session.delete({ where: { id: targetSessionId } }),
        ]);

        // Effet immédiat même si l'access token de cet appareil n'a pas encore expiré
        await markSessionRevoked(targetSessionId);

        return { success: true, message: 'Device disconnected' };
    }

    // ============ MÉTHODES HELPER ============

    // Générer les tokens JWT (sessionId optionnel, pour relier l'access token à une Session précise)
    async generateTokens(userId, accountType, sessionId) {
        // Access Token
        const accessToken = jwt.sign(
            {
                userId,
                accountType,
                tokenType: 'access',
                ...(sessionId ? { sessionId } : {}),
            },
            appConfig.jwtSecret,
            { expiresIn: appConfig.tokens.accessTokenExpiry },
        );

        // Refresh Token
        const refreshToken = jwt.sign(
            {
                userId,
                tokenType: 'refresh',
            },
            appConfig.refreshTokenSecret,
            { expiresIn: appConfig.tokens.refreshTokenExpiry },
        );

        // Stocker le refresh token en base (lié à la session pour garder le lien après rotation)
        await prisma.refreshToken.create({
            data: {
                token: refreshToken,
                userId,
                sessionId: sessionId || null,
                expiresAt: new Date(Date.now() + appConfig.tokens.refreshTokenExpiry * 1000),
            },
        });

        return {
            accessToken,
            refreshToken,
            expiresIn: appConfig.tokens.accessTokenExpiry,
        };
    }

    // Créer une session utilisateur
    async createSession(userId, req, device) {
        const sessionToken = crypto.randomBytes(64).toString('hex');

        const deviceInfo = req
            ? {
                  userAgent: req.get('User-Agent'),
                  ip: req.ip,
                  ...(device ? {
                      deviceId: device.deviceId,
                      deviceName: device.deviceName,
                      platform: device.platform,
                  } : {}),
              }
            : null;

        const session = await prisma.session.create({
            data: {
                sessionToken,
                userId,
                deviceInfo,
                ipAddress: req ? req.ip : null,
                expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000), // 30 jours
            },
        });

        return { sessionToken, sessionId: session.id };
    }

    // Créer un code de vérification
    async createVerificationCode(userId, contactType, contactValue, type, code) {
        const codeHash = await bcrypt.hash(code, 10);
        
        await prisma.verificationCode.create({
            data: {
                user: {
                    connect: { id: userId }
                },
                contactType,
                contactValue,
                codeHash,
                type,
                expiresAt: new Date(Date.now() + appConfig.tokens.verificationTokenExpiry * 1000),
            },
        });
    }

    // Créer un abonnement trial pour un nouveau learner
    async _createTrialSubscription(userId, tx) {
        // Lectures hors transaction (lecture seule, pas besoin d'atomicité)
        const trialPlan = await prisma.subscriptionPlan.findUnique({ where: { planCode: 'TRIAL' } });
        if (!trialPlan) throw new AppError(500, 'Plan TRIAL introuvable. Contactez un administrateur.');

        // Lecture du setting avec fallback si la table n'existe pas encore sur ce serveur
        let trialDays = 14;
        try {
            const setting = await prisma.appSetting.findUnique({ where: { key: 'trial_duration_days' } });
            if (setting) trialDays = parseInt(setting.value, 10);
        } catch (_) {
            // table app_settings absente — on garde 14 jours par défaut
        }

        const now = new Date();
        const periodEnd = new Date(now);
        periodEnd.setDate(periodEnd.getDate() + trialDays);

        // Écritures dans la transaction
        const db = tx ?? prisma;

        const subscription = await db.subscription.create({
            data: {
                userId,
                planId: trialPlan.id,
                status: 'active',
                billingCycle: 'trial',
                currentPeriodStart: now,
                currentPeriodEnd: periodEnd,
            },
        });

        await db.user.update({
            where: { id: userId },
            data: {
                subscriptionId: subscription.id,
                subscriptionEndsAt: periodEnd,
            },
        });
    }

    // Logger les tentatives de connexion
    async logLoginAttempt(identifier, userId, success) {
        await prisma.loginAttempt.create({
            data: {
                email: identifier && identifier.includes('@') ? identifier : null,
                phone: identifier && !identifier.includes('@') ? identifier : null,
                success,
                userId,
            },
        });
    }
}

const authService = new AuthService();
module.exports = { authService };
