// robots.txt, served by api/router.js (vercel.json rewrites /robots.txt there) so each host gets its own:
//   CareFind's hosts                CAREFIND_ROBOTS_TXT, exactly the file that was public/robots.txt
//   a business website's own host   websiteRobotsTxt(): the site's private paths closed, and its sitemap when the host is
//                                   the site's canonical address (a verified custom domain)
export const CAREFIND_ROBOTS_TXT = `# CareFind: public healthcare listings (pharmacies, hospitals, labs, medicines, verified professionals, articles)
# are open to search engines and AI search / answer engines. Private app areas are not.

User-agent: *
Allow: /
Disallow: /api/
Disallow: /admin
Disallow: /admin-panel
Disallow: /admin/
Disallow: /dashboard
Disallow: /business-dashboard
Disallow: /professional-dashboard
Disallow: /live-dashboard/
Disallow: /wallet
Disallow: /earn
Disallow: /notifications
Disallow: /profile
Disallow: /saved
Disallow: /onboarding
Disallow: /verify
Disallow: /claim-business
Disallow: /claim-staff-position
Disallow: /cart
Disallow: /checkout
Disallow: /orders
Disallow: /wishlist
Disallow: /account/
Disallow: /track/
Disallow: /track-report
Disallow: /report-side-effect
Disallow: /reset-password
Disallow: /verify-email
Disallow: /link-expired
Disallow: /agents/
Disallow: /agent-login
Disallow: /playlist/create

# Search engines and AI search assistants are welcome on the public pages above.
User-agent: Googlebot
User-agent: Bingbot
User-agent: Applebot
User-agent: DuckDuckBot
User-agent: GPTBot
User-agent: OAI-SearchBot
User-agent: ChatGPT-User
User-agent: ClaudeBot
User-agent: Claude-SearchBot
User-agent: Claude-User
User-agent: PerplexityBot
User-agent: Perplexity-User
User-agent: Google-Extended
User-agent: Applebot-Extended
User-agent: Amazonbot
Allow: /
Disallow: /api/
Disallow: /admin
Disallow: /admin-panel
Disallow: /admin/
Disallow: /dashboard
Disallow: /business-dashboard
Disallow: /professional-dashboard
Disallow: /live-dashboard/
Disallow: /wallet
Disallow: /earn
Disallow: /notifications
Disallow: /profile
Disallow: /saved
Disallow: /onboarding
Disallow: /verify
Disallow: /claim-business
Disallow: /claim-staff-position
Disallow: /cart
Disallow: /checkout
Disallow: /orders
Disallow: /wishlist
Disallow: /account/
Disallow: /track/
Disallow: /track-report
Disallow: /report-side-effect
Disallow: /reset-password
Disallow: /verify-email
Disallow: /link-expired
Disallow: /agents/
Disallow: /agent-login
Disallow: /playlist/create

Sitemap: https://carefind.app/sitemap.xml
`

export function websiteRobotsTxt({ sitemapUrl = null } = {}) {
  return [
    '# A business website on CareFind. Product, category and information pages are public; carts, checkout and order',
    '# pages are private to each customer.',
    'User-agent: *',
    'Allow: /',
    'Disallow: /cart',
    'Disallow: /checkout',
    'Disallow: /order-success/',
    'Disallow: /login',
    'Disallow: /api/',
    ...(sitemapUrl ? ['', `Sitemap: ${sitemapUrl}`] : []),
    '',
  ].join('\n')
}
