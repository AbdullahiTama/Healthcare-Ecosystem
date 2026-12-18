// Inside every card of the website builder: the shared panel padding, so nothing touches the card's edge, and for the
// editing cards the shared gap between field groups (CODE_AUDIT A137). FieldGroup has no outer margin; the gap comes
// from here.
import { theme } from '../../../styles/theme'

export const PANEL = { padding: theme.layout.panelPadding.default }
export const FORM_PANEL = { ...PANEL, display: 'grid', gap: theme.layout.stackGap }
