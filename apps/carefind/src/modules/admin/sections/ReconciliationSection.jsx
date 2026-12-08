import ReconciliationTab from '../tabs/ReconciliationTab.jsx'
import { useFeedbackBridge } from '../hooks/useFeedbackBridge.js'

export default function ReconciliationSection() {
  const { showToast } = useFeedbackBridge()
  return <ReconciliationTab showToast={showToast} />
}
