import EmailTemplatesTab from '../tabs/EmailTemplatesTab.jsx'
import { useFeedbackBridge } from '../hooks/useFeedbackBridge.js'

export default function EmailTemplatesSection() {
  const { showToast } = useFeedbackBridge()
  return <EmailTemplatesTab showToast={showToast} />
}
