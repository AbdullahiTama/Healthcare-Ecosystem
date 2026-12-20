// The one list of admin sections. The sidebar, the command palette, the page title and the role editor all read it, so
// a section cannot appear in one place and be missing (or ungated) in another.
//
// Each item's `key` is also its permission key (src/modules/admin/lib/adminAccess.js PERMISSION_KEYS). Access is
// decided by canAccess(): a section is shown only when the admin's verified permission map grants it — never by
// default. The server enforces the same keys on every action, so hiding an item is a convenience, not the control.
import {
  LayoutDashboard, Layers, Flag, UserCheck, Shield, Users, FileText, Image, Newspaper, Radio, Megaphone,
  Building2, ShoppingBag, ClipboardCheck, DollarSign, Landmark, ShieldCheck, Search, UsersRound,
  ScrollText, Mail, SlidersHorizontal, PackageSearch, Hospital,
} from 'lucide-react'
import { canAccess, isPermissionKey } from './lib/adminAccess.js'

export const NAV_GROUPS = [
  {
    id: 'overview',
    label: 'Overview',
    items: [
      { key: 'overview', label: 'Dashboard', icon: LayoutDashboard, description: 'What needs attention across CareFind.', keywords: ['home', 'summary', 'metrics'] },
    ],
  },
  {
    id: 'trust',
    label: 'Trust & Safety',
    items: [
      { key: 'moderation', label: 'Moderation queue', icon: Layers, description: 'Reports, verifications and new posts in one queue, highest priority first.', keywords: ['queue', 'review', 'triage'] },
      { key: 'reports', label: 'Reports', icon: Flag, description: 'Posts members have reported.', keywords: ['flags', 'complaints', 'abuse'] },
      { key: 'verifications', label: 'Verifications', icon: UserCheck, description: 'Professional credential reviews.', keywords: ['verify', 'credentials', 'licence', 'professional'] },
      { key: 'claims', label: 'Business claims', icon: Shield, description: 'Requests to take ownership of a business listing.', keywords: ['claims', 'ownership'] },
      { key: 'users', label: 'Users', icon: Users, description: 'Member accounts: details, suspension and deletion.', keywords: ['people', 'accounts', 'members', 'suspend'] },
    ],
  },
  {
    id: 'content',
    label: 'Content',
    items: [
      { key: 'posts', label: 'Posts', icon: FileText, description: 'Every post on the feed.', keywords: ['feed', 'content'] },
      { key: 'stories', label: 'Stories', icon: Image, description: 'Platform stories shown at the top of the feed.', keywords: ['story'] },
      { key: 'news', label: 'News', icon: Newspaper, description: 'Submitted news articles and their comments.', keywords: ['articles', 'editorial'] },
      { key: 'golive', label: 'Live broadcasts', icon: Radio, description: 'Schedule, run and end platform live shows.', keywords: ['live', 'show', 'broadcast', 'stream'] },
      { key: 'promotions', label: 'Promotions', icon: Megaphone, description: 'Promotional banners and their run dates.', keywords: ['banner', 'ads', 'campaign'] },
    ],
  },
  {
    id: 'commerce',
    label: 'Business & Commerce',
    items: [
      { key: 'businesses', label: 'Businesses', icon: Building2, description: 'Every listed business, visible or hidden.', keywords: ['companies', 'pharmacies', 'hospitals', 'listings'] },
      { key: 'shop', label: 'Shop', icon: ShoppingBag, description: 'Seller applications and product moderation.', keywords: ['ecommerce', 'products', 'sellers'] },
      { key: 'orders', label: 'Orders', icon: ClipboardCheck, description: 'Shop orders, their status and fulfilment.', keywords: ['purchases', 'fulfilment', 'delivery'] },
      { key: 'healthcare_data', label: 'Healthcare data', icon: Hospital, description: 'Official registry records, registry matches, and verification and insurance records.', keywords: ['hfr', 'registry', 'facilities', 'nhia', 'insurance', 'verification', 'sync'] },
      { key: 'product_requests', label: 'Product requests', icon: PackageSearch, description: 'Products shoppers asked for when a search found nothing.', keywords: ['requests', 'not found', 'missing products', 'demand'] },
    ],
  },
  {
    id: 'finance',
    label: 'Finance',
    items: [
      { key: 'revenue', label: 'Revenue', icon: DollarSign, description: 'Recent wallet transactions.', keywords: ['transactions', 'income', 'coins'] },
      { key: 'withdrawals', label: 'Withdrawals', icon: Landmark, description: 'Automated Paystack payouts and their status.', keywords: ['payouts', 'paystack', 'bank'] },
      { key: 'reconciliation', label: 'Money checks', icon: ShieldCheck, description: 'Findings from the automatic money reconciliation.', keywords: ['reconciliation', 'findings', 'ledger'] },
    ],
  },
  {
    id: 'insights',
    label: 'Insights',
    items: [
      { key: 'searches', label: 'Search insights', icon: Search, description: 'What members search for, and what finds nothing.', keywords: ['searches', 'queries', 'analytics'] },
    ],
  },
  {
    id: 'administration',
    label: 'Administration',
    items: [
      { key: 'teams', label: 'Teams & roles', icon: UsersRound, description: 'Staff accounts, teams and what each role can open.', keywords: ['staff', 'roles', 'permissions', 'team'] },
      { key: 'audit_log', label: 'Audit log', icon: ScrollText, description: 'Every sensitive admin action, who did it and when.', keywords: ['history', 'log', 'actions'] },
      { key: 'email_templates', label: 'Email templates', icon: Mail, description: 'Transactional email content and the outbox.', keywords: ['email', 'templates', 'outbox'] },
      { key: 'feed_ranking', label: 'Feed ranking', icon: SlidersHorizontal, description: 'How the feed orders posts, and ranking experiments.', keywords: ['algorithm', 'ranking', 'experiments'] },
    ],
  },
]

export const NAV_ITEMS = NAV_GROUPS.flatMap((group) => group.items.map((item) => ({ ...item, group: group.label, groupId: group.id })))

export function findNavItem(key) {
  return NAV_ITEMS.find((item) => item.key === key) || null
}

// Groups with only the items this admin may open; a group with none is left out.
export function visibleNavGroups(permissions) {
  return NAV_GROUPS
    .map((group) => ({ ...group, items: group.items.filter((item) => canAccess(permissions, item.key)) }))
    .filter((group) => group.items.length > 0)
}

export function firstAllowedSection(permissions) {
  return NAV_ITEMS.find((item) => canAccess(permissions, item.key))?.key || null
}

// A section key from the URL is trusted only if it names a real section.
export function parseSectionKey(raw) {
  return typeof raw === 'string' && isPermissionKey(raw) && findNavItem(raw) ? raw : null
}
