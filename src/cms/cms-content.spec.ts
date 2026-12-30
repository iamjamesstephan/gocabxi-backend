import { cleanHtml, indexable, readingMinutes } from './cms-content.js';

describe('cleanHtml', () => {
  it('keeps formatting, links, tables and our images', () => {
    const html =
      '<h2>Fares</h2><p><strong>Clear</strong> <a href="https://gocabxi.com" target="_blank">site</a></p>' +
      '<table><tr><td colspan="2">x</td></tr></table><img src="/api/v1/content/images/a.jpg" alt="cab">';
    expect(cleanHtml(html)).toBe(
      '<h2>Fares</h2><p><strong>Clear</strong> <a href="https://gocabxi.com" target="_blank" rel="noopener noreferrer">site</a></p>' +
        '<table><tr><td colspan="2">x</td></tr></table><img src="/api/v1/content/images/a.jpg" alt="cab" />',
    );
  });

  it('removes scripts, handlers, javascript: links and foreign embeds', () => {
    const html =
      '<p onclick="steal()">Hi<script>alert(1)</script></p><a href="javascript:alert(1)">x</a>' +
      '<img src="http://evil.test/x.png"><iframe src="https://evil.test/embed"></iframe>' +
      '<iframe src="https://www.youtube.com/embed/abc" allowfullscreen></iframe><style>p{}</style>';
    expect(cleanHtml(html)).toBe(
      '<p>Hi</p><a>x</a><iframe src="https://www.youtube.com/embed/abc" allowfullscreen></iframe>',
    );
  });
});

describe('readingMinutes', () => {
  it('counts about 200 words a minute', () => {
    expect(readingMinutes('<p>short</p>')).toBe(1);
    expect(readingMinutes(`<p>${'word '.repeat(401)}</p>`)).toBe(3);
  });
});

describe('indexable', () => {
  it('follows robots and the sitemap switch', () => {
    expect(indexable({})).toBe(true);
    expect(indexable({ robots: 'noindex,follow' })).toBe(false);
    expect(indexable({ inSitemap: false })).toBe(false);
  });
});
