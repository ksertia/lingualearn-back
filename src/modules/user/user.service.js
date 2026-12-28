const { prisma, serializeBigInt } = require('../../config/prisma');
const { AppError } = require('../../middleware/errorHandler');
const { cacheWrap, cacheDel, cacheGet, cacheSet, TTL } = require('../../utils/cache');
const { deriveState } = require('../progress/progress.service');

// Sélecteurs réutilisables
const PROFILE_SELECT = { id: true, firstName: true, lastName: true, displayName: true, avatarUrl: true, timezone: true, preferredLanguage: true, birthDate: true };
const STATS_SELECT   = { totalXp: true, totalCoins: true, currentStreak: true, longestStreak: true, totalStudyMinutes: true, totalExercisesCompleted: true, totalLessonsCompleted: true, totalStepsCompleted: true, totalLevelsCompleted: true, totalCertificatesEarned: true, totalBadgesEarned: true, accuracyRate: true };
const SUB_SELECT     = { id: true, status: true, billingCycle: true, currentPeriodStart: true, currentPeriodEnd: true, cancelAtPeriodEnd: true, plan: { select: { planCode: true, planName: true, priceMonthly: true, priceYearly: true, currency: true } } };
const USER_BASE      = { id: true, email: true, phone: true, username: true, accountType: true, parentId: true, isVerified: true, isActive: true, firstLogin: true, lastLogin: true, lastActive: true, createdAt: true, subscriptionEndsAt: true };

class UserService {

    // ─── LISTE UTILISATEURS ────────────────────────────────────────────────────
    async getAllUsers(filters = {}) {
        const { page = 1, limit = 20, userType, isActive, isVerified, firstLogin, search, sortBy = 'createdAt', sortOrder = 'desc' } = filters;
        const skip = (parseInt(page) - 1) * parseInt(limit);
        const take = parseInt(limit);
        const where = this._buildUserFilters({ userType, isActive, isVerified, firstLogin, search });

        const [users, total] = await prisma.$transaction([
            prisma.user.findMany({
                where,
                select: { ...USER_BASE, profile: { select: { id: true, firstName: true, lastName: true, displayName: true, avatarUrl: true } } },
                skip, take,
                orderBy: { [sortBy]: sortOrder }
            }),
            prisma.user.count({ where })
        ]);

        return { users, pagination: { page: parseInt(page), limit: take, total, pages: Math.ceil(total / take) } };
    }

    async getUsersByProfileFilters(filters = {}) {
        const { page = 1, limit = 20, accountType, isActive, isVerified, firstLogin, firstName, lastName, displayName, preferredLanguage, timezone, search } = filters;
        const take = Number(limit);
        const skip = (Number(page) - 1) * take;
        const where = this._buildProfileFilters({ accountType, isActive, isVerified, firstLogin, firstName, lastName, displayName, preferredLanguage, timezone, search });

        const [users, total] = await Promise.all([
            prisma.user.findMany({ where, skip, take, orderBy: { createdAt: 'desc' }, select: { ...USER_BASE, profile: { select: PROFILE_SELECT } } }),
            prisma.user.count({ where })
        ]);

        return { users, pagination: { page: Number(page), limit: take, total, pages: Math.ceil(total / take) } };
    }

    // ─── DÉTAIL UTILISATEUR ────────────────────────────────────────────────────
    async getUserById(id) {
        return cacheWrap(`user:${id}:base`, async () => {
            const user = await prisma.user.findUnique({
                where: { id },
                select: { ...USER_BASE, profile: { select: PROFILE_SELECT }, stats: { select: STATS_SELECT } }
            });
            if (!user) throw new AppError(404, 'User not found');
            return serializeBigInt(user);
        }, TTL.SHORT);
    }

    async getUserDetailsById(userId) {
        return cacheWrap(`user:${userId}:details`, async () => {
            const user = await prisma.user.findUnique({
                where: { id: userId },
                select: { ...USER_BASE, profile: { select: PROFILE_SELECT }, stats: { select: STATS_SELECT }, subscription: { select: SUB_SELECT } }
            });
            if (!user) throw new AppError(404, 'User not found');

            // Progressions langues + toutes progressions en parallèle (1 requête chacune)
            const [rawLangProgressList, levelProgress, themeProgress, subThemeProgress] = await Promise.all([
                prisma.userLanguageProgress.findMany({
                    where: { userId },
                    include: { language: { select: { id: true, code: true, name: true, description: true, isActive: true } } },
                    orderBy: [{ lastAccessedAt: 'desc' }, { startedAt: 'desc' }]
                }),
                prisma.userLevelProgress.findMany({ where: { userId }, select: { levelId: true, progressPercentage: true, startedAt: true, completedAt: true, lastAccessedAt: true } }),
                prisma.userThemeProgress.findMany({ where: { userId }, select: { themeId: true, progressPercentage: true } }),
                prisma.userSubThemeProgress.findMany({ where: { userId }, select: { subThemeId: true, progressPercentage: true, evaluationScore: true } }),
            ]);

            // Retire le champ status legacy (jamais mis à jour depuis la suppression du blocage) et expose un state dérivé
            const langProgressList = rawLangProgressList.map(({ status, ...lp }) => ({ ...lp, state: deriveState({ progressPercentage: lp.overallProgress, startedAt: lp.startedAt, completedAt: lp.completedAt }) }));

            // Maps pour accès O(1)
            const levelMap    = new Map(levelProgress.map(p => [p.levelId, p]));
            const themeMap    = new Map(themeProgress.map(p => [p.themeId, p]));
            const subThemeMap = new Map(subThemeProgress.map(p => [p.subThemeId, p]));

            return serializeBigInt({
                user,
                langProgressList,
                progressMaps: { levelMap, themeMap, subThemeMap },
                currentLanguageId: langProgressList[0]?.languageId || null,
                totalLanguages: langProgressList.length
            });
        }, TTL.SHORT);
    }

    // ─── PROFIL COURANT (appelé à chaque ouverture de l'app) ──────────────────
    async getCurrentUserDetails(userId) {
        const cacheKey = `user:${userId}:current`;

        // Toutes les requêtes en parallèle — zéro attente séquentielle
        const [user, langProgress] = await Promise.all([
            prisma.user.findUnique({
                where: { id: userId },
                select: {
                    ...USER_BASE,
                    profile: { select: PROFILE_SELECT },
                    subscription: { select: SUB_SELECT },
                    stats: { select: STATS_SELECT }
                }
            }),
            prisma.userLanguageProgress.findFirst({
                where: { userId },
                orderBy: [{ lastAccessedAt: 'desc' }, { startedAt: 'desc' }, { createdAt: 'desc' }],
                take: 1,
                include: { language: { select: { id: true, code: true, name: true, description: true, iconUrl: true, isActive: true } } }
            })
        ]);

        if (!user) throw new AppError(404, 'User not found');

        // Calculer l'état courant si une langue est active
        let currentState = null;
        if (langProgress?.languageId) {
            currentState = await this._getCurrentState(userId, langProgress.languageId);

            // Mise à jour lastAccessedAt en arrière-plan (non bloquant)
            if (langProgress.id) {
                prisma.userLanguageProgress.update({
                    where: { id: langProgress.id },
                    data: { lastAccessedAt: new Date() }
                }).catch(() => {});
            }
        }

        // Mise à jour lastActive en arrière-plan (non bloquant)
        prisma.user.update({ where: { id: userId }, data: { lastActive: new Date() } }).catch(() => {});

        // Retire le champ status legacy et expose un state dérivé (aucun blocage — purement informatif)
        const currentLanguageProgress = langProgress
            ? (({ status, ...lp }) => ({ ...lp, state: deriveState({ progressPercentage: lp.overallProgress, startedAt: lp.startedAt, completedAt: lp.completedAt }) }))(langProgress)
            : null;

        const result = serializeBigInt({
            user: { ...user, selectedLanguageId: langProgress?.language?.id || null, selectedLevelId: currentState?.currentLevel?.id || null },
            currentLanguage: langProgress?.language || null,
            currentLanguageProgress,
            currentState
        });

        // Mettre en cache pour 5 min
        await cacheSet(cacheKey, result, TTL.SHORT);
        return result;
    }

    // ─── ÉTAT COURANT (level/thème/sous-thème actif) ────────────────────
    async _getCurrentState(userId, languageId) {
        return cacheWrap(`user:${userId}:state:${languageId}`, async () => {
            const levelProg = await prisma.userLevelProgress.findFirst({
                where: { userId, level: { languageId } },
                orderBy: { lastAccessedAt: 'desc' },
                include: { level: { select: { id: true, code: true, name: true, index: true } } }
            });

            if (!levelProg) return null;

            const themeProg = await prisma.userThemeProgress.findFirst({
                where: { userId, theme: { levelId: levelProg.levelId } },
                orderBy: { lastAccessedAt: 'desc' },
                include: { theme: { select: { id: true, title: true, index: true } } }
            });

            const subThemeProg = themeProg ? await prisma.userSubThemeProgress.findFirst({
                where: { userId, subTheme: { themeId: themeProg.themeId } },
                orderBy: { lastAccessedAt: 'desc' },
                include: { subTheme: { select: { id: true, title: true, index: true, themeId: true } } }
            }) : null;

            let currentContents = [], currentEvaluation = null;
            if (subThemeProg?.subTheme) {
                [currentContents, currentEvaluation] = await Promise.all([
                    prisma.content.findMany({
                        where: { subThemeId: subThemeProg.subTheme.id, isActive: true },
                        orderBy: { index: 'asc' },
                        select: { id: true, contentType: true, title: true, index: true }
                    }),
                    prisma.evaluation.findUnique({
                        where: { subThemeId: subThemeProg.subTheme.id },
                        select: { id: true, title: true, passingScore: true, timeLimitMinutes: true }
                    })
                ]);
            }

            return {
                currentLevel:     levelProg?.level      || null,
                currentTheme:     themeProg?.theme      || null,
                currentSubTheme:  subThemeProg?.subTheme || null,
                currentContents,
                currentEvaluation
            };
        }, TTL.SHORT);
    }

    // ─── MUTATIONS ─────────────────────────────────────────────────────────────
    // requesterAccountType : défense en profondeur — la route garantit déjà que seul
    // l'intéressé ou un admin/plateform_manager peut atteindre cette fonction (id === requesterId
    // ou rôle privilégié), mais on restreint quand même les champs sensibles (accountType,
    // isActive, isVerified, subscriptionEndsAt) au self-service : même agissant sur son propre
    // compte, un learner/sub_account_learner ne peut pas s'auto-promouvoir ni se réactiver/désactiver.
    async updateUser(id, data, requesterId, requesterAccountType) {
        const existingUser = await prisma.user.findUnique({ where: { id }, select: { id: true, username: true, email: true, phone: true } });
        if (!existingUser) throw new AppError(404, 'User not found');

        const isPrivileged = ['admin', 'plateform_manager'].includes(requesterAccountType);

        const updateData = {};

        if (data.username !== undefined && data.username !== existingUser.username) {
            const taken = await prisma.user.findUnique({ where: { username: data.username }, select: { id: true } });
            if (taken) throw new AppError(400, 'Username already taken');
            updateData.username = data.username;
        }

        if (data.email !== undefined && data.email !== existingUser.email) {
            const taken = await prisma.user.findUnique({ where: { email: data.email }, select: { id: true } });
            if (taken) throw new AppError(400, 'Email already in use');
            updateData.email = data.email;
        }

        if (data.phone !== undefined && data.phone !== existingUser.phone) {
            const taken = await prisma.user.findUnique({ where: { phone: data.phone }, select: { id: true } });
            if (taken) throw new AppError(400, 'Phone already in use');
            updateData.phone = data.phone;
        }

        if (isPrivileged) {
            ['accountType', 'isActive', 'isVerified', 'firstLogin', 'subscriptionEndsAt'].forEach(f => {
                if (data[f] !== undefined) updateData[f] = data[f];
            });
        }

        const profileData = {};
        if (data.firstName !== undefined) profileData.firstName = data.firstName;
        if (data.lastName !== undefined) profileData.lastName = data.lastName;

        if (Object.keys(updateData).length === 0 && Object.keys(profileData).length === 0) {
            throw new AppError(400, 'No valid fields to update');
        }

        const [updated] = await prisma.$transaction([
            prisma.user.update({
                where: { id },
                data: updateData,
                select: { id: true, email: true, phone: true, username: true, accountType: true, isVerified: true, isActive: true, firstLogin: true, subscriptionEndsAt: true }
            }),
            ...(Object.keys(profileData).length > 0 ? [
                prisma.profile.upsert({
                    where: { userId: id },
                    create: { userId: id, firstName: profileData.firstName || '', lastName: profileData.lastName || '', ...profileData },
                    update: profileData,
                })
            ] : [])
        ]);

        await cacheDel(`user:${id}:base`, `user:${id}:details`, `user:${id}:current`);
        return updated;
    }

    // Suppression RGPD, en 2 temps : demande avec délai de grâce de 30 jours, puis
    // anonymisation réelle exécutée par le cron (voir utils/cron.js). Ici on désactive
    // immédiatement le compte et révoque ses sessions, mais on NE touche PAS encore aux
    // données personnelles — ça laisse le temps d'annuler via cancelAccountDeletion en cas
    // d'erreur ou de changement d'avis.
    static DELETION_GRACE_PERIOD_DAYS = 30;

    async deleteUser(id) {
        const user = await prisma.user.findUnique({ where: { id }, select: { id: true, deletionRequestedAt: true, deletedAt: true } });
        if (!user) throw new AppError(404, 'User not found');
        if (user.deletedAt) throw new AppError(400, 'Account already deleted');
        if (user.deletionRequestedAt) throw new AppError(400, 'Account deletion already requested');

        await prisma.$transaction([
            prisma.user.update({
                where: { id },
                data: { isActive: false, deletionRequestedAt: new Date() },
            }),
            prisma.session.deleteMany({ where: { userId: id } }),
            prisma.refreshToken.deleteMany({ where: { userId: id } }),
        ]);

        await cacheDel(`user:${id}:base`, `user:${id}:details`, `user:${id}:current`, `auth:user:${id}`);
        return {
            success: true,
            message: `Account deletion requested. It will be permanently anonymized in ${UserService.DELETION_GRACE_PERIOD_DAYS} days unless cancelled.`,
        };
    }

    // Annule une demande de suppression pendant le délai de grâce — réactive le compte.
    // Passé le délai (une fois le cron passé et les données anonymisées), impossible
    // d'annuler : il faudra recréer un compte.
    async cancelAccountDeletion(id) {
        const user = await prisma.user.findUnique({ where: { id }, select: { id: true, deletionRequestedAt: true, deletedAt: true } });
        if (!user) throw new AppError(404, 'User not found');
        if (user.deletedAt) throw new AppError(400, 'Account already permanently deleted, cannot be restored');
        if (!user.deletionRequestedAt) throw new AppError(400, 'No pending deletion request for this account');

        await prisma.user.update({
            where: { id },
            data: { isActive: true, deletionRequestedAt: null },
        });

        await cacheDel(`user:${id}:base`, `user:${id}:details`, `user:${id}:current`, `auth:user:${id}`);
        return { success: true, message: 'Account deletion cancelled, account reactivated' };
    }

    // ─── ENFANTS ───────────────────────────────────────────────────────────────
    async getMyChildren(parentId) {
        return cacheWrap(`user:${parentId}:children`, () =>
            prisma.user.findMany({
                where: { parentId, accountType: 'sub_account_learner' },
                select: { id: true, username: true, email: true, phone: true, isActive: true, isVerified: true, createdAt: true, lastLogin: true, lastActive: true, profile: { select: { firstName: true, lastName: true, avatarUrl: true } } },
                orderBy: { createdAt: 'asc' }
            }).then(data => ({ success: true, total: data.length, data })),
            TTL.SHORT
        );
    }

    // ─── STATS ADMIN ───────────────────────────────────────────────────────────
    async getUserStats() {
        return cacheWrap('admin:user:stats', async () => {
            const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

            const [newUsers, verified, active, byType, loginStats] = await Promise.all([
                prisma.user.count({ where: { createdAt: { gte: thirtyDaysAgo } } }),
                prisma.user.count({ where: { isVerified: true } }),
                prisma.user.count({ where: { isActive: true } }),
                prisma.user.groupBy({ by: ['accountType'], _count: true }),
                prisma.loginAttempt.groupBy({ by: ['success'], _count: true, where: { createdAt: { gte: thirtyDaysAgo } } })
            ]);

            const accountTypeStats = {};
            byType.forEach(s => { accountTypeStats[s.accountType] = s._count; });

            return {
                stats: { new_users_30d: newUsers, verified_users: verified, active_users: active, ...accountTypeStats },
                loginStats: loginStats.reduce((acc, curr) => { acc[curr.success ? 'success' : 'failed'] = curr._count; return acc; }, {})
            };
        }, TTL.MEDIUM);
    }

    // ─── HELPERS PRIVÉS ────────────────────────────────────────────────────────
    _buildUserFilters({ userType, isActive, isVerified, firstLogin, search }) {
        const where = {};
        if (userType) where.accountType = userType;
        if (isActive !== undefined) where.isActive = isActive;
        if (isVerified !== undefined) where.isVerified = isVerified;
        if (firstLogin !== undefined) where.firstLogin = firstLogin;
        if (search) where.OR = [{ email: { contains: search } }, { phone: { contains: search } }, { username: { contains: search } }];
        return where;
    }

    _buildProfileFilters(filters) {
        const where = {};
        if (filters.accountType) where.accountType = filters.accountType;
        if (filters.isActive !== undefined) where.isActive = filters.isActive;
        if (filters.isVerified !== undefined) where.isVerified = filters.isVerified;
        if (filters.firstLogin !== undefined) where.firstLogin = filters.firstLogin;

        const profileFilters = {};
        if (filters.firstName) profileFilters.firstName = { contains: filters.firstName };
        if (filters.lastName) profileFilters.lastName = { contains: filters.lastName };
        if (filters.displayName) profileFilters.displayName = { contains: filters.displayName };
        if (filters.preferredLanguage) profileFilters.preferredLanguage = filters.preferredLanguage;
        if (filters.timezone) profileFilters.timezone = filters.timezone;
        if (Object.keys(profileFilters).length > 0) where.profile = { is: profileFilters };

        if (filters.search) {
            where.OR = [
                { email: { contains: filters.search } },
                { phone: { contains: filters.search } },
                { username: { contains: filters.search } },
                { profile: { is: { displayName: { contains: filters.search } } } },
                { profile: { is: { firstName: { contains: filters.search } } } },
            ];
        }
        return where;
    }
}

const userService = new UserService();
module.exports = { userService };
