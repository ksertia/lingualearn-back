// Crée/réinitialise les comptes staff de test (admin, teacher, plateform_manager)
// Usage : node scripts/setup-staff-accounts.js
require('dotenv').config();
const { PrismaClient } = require('@prisma/client');
const bcrypt = require('bcryptjs');
const { createUserWithDefaults } = require('../src/helpers/userCreationHelper');

const prisma = new PrismaClient();

const ACCOUNTS = [
  { email: 'admin@tibi.com', password: 'Admin@1234', accountType: 'admin', firstName: 'Admin', lastName: 'Tibi' },
  { email: 'formateur@tibi.com', password: 'password', accountType: 'teacher', firstName: 'Formateur', lastName: 'Tibi' },
  { email: 'gestionnaire@tibi.com', password: 'password', accountType: 'plateform_manager', firstName: 'Gestionnaire', lastName: 'Tibi' },
];

async function main() {
  for (const account of ACCOUNTS) {
    const passwordHash = await bcrypt.hash(account.password, 12);
    const existing = await prisma.user.findUnique({ where: { email: account.email } });

    if (existing) {
      await prisma.user.update({ where: { id: existing.id }, data: { passwordHash } });
      console.log(`🔄 Mot de passe réinitialisé : ${account.email} (${account.accountType})`);
      continue;
    }

    const user = await createUserWithDefaults(prisma, {
      email: account.email,
      passwordHash,
      accountType: account.accountType,
      profile: { create: { firstName: account.firstName, lastName: account.lastName } },
    });
    console.log(`✅ Compte créé : ${user.email} (${user.accountType})`);
  }

  console.log('\nIdentifiants :');
  ACCOUNTS.forEach((a) => console.log(`   ${a.email} / ${a.password}`));
}

main()
  .catch((e) => {
    console.error('❌ Erreur :', e.message);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
