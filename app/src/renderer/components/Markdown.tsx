import { useEffect, useMemo, useRef, type MouseEvent } from 'react'
import { isExternalLink, renderMarkdown } from '../markdown'
import { countTasks } from '../mdTasks'
import { renderMermaidBlocks, useMermaidCards } from './Mermaid'

interface Props {
  source: string
  /** 이미지 상대 경로의 기준이 되는 마크다운 파일 경로 */
  mdRel: string
  dark: boolean
  /** 본문 속 프로젝트 파일 링크를 눌렀을 때(프로젝트 상대 경로) */
  onOpenFile(rel: string): void
  /** 주면 체크박스를 누를 수 있다(문서 순서 n번째, 0부터). 없으면 읽기 전용 */
  onToggleTask?(n: number): void
}

/** 마크다운 미리보기. 렌더된 HTML은 sanitize를 거치며, 링크는 외부 브라우저로, 이미지는 프로젝트 안의 파일만 연결한다. */
export function Markdown({ source, mdRel, dark, onOpenFile, onToggleTask }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const html = useMemo(() => renderMarkdown(source), [source])
  const { onCardClick, modal } = useMermaidCards()

  useEffect(() => {
    const root = ref.current
    if (!root) return
    let alive = true

    const blocked = (img: HTMLImageElement, src: string): void => {
      const holder = document.createElement('span')
      holder.className = 'img-blocked'
      holder.textContent = img.alt || src
      img.replaceWith(holder)
    }
    for (const img of root.querySelectorAll<HTMLImageElement>('img')) {
      const src = img.dataset.src
      if (src === undefined) {
        blocked(img, '') // sanitize가 src를 제거한 경우(예: C:/ 절대 경로)
        continue
      }
      void window.api.readImage(mdRel, src).then((url) => {
        if (!alive) return
        if (url) img.src = url
        else blocked(img, src)
      })
    }

    // 본문 속 파일 경로(코드 블록 밖 인라인 코드, 외부·#앵커가 아닌 링크) 중 프로젝트에 있는 파일만 앱 안 탭으로 여는 링크로 바꾼다.
    const codes = [...root.querySelectorAll('code')].filter((c) => !c.closest('pre, a') && /^\S+$/.test(c.textContent ?? ''))
    const links = [...root.querySelectorAll<HTMLAnchorElement>('a[href]')].filter((a) => {
      const href = a.getAttribute('href') ?? ''
      return href !== '' && !href.startsWith('#') && !isExternalLink(href)
    })
    const targets = [...new Set([...codes.map((c) => c.textContent ?? ''), ...links.map((a) => a.getAttribute('href') ?? '')])]
    if (targets.length > 0) {
      void window.api.resolveFileLinks(mdRel, targets).then((rels) => {
        if (!alive) return
        const found = new Map(targets.map((t, i) => [t, rels[i]]))
        for (const code of codes) {
          const rel = found.get(code.textContent ?? '')
          if (!rel) continue
          const a = document.createElement('a')
          a.className = 'md-file-link'
          a.href = '#'
          a.dataset.rel = rel
          a.textContent = code.textContent
          code.replaceWith(a)
        }
        for (const a of links) {
          const rel = found.get(a.getAttribute('href') ?? '')
          if (rel) a.dataset.rel = rel
        }
      })
    }

    renderMermaidBlocks([...root.querySelectorAll<HTMLElement>('pre.mermaid-src')], dark, () => alive)
    return () => {
      alive = false
    }
  }, [html, mdRel, dark])

  const editable = onToggleTask !== undefined
  useEffect(() => {
    if (!editable) return
    for (const box of ref.current?.querySelectorAll<HTMLInputElement>('input[type="checkbox"]') ?? []) box.removeAttribute('disabled')
  }, [html, dark, editable])

  const onClick = (e: MouseEvent<HTMLDivElement>): void => {
    if (onCardClick(e)) return
    const box = e.target instanceof HTMLInputElement && e.target.type === 'checkbox' ? e.target : undefined
    if (box && onToggleTask) {
      // 표시가 정해지는 것은 파일이 바뀐 뒤 다시 그릴 때. 원문과 화면의 체크박스 수가 다르면 누른 것이 어느 줄인지 알 수 없어 무시한다.
      e.preventDefault()
      const boxes = [...(ref.current?.querySelectorAll('input[type="checkbox"]') ?? [])]
      if (boxes.length === countTasks(source)) onToggleTask(boxes.indexOf(box))
      return
    }
    const a = (e.target as HTMLElement).closest('a')
    if (!a) return
    e.preventDefault()
    if (a.dataset.rel) {
      onOpenFile(a.dataset.rel)
      return
    }
    const href = a.getAttribute('href') ?? ''
    if (isExternalLink(href)) void window.api.openExternal(href)
  }

  return (
    <>
      <div key={dark ? 'dark' : 'light'} ref={ref} className="md" onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />
      {modal}
    </>
  )
}
