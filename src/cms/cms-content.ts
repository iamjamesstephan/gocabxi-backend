import sanitize from 'sanitize-html';

export const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const POST_KINDS = ['blog', 'media'] as const;
export const PLACE_KINDS = ['route', 'destination'] as const;
export const POST_STATUSES = [
  'draft',
  'review',
  'published',
  'archived',
] as const;
export const MEDIA_TYPES = [
  'press_release',
  'news',
  'event',
  'announcement',
  'other',
] as const;
export const ROBOTS = [
  'index,follow',
  'noindex,follow',
  'index,nofollow',
  'noindex,nofollow',
] as const;
export type PostKind = (typeof POST_KINDS)[number];
export type PlaceKind = (typeof PLACE_KINDS)[number];

/** Where an image is served from (public, cached). */
export const imagePath = (id: string, contentType: string) =>
  `/api/v1/content/images/${id}${EXT[contentType] ?? ''}`;
export const EXT: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
};

/** Video embeds allowed in content. */
const EMBED_HOSTS = [
  'www.youtube.com',
  'youtube.com',
  'www.youtube-nocookie.com',
  'player.vimeo.com',
];

/**
 * Editor HTML made safe to render on the website: formatting, links, images,
 * tables and YouTube/Vimeo embeds stay; scripts, styles, event handlers and
 * `javascript:` links go.
 */
export function cleanHtml(html: string): string {
  return sanitize(html, {
    allowedTags: [
      ...sanitize.defaults.allowedTags,
      'img',
      'figure',
      'figcaption',
      'iframe',
      'h1',
      'h2',
    ],
    allowedAttributes: {
      a: ['href', 'target', 'rel', 'title'],
      img: ['src', 'alt', 'title', 'width', 'height', 'loading'],
      iframe: ['src', 'width', 'height', 'allowfullscreen', 'title'],
      th: ['colspan', 'rowspan', 'scope'],
      td: ['colspan', 'rowspan'],
      ol: ['start'],
    },
    allowedSchemes: ['https', 'http', 'mailto', 'tel'],
    allowedSchemesByTag: { img: ['https'] },
    allowProtocolRelative: false,
    allowedIframeHostnames: EMBED_HOSTS,
    allowIframeRelativeUrls: false,
    transformTags: {
      a: (tag, attribs) => ({
        tagName: 'a',
        attribs:
          attribs.target === '_blank'
            ? { ...attribs, rel: 'noopener noreferrer' }
            : attribs,
      }),
    },
    // Images from our own image route are relative: keep those too.
    // A blocked embed loses its src: drop the empty frame too.
    exclusiveFilter: (frame) =>
      (frame.tag === 'img' &&
        !/^(https:\/\/|\/api\/v1\/content\/images\/)/.test(
          frame.attribs.src ?? '',
        )) ||
      (frame.tag === 'iframe' && !frame.attribs.src),
  });
}

/** About 200 words a minute, at least one. */
export function readingMinutes(html: string): number {
  const words = sanitize(html, { allowedTags: [], allowedAttributes: {} })
    .split(/\s+/)
    .filter(Boolean).length;
  return Math.max(1, Math.ceil(words / 200));
}

export interface Seo {
  title?: string;
  description?: string;
  focusKeyword?: string;
  keywords?: string[];
  canonicalUrl?: string;
  ogTitle?: string;
  ogDescription?: string;
  ogImageId?: string;
  robots?: (typeof ROBOTS)[number];
  schemaType?: string;
  /** Default true. */
  inSitemap?: boolean;
}

/** Whether search engines should list it (sitemap and robots). */
export const indexable = (seo: Seo | undefined) =>
  seo?.inSitemap !== false && !(seo?.robots ?? 'index').startsWith('noindex');
