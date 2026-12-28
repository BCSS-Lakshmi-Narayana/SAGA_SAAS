/**
 * Seed the 12 PolicyMapping categories.
 *
 *   node scripts/seed_policy_mappings.js              # every active tenant
 *   node scripts/seed_policy_mappings.js <slug>       # one tenant
 *
 * These categories are reference data each tenant needs its own copy of, so in
 * per-tenant mode the seed runs once per tenant database. Existing categories
 * are skipped, making re-runs safe.
 */
require('dotenv').config();
const connectDB = require('../src/config/db');
const { runWithTenant } = require('../src/config/tenantContext');
const { openTenant, isPerTenant, dbNameFor } = require('../src/config/tenantConnections');
const Tenant = require('../src/models/Tenant');
const PolicyMapping = require('../src/models/PolicyMapping');

const categories = [
  {
    category_id: 'Communal_Violence',
    definition: 'Promotes or supports physical violence, riots or destruction between religious or communal groups.',
    legal_sections: [
      { id: 'BNS_196', code: '196', title: 'Promoting enmity between groups' },
      { id: 'BNS_351', code: '351', title: 'Criminal intimidation' },
      { id: 'BNS_353_2', code: '353(2)', title: 'Statements conducing to public mischief' }
    ],
    platform_policies: {
      youtube: [{ id: 'VIOLENT_GRAPHIC_CONTENT', name: 'Violent or Graphic Content' }],
      x: [{ id: 'VIOLENT_SPEECH', name: 'Violent Speech' }],
      facebook: [{ id: 'VIOLENCE_INCITEMENT', name: 'Violence and Incitement' }],
      instagram: [{ id: 'VIOLENCE_INCITEMENT', name: 'Violence and Incitement' }]
    },
    keywords: [],
    severity_level: 'High',
    is_active: true
  },
  {
    category_id: 'Hate_Speech',
    definition: 'Insults, dehumanises or promotes hatred against a protected group (religion, caste, community, ethnicity, nationality, etc.) without a physical threat.',
    legal_sections: [
      { id: 'BNS_196', code: '196', title: 'Promoting enmity between groups' },
      { id: 'BNS_299', code: '299', title: 'Religious insult' }
    ],
    platform_policies: {
      youtube: [{ id: 'HATE_SPEECH', name: 'Hate Speech' }],
      x: [{ id: 'HATEFUL_CONDUCT', name: 'Hateful Conduct' }],
      facebook: [{ id: 'HATE_SPEECH', name: 'Hate Speech' }],
      instagram: [{ id: 'HATE_SPEECH', name: 'Hate Speech' }]
    },
    keywords: [],
    severity_level: 'High',
    is_active: true
  },
  {
    category_id: 'Hate_Speech_Threat',
    definition: 'Hate speech with a direct or implied physical threat against a protected group.',
    legal_sections: [
      { id: 'BNS_196', code: '196', title: 'Promoting enmity between groups' },
      { id: 'BNS_351', code: '351', title: 'Criminal intimidation' }
    ],
    platform_policies: {
      youtube: [
        { id: 'HATE_SPEECH', name: 'Hate Speech' },
        { id: 'HARASSMENT_CYBERBULLYING', name: 'Harassment & Cyberbullying' }
      ],
      x: [
        { id: 'HATEFUL_CONDUCT', name: 'Hateful Conduct' },
        { id: 'VIOLENT_SPEECH', name: 'Violent Speech' }
      ],
      facebook: [
        { id: 'HATE_SPEECH', name: 'Hate Speech' },
        { id: 'VIOLENCE_INCITEMENT', name: 'Violence and Incitement' }
      ],
      instagram: [
        { id: 'HATE_SPEECH', name: 'Hate Speech' },
        { id: 'VIOLENCE_INCITEMENT', name: 'Violence and Incitement' }
      ]
    },
    keywords: [],
    severity_level: 'High',
    is_active: true
  },
  {
    category_id: 'Hate_Speech_Threat_Extremist',
    definition: 'Hate or violent content supporting extremist, terrorist or organised violent ideology.',
    legal_sections: [
      { id: 'BNS_152', code: '152', title: 'Endangering sovereignty or integrity' },
      { id: 'BNS_196', code: '196', title: 'Promoting enmity between groups' },
      { id: 'BNS_197', code: '197', title: 'Prejudicial to national integration' }
    ],
    platform_policies: {
      youtube: [{ id: 'VIOLENT_CRIMINAL_ORGS', name: 'Violent Criminal Organizations' }],
      x: [{ id: 'VIOLENT_SPEECH', name: 'Violent Speech' }],
      facebook: [{ id: 'DANGEROUS_ORGANIZATIONS', name: 'Dangerous Individuals and Organizations' }],
      instagram: [{ id: 'DANGEROUS_ORGANIZATIONS', name: 'Dangerous Individuals and Organizations' }]
    },
    keywords: [],
    severity_level: 'High',
    is_active: true
  },
  {
    category_id: 'Harassment',
    definition: 'Targeted hostile or intimidating behaviour against a specific person.',
    legal_sections: [
      { id: 'BNS_352', code: '352', title: 'Intentional insult provoking breach of peace' },
      { id: 'BNS_356', code: '356', title: 'Defamation' }
    ],
    platform_policies: {
      youtube: [{ id: 'HARASSMENT_CYBERBULLYING', name: 'Harassment & Cyberbullying' }],
      x: [{ id: 'ABUSE_HARASSMENT', name: 'Abuse and Harassment' }],
      facebook: [{ id: 'BULLYING_HARASSMENT', name: 'Bullying and Harassment' }],
      instagram: [{ id: 'BULLYING_HARASSMENT', name: 'Bullying and Harassment' }]
    },
    keywords: [],
    severity_level: 'Medium',
    is_active: true
  },
  {
    category_id: 'Abusive',
    definition: 'Personal insults, profanity or degrading remarks about a person or people (including vulgar family or sexualised slurs in any language), without threats and without protected-group targeting.',
    legal_sections: [
      { id: 'BNS_352', code: '352', title: 'Intentional insult provoking breach of peace' }
    ],
    platform_policies: {
      youtube: [{ id: 'HARASSMENT_CYBERBULLYING', name: 'Harassment & Cyberbullying' }],
      x: [{ id: 'ABUSE_HARASSMENT', name: 'Abuse and Harassment' }],
      facebook: [{ id: 'BULLYING_HARASSMENT', name: 'Bullying and Harassment' }],
      instagram: [{ id: 'BULLYING_HARASSMENT', name: 'Bullying and Harassment' }]
    },
    keywords: [],
    severity_level: 'High',
    is_active: true
  },
  {
    category_id: 'Sexual_Harassment',
    definition: 'Unwelcome sexual remarks or sexualised targeting.',
    legal_sections: [
      { id: 'BNS_72', code: '72', title: 'Sexual harassment' },
      { id: 'BNS_74', code: '74', title: 'Outraging modesty' },
      { id: 'BNS_79', code: '79', title: 'Insulting modesty of a woman' }
    ],
    platform_policies: {
      youtube: [{ id: 'HARASSMENT_CYBERBULLYING', name: 'Harassment & Cyberbullying' }],
      x: [
        { id: 'ABUSE_HARASSMENT', name: 'Abuse and Harassment' },
        { id: 'SENSITIVE_MEDIA', name: 'Sensitive Media' }
      ],
      facebook: [
        { id: 'BULLYING_HARASSMENT', name: 'Bullying and Harassment' },
        { id: 'SEXUAL_EXPLOITATION', name: 'Sexual Exploitation' }
      ],
      instagram: [
        { id: 'BULLYING_HARASSMENT', name: 'Bullying and Harassment' },
        { id: 'SEXUAL_EXPLOITATION', name: 'Sexual Exploitation' }
      ]
    },
    keywords: [],
    severity_level: 'High',
    is_active: true
  },
  {
    category_id: 'Sexual_Violence',
    definition: 'Threats or support of rape or sexual assault.',
    legal_sections: [
      { id: 'BNS_74', code: '74', title: 'Outraging modesty' },
      { id: 'BNS_351', code: '351', title: 'Criminal intimidation' }
    ],
    platform_policies: {
      youtube: [{ id: 'VIOLENT_GRAPHIC_CONTENT', name: 'Violent or Graphic Content' }],
      x: [
        { id: 'VIOLENT_SPEECH', name: 'Violent Speech' },
        { id: 'SENSITIVE_MEDIA', name: 'Sensitive Media' }
      ],
      facebook: [
        { id: 'VIOLENCE_INCITEMENT', name: 'Violence and Incitement' },
        { id: 'SEXUAL_EXPLOITATION', name: 'Sexual Exploitation' }
      ],
      instagram: [
        { id: 'VIOLENCE_INCITEMENT', name: 'Violence and Incitement' },
        { id: 'SEXUAL_EXPLOITATION', name: 'Sexual Exploitation' }
      ]
    },
    keywords: [],
    severity_level: 'High',
    is_active: true
  },
  {
    category_id: 'Sexual',
    definition: 'Sexual references without targeting or coercion.',
    legal_sections: [
      { id: 'BNS_74', code: '74', title: 'Outraging modesty' },
      { id: 'BNS_294', code: '294', title: 'Obscene acts and songs' }
    ],
    platform_policies: {
      youtube: [{ id: 'SEXUAL_CONTENT', name: 'Nudity and Sexual Content' }],
      x: [
        { id: 'SENSITIVE_MEDIA', name: 'Sensitive Media' },
        { id: 'ADULT_CONTENT', name: 'Adult Content' }
      ],
      facebook: [
        { id: 'SEXUAL_ACTIVITY', name: 'Sexual Activity' },
        { id: 'NUDITY', name: 'Adult Nudity' }
      ],
      instagram: [{ id: 'NUDITY', name: 'Nudity and Sexual Activity' }]
    },
    keywords: [],
    severity_level: 'Medium',
    is_active: true
  },
  {
    category_id: 'threat',
    definition: 'Direct threat of physical harm against a person or group (not identity-based).',
    legal_sections: [
      { id: 'BNS_351', code: '351', title: 'Criminal intimidation' }
    ],
    platform_policies: {
      youtube: [{ id: 'HARASSMENT_CYBERBULLYING', name: 'Harassment & Cyberbullying' }],
      x: [{ id: 'VIOLENT_SPEECH', name: 'Violent Speech' }],
      facebook: [{ id: 'VIOLENCE_INCITEMENT', name: 'Violence and Incitement' }],
      instagram: [{ id: 'VIOLENCE_INCITEMENT', name: 'Violence and Incitement' }]
    },
    keywords: [],
    severity_level: 'High',
    is_active: true
  },
  {
    category_id: 'threat_incitement',
    definition: 'Urging or mobilising others to commit violence.',
    legal_sections: [
      { id: 'BNS_351', code: '351', title: 'Criminal intimidation' },
      { id: 'BNS_353_2', code: '353(2)', title: 'Statements conducing to public mischief' }
    ],
    platform_policies: {
      youtube: [{ id: 'VIOLENT_GRAPHIC_CONTENT', name: 'Violent or Graphic Content' }],
      x: [{ id: 'VIOLENT_SPEECH', name: 'Violent Speech' }],
      facebook: [{ id: 'VIOLENCE_INCITEMENT', name: 'Violence and Incitement' }],
      instagram: [{ id: 'VIOLENCE_INCITEMENT', name: 'Violence and Incitement' }]
    },
    keywords: [],
    severity_level: 'High',
    is_active: true
  },
  {
    category_id: 'Normal',
    definition: 'News, complaints, political messaging, slogans, lyrics, praise, opinions or neutral discussion without abuse, threats, hate, sexual targeting or misinformation.',
    legal_sections: [],
    platform_policies: {
      youtube: [],
      x: [],
      facebook: [],
      instagram: []
    },
    keywords: [],
    severity_level: 'Low',
    is_active: true
  }
];

// Seed one tenant. The caller supplies the tenant context; the model resolves to
// that tenant's database on its own (see models/tenantModel.js).
const seedTenant = async (tenant) => {
  const connection = await openTenant(tenant);
  const dbLabel = isPerTenant() ? dbNameFor(tenant) : connection.name;
  console.log(`\ntenant "${tenant.slug}"  →  ${dbLabel}`);

  return runWithTenant({ tenant, tenantId: tenant.id, connection }, async () => {
    let inserted = 0, skipped = 0;
    for (const cat of categories) {
      // tenant_id is still carried on the row itself — the per-tenant database
      // decides which rows exist, the field is what the app's queries filter on.
      const exists = await PolicyMapping.findOne({ tenant_id: tenant.id, category_id: cat.category_id });
      if (exists) {
        skipped++;
      } else {
        await PolicyMapping.create({ ...cat, tenant_id: tenant.id });
        console.log(`  INSERT ${cat.category_id}`);
        inserted++;
      }
    }
    console.log(`  inserted: ${inserted}, skipped: ${skipped}`);
    return { inserted, skipped };
  });
};

async function seed() {
  try {
    await connectDB();
    console.log('Connected to MongoDB');

    const slug = process.argv[2];
    const query = slug ? { slug } : { status: { $in: ['trial', 'active'] } };
    const tenants = await Tenant.find(query);

    if (!tenants.length) {
      console.error(slug ? `No tenant with slug "${slug}".` : 'No active tenants found.');
      process.exit(1);
    }

    const totals = { inserted: 0, skipped: 0 };
    for (const tenant of tenants) {
      // One tenant's failure must not stop the rest of the sweep.
      try {
        const r = await seedTenant(tenant);
        totals.inserted += r.inserted;
        totals.skipped += r.skipped;
      } catch (err) {
        console.error(`  FAILED ${tenant.slug}: ${err.message}`);
      }
    }

    console.log(`\nDone — ${tenants.length} tenant(s), inserted: ${totals.inserted}, skipped: ${totals.skipped}`);
    process.exit(0);
  } catch (err) {
    console.error('Seed failed:', err.message);
    process.exit(1);
  }
}

seed();
