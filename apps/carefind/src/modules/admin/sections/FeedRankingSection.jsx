// Feed ranking: how the For You feed orders posts, its saved versions, and the experiments running on it. Needs the
// `feed_ranking` permission (admin_users + role permissions, checked by the server on every action); profiles.is_admin
// plays no part. Everything shown is what the feed engine actually reads (lib/feedRankingRules.js); stored values it
// ignores are listed as such. Where carefind_20270310_feed_ranking_admin is missing (the server reports
// migrationPending) the screen is read-only.
import { Loading } from '../../../components/ui'
import { AdminPageHeader, Notice, QueryError, RefreshButton, timeAgo } from '../ui'
import { useAdminQuery } from '../hooks/useAdminQuery.js'
import RankingEditor from '../components/feed-ranking/RankingEditor.jsx'
import RankingHistory from '../components/feed-ranking/RankingHistory.jsx'
import ExperimentsPanel from '../components/feed-ranking/ExperimentsPanel.jsx'

export default function FeedRankingSection() {
  const { data, isLoading, isFetching, error, refetch } = useAdminQuery('get_feed_ranking', {}, { staleTime: 60_000 })
  const d = data?.data

  let readOnlyReason = null
  if (d?.migrationPending) readOnlyReason = 'Read-only until the database update is applied.'
  else if (d?.historyUnavailable) readOnlyReason = 'Saving is off: the version history could not be loaded.'

  return (
    <div>
      <AdminPageHeader
        title="Feed ranking"
        subtitle={d?.lastChangedAt ? `How the For You feed orders posts. Last changed ${timeAgo(d.lastChangedAt)}.` : 'How the For You feed orders posts, and the experiments running on it.'}
      >
        <RefreshButton busy={isFetching} onClick={() => refetch()} />
      </AdminPageHeader>

      {isLoading && <Loading text="Loading the feed ranking…" />}
      {!isLoading && error && <QueryError error={error} onRetry={refetch} />}
      {!isLoading && !error && !d && (
        <Notice tone="danger" title="The feed ranking could not be read" action={<RefreshButton busy={isFetching} onClick={() => refetch()} label="Try again" />}>
          The server's answer was incomplete, so no values are shown rather than guessed ones.
        </Notice>
      )}
      {!isLoading && !error && d && (
        <>
          {d.migrationPending && (
            <Notice tone="warning" title="Changes are switched off until a database update is applied" style={{ marginBottom: 16 }}>
              The update moves Feed ranking onto admin roles (the <code>feed_ranking</code> permission), validates every save, saves weights, diversity and pools together and keeps a version history you can restore. It is prepared but needs the owner's approval to apply. The values below are what the feed uses today.
            </Notice>
          )}
          <RankingEditor
            key={d.currentVersion ?? 'none'}
            saved={{ weights: d.weights, diversity: d.diversity, pools: d.pools }}
            ignored={d.ignored}
            currentVersion={d.currentVersion}
            readOnlyReason={readOnlyReason}
            onConflictReload={() => refetch()}
          />
          <RankingHistory
            history={d.history || []}
            currentVersion={d.currentVersion}
            readOnlyReason={readOnlyReason}
            unavailable={d.historyUnavailable}
            migrationPending={d.migrationPending}
            onConflictReload={() => refetch()}
          />
          <ExperimentsPanel experiments={d.experiments} unavailable={d.experimentsUnavailable} readOnlyReason={d.migrationPending ? readOnlyReason : null} />
        </>
      )}
    </div>
  )
}
