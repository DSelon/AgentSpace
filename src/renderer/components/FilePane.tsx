import { useCallback, useEffect, useState } from 'react'

interface Props {
  rel: string
  /** 파일 변경 알림 횟수. 편집 중이 아니면 바뀔 때 다시 읽는다. */
  version: number
  /** 저장하지 않은 변경 여부 알림(탭 이동/파일 전환 경고용) */
  onDirtyChange(dirty: boolean): void
}

export function FilePane({ rel, version, onDirtyChange }: Props) {
  const api = window.api
  const [original, setOriginal] = useState('')
  const [text, setText] = useState('')
  const [error, setError] = useState<string>()
  const [saving, setSaving] = useState(false)
  const dirty = text !== original

  useEffect(() => {
    onDirtyChange(dirty)
    return () => onDirtyChange(false)
  }, [dirty, onDirtyChange])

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

  if (error) return <div className="empty">{error}</div>

  return (
    <div className="file-pane">
      <div className="file-head">
        <strong>{rel}</strong>
        {dirty && <span className="muted">수정됨</span>}
        <button className="primary" disabled={!dirty || saving} onClick={save}>저장 (Ctrl+S)</button>
        <button disabled={!dirty} onClick={() => setText(original)}>되돌리기</button>
      </div>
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
    </div>
  )
}
