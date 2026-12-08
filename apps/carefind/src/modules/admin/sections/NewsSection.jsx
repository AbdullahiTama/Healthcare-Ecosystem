import NewsTab from '../tabs/NewsTab.jsx'
import { useFeedbackBridge } from '../hooks/useFeedbackBridge.js'

export default function NewsSection() {
  const { showToast, askConfirm } = useFeedbackBridge()
  return <NewsTab showToast={showToast} askConfirm={askConfirm} />
}
