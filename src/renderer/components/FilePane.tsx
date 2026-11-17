import { useCallback, useEffect, useState } from 'react'
import { isMarkdownFile } from '../markdown'
import { CodeView } from './CodeView'
import { Icon } from './Icons'
import { Markdown } from './Markdown'

interface Props {
  rel: string
  /** 파일 변경 알림 횟수. 편집 중이 아니면 바뀔 때 다시 읽는다. */
  version: number
  dark: boolean
  /** 화면 스타일. 바뀌면 mermaid를 새 팔레트로 다시 그린다 */
  look: string
  /** 저장하지 않은 변경 여부 알림(탭 표시, 닫기 경고용) */
  onDirtyChange(rel: string, dirty: boolean): void
}

export function FilePane({ rel, version, dark, look, onDirtyChange }: Props) {
  const api = window.api
  const [original, setOriginal] = useState('')
  const [text, setText] = useState('')
  const [error, setError] = useState<string>()
  const [saving, setSaving] = useState(false)
  const isMd = isMarkdownFile(rel)
  const [mode, setMode] = useState<'view' | 'edit'>('view')
  const dirty = text !== original

  useEffect(() => {
    onDirtyChange(rel, dirty)
    return () => onDirtyChange(rel, false)
  }, [rel, dirty, onDirtyChange])

  const load = useCallback(() => {
    void api.readFile(rel).then((r) => {
      if (r.ok) {
        setError(undefined)
        setOriginal(r.content)
        setText(r.content)
      } else {
        setError(r.message)
      }
    })
  }, [api, rel])

  useEffect(() => {
    if (!dirty) load()
    // 편집 중(dirty)에는 외부 변경으로 덮어쓰지 않는다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rel, version])

  const save = (): void => {
    if (!dirty || saving) return
    setSaving(true)
    void api
      .writeFile(rel, text)
      .then(() => setOriginal(text))
      .catch((e: Error) => alert(e.message))
      .finally(() => setSaving(false))
  }

  if (error) return <div className="empty"><Icon name="file" size={28} />{error}</div>

  return (
    <div className="file-pane">
      <div className="file-head">
        <strong title={rel}>{rel}</strong>
        {isMd && (
          <div className="seg">
            <button className={mode === 'view' ? 'on' : ''} title="보기" aria-label="보기" onClick={() => setMode('view')}><Icon name="eye" /></button>
            <button className={mode === 'edit' ? 'on' : ''} title="편집" aria-label="편집" onClick={() => setMode('edit')}><Icon name="pencil" /></button>
          </div>
        )}
        <button className="icon-btn" title="되돌리기" aria-label="되돌리기" disabled={!dirty} onClick={() => setText(original)}><Icon name="undo" /></button>
        <button className="primary" title="저장 (Ctrl+S)" disabled={!dirty || saving} onClick={save}><Icon name="save" />저장</button>
      </div>
      {!isMd ? (
        <CodeView rel={rel} text={text} onChange={setText} onSave={save} />
      ) : mode === 'view' ? (
        <div className="md-scroll"><Markdown source={text} mdRel={rel} dark={dark} look={look} /></div>
      ) : (
        <textarea
          className="editor"
          spellCheck={false}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
              e.preventDefault()
              save()
            }
          }}
        />
      )}
    </div>
  )
}
