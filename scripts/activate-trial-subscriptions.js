// Active un abonnement TRIAL (1 mois) pour tous les comptes learner qui n'en ont pas.
// Usage : node scripts/activate-trial-subscriptions.js
require('dotenv').config();
const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();

async function main() {
  const plan = await prisma.subscriptionPlan.findUnique({ where: { planCode: 'TRIAL' } });
  if (!plan) throw new Error('Plan TRIAL introuvable.');

  const learners = await prisma.user.findMany({
    where: { accountType: 'learner', subscription: null },
    select: { id: true, email: true },
  });

  if (learners.length === 0) {
    console.log('Aucun compte learner sans abonnement.');
    return;
  }

  const now = new Date();
  const periodEnd = new Date(now);
  periodEnd.setMonth(periodEnd.getMonth() + 1);

  for (const learner of learners) {
    const subscription = await prisma.subscription.create({
      data: {
        userId: learner.id,
        planId: plan.id,
        status: 'active',
        billingCycle: 'monthly',
        currentPeriodStart: now,
        currentPeriodEnd: periodEnd,
      },
    });

    await prisma.user.update({
      where: { id: learner.id },
      data: { subscriptionId: subscription.id, subscriptionEndsAt: periodEnd },
    });

    console.log(`✅ ${learner.email} → TRIAL actif jusqu'au ${periodEnd.toISOString().slice(0, 10)}`);
  }

  console.log(`\n${learners.length} abonnement(s) activé(s).`);
}

main()
  .catch((e) => {
    console.error('❌ Erreur :', e.message);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
