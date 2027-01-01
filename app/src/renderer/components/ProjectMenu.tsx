import { orderStrings } from '../../core/agentOrder'
import type { Snapshot } from '../../shared/types'
import { useDragReorder } from '../useDragReorder'
import { useDialogs } from './Dialogs'
import { Icon } from './Icons'
import { Popover } from './Popover'

/** 경로의 마지막 폴더 이름과 그 위 경로 */
export function splitPath(p: string): { name: string; parent: string } {
  const parts = p.split(/[\\/]/).filter(Boolean)
  const name = parts.pop() ?? p
  return { name, parent: parts.join('\\') }
}

/** 프로젝트 드롭다운: 선택, 제거, 끌어서 순서 변경. anchor가 없으면 닫힌 상태로, 끌어 바꾼 순서가 저장에 반영되기 전에 닫아도 유지되도록 마운트해 둔다 */
export function ProjectMenu({ snap, anchor, onClose }: { snap: Snapshot; anchor: DOMRect | undefined; onClose(): void }) {
  const api = window.api
  const current = snap.currentProject
  const { notify, ask } = useDialogs()
  const run = (p: Promise<unknown>): void => void p.catch((e: Error) => notify(e.message))
  // 드롭다운 항목의 제거 버튼: 그 프로젝트를 선택하지 않고, 드롭다운도 닫지 않는다
  const removeProject = (p: string): void => {
    void ask('프로젝트 목록에서 제거할까요? 폴더와 파일은 삭제되지 않습니다.', { title: '프로젝트 제거', confirmLabel: '제거', danger: true }).then((ok) => ok && run(api.removeProject(p)))
  }
  // 드롭다운 항목 끌기: 제거 버튼에서 시작한 누르기는 제외(선택 버튼 위에서는 끌 수 있다)
  const drag = useDragReorder(snap.projects, (paths) => api.reorderProjects(paths), (e) => notify(e.message), '.icon-btn')
  const projectList = drag.order ? orderStrings(snap.projects, drag.order) : snap.projects

  if (!anchor) return null
  return (
    <Popover anchor={anchor} onClose={onClose} className="project-pop">
      {projectList.map((p) => {
        const { name, parent } = splitPath(p)
        return (
          <div
            key={p}
            ref={drag.rowRef(p)}
            className={`opt project-opt${p === current ? ' on' : ''}${p === drag.dragId ? ' dragging' : ''}`}
            onPointerDown={(e) => drag.start(e, p)}
          >
            <button
              role="option"
              aria-selected={p === current}
              className="project-pick"
              title={p}
              onClick={() => {
                if (drag.wasDragged()) return // 끌어서 놓은 직후의 클릭은 선택·닫기로 보지 않는다
                onClose()
                if (p !== current) run(api.selectProject(p))
              }}
            >
              <Icon name="folder" size={14} />
              <span className="project-text">
                <b className="ellipsis">{name}</b>
                <span className="ellipsis">{parent}</span>
              </span>
              {p === current && <Icon name="check" size={13} />}
            </button>
            <button className="icon-btn ghost" title="프로젝트 제거" aria-label="프로젝트 제거" onClick={() => removeProject(p)}>
              <Icon name="trash" size={13} />
            </button>
          </div>
        )
      })}
    </Popover>
  )
}
