import type { FileNode } from '../../../shared/types'
import { Icon, type IconName } from '../Icons'
import { Popover } from '../Popover'

interface Props {
  x: number
  y: number
  /** 우클릭한 항목. 빈 곳이면 없음 */
  target: FileNode | undefined
  canPaste: boolean
  onClose(): void
  onNew(isDir: boolean): void
  onClip(target: FileNode, cut: boolean): void
  onPaste(): void
  onRename(target: FileNode): void
  onRemove(target: FileNode): void
}

/** 파일 디렉토리의 우클릭 메뉴. 항목을 고르면 닫은 뒤 실행한다 */
export function TreeMenu({ x, y, target, canPaste, onClose, onNew, onClip, onPaste, onRename, onRemove }: Props) {
  const item = (icon: IconName, label: string, run: () => void, opts?: { danger?: boolean; disabled?: boolean }) => (
    <button className={opts?.danger ? 'opt tree-menu-item danger' : 'opt tree-menu-item'} disabled={opts?.disabled} onClick={() => { onClose(); run() }}>
      <Icon name={icon} size={13} />
      <span>{label}</span>
    </button>
  )
  return (
    <Popover anchor={new DOMRect(x, y - 4, 0, 0)} onClose={onClose} className="menu-pop tree-menu">
      {item('folderPlus', '새 폴더', () => onNew(true))}
      {item('filePlus', '새 파일', () => onNew(false))}
      <div className="menu-sep" />
      {target && item('scissors', '잘라내기', () => onClip(target, true))}
      {target && item('copy', '복사', () => onClip(target, false))}
      {item('paste', '붙여넣기', onPaste, { disabled: !canPaste })}
      {target && <div className="menu-sep" />}
      {target && item('pencil', '이름 바꾸기', () => onRename(target))}
      {target && item('trash', '삭제', () => onRemove(target), { danger: true })}
    </Popover>
  )
}
