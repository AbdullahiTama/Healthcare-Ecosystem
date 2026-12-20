// One section per sidebar item, keyed by its permission key (navigation.js), loaded on first open. AdminPanel renders
// a section only when the admin's permissions include its key; the server checks every action again regardless.
import { lazy } from 'react'

export const SECTIONS = {
  overview: lazy(() => import('./DashboardSection.jsx')),
  moderation: lazy(() => import('./ModerationSection.jsx')),
  reports: lazy(() => import('./ReportsSection.jsx')),
  verifications: lazy(() => import('./VerificationsSection.jsx')),
  claims: lazy(() => import('./ClaimsSection.jsx')),
  users: lazy(() => import('./UsersSection.jsx')),
  posts: lazy(() => import('./PostsSection.jsx')),
  stories: lazy(() => import('./StoriesSection.jsx')),
  news: lazy(() => import('./NewsSection.jsx')),
  golive: lazy(() => import('./GoLiveSection.jsx')),
  promotions: lazy(() => import('./PromotionsSection.jsx')),
  businesses: lazy(() => import('./BusinessesSection.jsx')),
  shop: lazy(() => import('./ShopSection.jsx')),
  orders: lazy(() => import('./OrdersSection.jsx')),
  healthcare_data: lazy(() => import('./HealthcareDataSection.jsx')),
  product_requests: lazy(() => import('./ProductRequestsSection.jsx')),
  revenue: lazy(() => import('./RevenueSection.jsx')),
  withdrawals: lazy(() => import('./WithdrawalsSection.jsx')),
  reconciliation: lazy(() => import('./ReconciliationSection.jsx')),
  searches: lazy(() => import('./SearchesSection.jsx')),
  teams: lazy(() => import('./TeamsSection.jsx')),
  audit_log: lazy(() => import('./AuditLogSection.jsx')),
  email_templates: lazy(() => import('./EmailTemplatesSection.jsx')),
  feed_ranking: lazy(() => import('./FeedRankingSection.jsx')),
}
