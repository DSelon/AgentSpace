import { useCallback, useEffect, useRef, useState } from 'react'
import { mediaKind, mediaUrl } from '../../core/media'
import { normalizeEol, restoreEol } from '../fold'
import { formatSize } from '../format'
import { isMarkdownFile } from '../markdown'
import { toggleTask as toggleTaskAt } from '../mdTasks'
import { CodeView } from './CodeView'
import { useDialogs } from './Dialogs'
import { Icon } from './Icons'
import { ImageViewer } from './ImageViewer'
import { Markdown } from './Markdown'

interface Props {
  rel: string
  /** 파일 변경 알림 횟수. 편집 중이 아니면 바뀔 때 다시 읽는다. */
  version: number
  dark: boolean
  /** 저장하지 않은 변경 여부 알림(탭 표시, 닫기 경고용) */
  onDirtyChange(rel: string, dirty: boolean): void
  /** 코드 파일을 새로 열 때 괄호 구간을 접어 둘지(모든 탭이 같은 값) */
  foldDefault: boolean
  onToggleFold(): void
  /** md 본문의 파일 링크로 파일 탭 열기 */
  onOpenFile(rel: string): void
}

export function FilePane({ rel, version, dark, onDirtyChange, foldDefault, onToggleFold, onOpenFile }: Props) {
  const api = window.api
  const { notify } = useDialogs()
  const [original, setOriginal] = useState('')
  const [text, setText] = useState('')
  const [error, setError] = useState<string>()
  const [saving, setSaving] = useState(false)
  const isMd = isMarkdownFile(rel)
  const media = mediaKind(rel)
  const [mode, setMode] = useState<'view' | 'edit'>('view')
  const [loaded, setLoaded] = useState(false)
  const [mediaFailed, setMediaFailed] = useState(false)
  useEffect(() => setMediaFailed(false), [rel, version])
  const [mediaBase, setMediaBase] = useState<string>()
  useEffect(() => {
    if (media && !mediaBase) void api.mediaBase().then(setMediaBase)
  }, [api, media, mediaBase])
  // 디스크 용량. 파일이 바뀌면(저장·외부 변경) 다시 조회하고, 늦게 온 이전 응답은 버린다.
  const [size, setSize] = useState<number>()
  useEffect(() => {
    let stale = false
    void api.fileSize(rel).then((n) => {
      if (!stale) setSize(n)
    })
    return () => {
      stale = true
    }
  }, [api, rel, version])
  // 편집 버퍼는 LF로 맞추고, 저장할 때 원래 줄바꿈(CRLF 등)으로 되돌린다.
  const eol = useRef('\n')
  const dirty = text !== original

  useEffect(() => {
    onDirtyChange(rel, dirty)
    return () => onDirtyChange(rel, false)
  }, [rel, dirty, onDirtyChange])

  const load = useCallback(() => {
    if (media) return // 미디어는 텍스트로 읽지 않는다
    void api.readFile(rel).then((r) => {
      if (r.ok) {
        const n = normalizeEol(r.content)
        eol.current = n.eol
        setError(undefined)
        setOriginal(n.text)
        setText(n.text)
        setLoaded(true)
      } else {
        setError(r.message)
      }
    })
  }, [api, rel, media])

  useEffect(() => {
    if (!dirty) load()
    // 편집 중(dirty)에는 외부 변경으로 덮어쓰지 않는다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rel, version])

  const save = (): void => {
    if (!dirty || saving) return
    setSaving(true)
    void api
      .writeFile(rel, restoreEol(text, eol.current))
      .then(() => setOriginal(text))
      .catch((e: Error) => notify(e.message))
      .finally(() => setSaving(false))
  }

  // 체크박스 토글: 디스크의 최신 내용을 읽어 그 줄만 바꿔 저장한다. 읽어 둔 내용과 다르면(외부 변경) 저장하지 않고 새로 불러온다.
  const toggleTask = (n: number): void => {
    if (saving) return
    setSaving(true)
    void (async () => {
      const r = await api.readFile(rel)
      if (!r.ok) throw new Error(r.message)
      const disk = normalizeEol(r.content)
      if (disk.text !== original) {
        eol.current = disk.eol
        setOriginal(disk.text)
        setText(disk.text)
        notify('파일이 다른 곳에서 바뀌어 새로 불러왔습니다. 다시 눌러 주세요.')
        return
      }
      const next = toggleTaskAt(disk.text, n)
      if (next === undefined) return
      await api.writeFile(rel, restoreEol(next, eol.current))
      setOriginal(next)
      setText(next)
    })()
      .catch((e: Error) => notify(e.message))
      .finally(() => setSaving(false))
  }

  const fileName = (
    <div className="file-name">
      <strong title={rel}>{rel}</strong>
      {size !== undefined && <span className="file-size">{formatSize(size)}</span>}
    </div>
  )

  if (media) {
    const src = mediaBase ? mediaUrl(mediaBase, rel, version) : undefined
    return (
      <div className="file-pane">
        <div className="file-head">{fileName}</div>
        {src === undefined ? null : mediaFailed ? (
          <div className="media-view"><div className="media-error"><Icon name="alert" size={24} /><div>이 파일은 재생·표시할 수 없습니다.</div></div></div>
        ) : media === 'image' ? (
          <ImageViewer key={src} src={src} alt={rel} onError={() => setMediaFailed(true)} />
        ) : (
          <div className="media-view" key={src}>
            {media === 'video' ? <video src={src} controls onError={() => setMediaFailed(true)} /> : <audio src={src} controls onError={() => setMediaFailed(true)} />}
          </div>
        )}
      </div>
    )
  }

  if (error) return <div className="empty"><Icon name="file" size={28} />{error}</div>

  return (
    <div className="file-pane">
      <div className="file-head">
        {fileName}
        {isMd && (
          <div className="seg">
            <button className={mode === 'view' ? 'on' : ''} title="보기" aria-label="보기" onClick={() => setMode('view')}><Icon name="eye" /></button>
            <button className={mode === 'edit' ? 'on' : ''} title="편집" aria-label="편집" onClick={() => setMode('edit')}><Icon name="pencil" /></button>
          </div>
        )}
        {!isMd && (
          <button className={foldDefault ? 'icon-btn fold-toggle on' : 'icon-btn fold-toggle'} title={foldDefault ? '파일을 열 때 코드 블록을 접어서 표시 (켜짐)' : '파일을 열 때 코드 블록을 접어서 표시 (꺼짐)'} aria-label="파일을 열 때 코드 블록 접어서 표시" aria-pressed={foldDefault} onClick={onToggleFold}>
            <Icon name={foldDefault ? 'fold' : 'unfold'} />
          </button>
        )}
        <button className="icon-btn" title="되돌리기" aria-label="되돌리기" disabled={!dirty} onClick={() => setText(original)}><Icon name="undo" /></button>
        <button className="primary" title="저장 (Ctrl+S)" disabled={!dirty || saving} onClick={save}><Icon name="save" />저장</button>
      </div>
      {!isMd ? (
        <CodeView rel={rel} text={text} onChange={setText} onSave={save} foldDefault={foldDefault} loaded={loaded} />
      ) : mode === 'view' ? (
        <div className="md-scroll"><Markdown source={text} mdRel={rel} dark={dark} onOpenFile={onOpenFile} onToggleTask={dirty ? undefined : toggleTask} /></div>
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
