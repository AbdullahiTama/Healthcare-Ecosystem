import FeedRankingConfig from '../FeedRankingConfig.jsx'
import DistributionExperiments from '../DistributionExperiments.jsx'
import { AdminPageHeader } from '../ui'

// Feed ranking writes through database functions that check profiles.is_admin for the signed-in account (not the
// admin console role), so the controls are read-only for an admin whose profile is not marked as a platform admin.
export default function FeedRankingSection() {
  return (
    <div>
      <AdminPageHeader title="Feed ranking" subtitle="How the For You feed orders posts, and the experiments running on it." />
      <div style={{ display: 'grid', gap: 16 }}>
        <FeedRankingConfig />
        <DistributionExperiments />
      </div>
    </div>
  )
}
