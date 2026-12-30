import type { PgAsyncDatabase } from 'drizzle-orm/pg-core';
import { cmsPages } from '../database/schema.js';
import type { PageContent } from './cms-admin.service.js';

type Def = {
  title: string;
  sections: [key: string, title: string][];
  data?: Record<string, unknown>;
  effectiveDate?: boolean;
};

/**
 * The website's standard pages (Customer UI, static pages): created empty and
 * unpublished, so the admin only fills in each section. They can't be deleted.
 */
const PAGES: Record<string, Def> = {
  'about-us': {
    title: 'About GoCabxi',
    sections: [
      ['introduction', 'Introduction'],
      ['company-overview', 'Company Overview'],
      ['mission', 'Our Mission'],
      ['vision', 'Our Vision'],
      ['why-gocabxi', 'Why GoCabxi'],
      ['services-overview', 'Our Services'],
      ['how-it-works', 'How GoCabxi Works'],
      ['vendor-network', 'Our Vendor Network'],
      ['customer-benefits', 'Customer Benefits'],
    ],
    data: {
      stats: [
        { label: 'Trips', value: '' },
        { label: 'Vendors', value: '' },
        { label: 'Cities', value: '' },
        { label: 'Customers', value: '' },
      ],
      cta: { label: 'Book a Cab', url: '/' },
    },
  },
  'terms-and-conditions': {
    title: 'Terms & Conditions',
    effectiveDate: true,
    sections: [
      ['introduction', 'Introduction'],
      ['definitions', 'Definitions'],
      ['eligibility', 'Eligibility'],
      ['account-authentication', 'Account and Authentication'],
      ['booking-terms', 'Booking Terms'],
      ['fare-pricing', 'Fare and Pricing'],
      ['payment-terms', 'Payment Terms'],
      ['vendor-driver-assignment', 'Vendor and Driver Assignment'],
      ['customer-responsibilities', 'Customer Responsibilities'],
      ['cancellation', 'Cancellation'],
      ['refunds', 'Refunds'],
      ['trip-service-conditions', 'Trip and Service Conditions'],
      ['prohibited-use', 'Prohibited Use'],
      ['liability', 'Limitation of Liability'],
      ['intellectual-property', 'Intellectual Property'],
      ['privacy-reference', 'Privacy'],
      ['modification-of-terms', 'Changes to These Terms'],
    ],
    data: { contactInformation: '' },
  },
  'refund-policy': {
    title: 'Refund Policy',
    effectiveDate: true,
    sections: [
      ['introduction', 'Introduction'],
      ['cancellation-refund-rules', 'Cancellation and Refund Rules'],
      ['customer-cancellation', 'Customer Cancellation'],
      ['vendor-cancellation', 'Vendor Cancellation'],
      ['gocabxi-cancellation', 'GoCabxi Cancellation'],
      ['payment-failure', 'Payment Failure'],
      ['duplicate-payment', 'Duplicate Payment'],
      ['partial-refund', 'Partial Refund'],
      ['full-refund', 'Full Refund'],
      ['non-refundable-charges', 'Non-Refundable Charges'],
      ['refund-method', 'Refund Method'],
      ['support-dispute', 'Support and Disputes'],
    ],
    data: { refundProcessingTime: '', contactInformation: '' },
  },
  'privacy-policy': {
    title: 'Privacy Policy',
    effectiveDate: true,
    sections: [
      ['introduction', 'Introduction'],
      ['information-we-collect', 'Information We Collect'],
      ['how-we-use-information', 'How We Use Your Information'],
      ['location-data', 'Location Data'],
      ['sharing', 'Sharing with Vendors, Drivers and Partners'],
      ['payments', 'Payments'],
      ['data-retention', 'Data Retention'],
      ['security', 'Security'],
      ['your-rights', 'Your Rights and Choices'],
      ['cookies', 'Cookies'],
      ['changes', 'Changes to This Policy'],
      ['contact', 'Contact Us'],
    ],
  },
  'contact-us': {
    title: 'Contact Us',
    sections: [
      ['introduction', 'Introduction'],
      ['business-address', 'Business Address'],
    ],
    data: {
      customerSupportPhone: '',
      customerSupportEmail: '',
      generalEmail: '',
      whatsappNumber: '',
      workingHours: '',
      googleMapsUrl: '',
      socialLinks: {
        facebook: '',
        instagram: '',
        x: '',
        linkedin: '',
        youtube: '',
      },
    },
  },
  careers: {
    title: 'Careers',
    sections: [
      ['introduction', 'Working at GoCabxi'],
      ['why-join-us', 'Why Join Us'],
    ],
    data: { generalApplication: true, contactEmail: '' },
  },
  media: {
    title: 'Media',
    sections: [['introduction', 'Introduction']],
  },
  blog: {
    title: 'Blog',
    sections: [['introduction', 'Introduction']],
  },
};

export const STANDARD_PAGES = new Set(Object.keys(PAGES));

/** Creates any standard page that's missing; never touches existing ones. */
export async function seedStandardPages(db: PgAsyncDatabase<any, any>) {
  for (const [slug, def] of Object.entries(PAGES)) {
    const draft: PageContent = {
      title: def.title,
      ...(def.effectiveDate ? { effectiveDate: undefined } : {}),
      sections: def.sections.map(([key, title]) => ({ key, title, html: '' })),
      data: def.data ?? {},
      seo: {},
    };
    await db
      .insert(cmsPages)
      .values({ slug, draft })
      .onConflictDoNothing({ target: cmsPages.slug });
  }
}
