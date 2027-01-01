import type { ApprovalDecision, ApprovalRequest } from '../../../shared/types'
import { Icon } from '../Icons'

/** 도구 사용 승인 요청 카드 */
export function ApprovalCard({ req, onAnswer }: { req: ApprovalRequest; onAnswer(decision: ApprovalDecision): void }) {
  return (
    <div className="approval">
      <div className="approval-head"><Icon name="alert" size={13} /><b>{req.tool}</b><span>{req.from ? `${req.from} ` : ''}승인 요청</span></div>
      {req.detail && <pre className="approval-detail">{req.detail}</pre>}
      <div className="approval-actions">
        <button className="primary" onClick={() => onAnswer('allow')}>이번만 허용</button>
        {req.canAlways && <button onClick={() => onAnswer('always')}>항상 허용</button>}
        <button className="danger" onClick={() => onAnswer('deny')}>거부</button>
      </div>
    </div>
  )
}
