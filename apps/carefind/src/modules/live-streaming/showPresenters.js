// Who can receive a gift in a live show: its host, then its guest, as { id, name, role } for GiftPanel. send_gift
// applies the same rule (carefind_20270307_live_show_gifts.sql, A86): a gift to anyone else is refused.
// `show` is a live_shows row with its host and guest profiles embedded (showRepository.getShowById).
export function showPresenters(show) {
  const person = (id, p, role) => id && { id, name: p?.full_name || p?.display_name || (role === 'host' ? 'Host' : 'Guest'), role }
  return [person(show?.host_id, show?.host, 'host'), person(show?.guest_id, show?.guest, 'guest')].filter(Boolean)
}
