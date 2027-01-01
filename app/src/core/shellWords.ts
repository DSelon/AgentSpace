/**
 * 셸 명령 문자열(posix·PowerShell)을 단순 명령의 낱말 목록으로 나눈다. 따옴표·heredoc·주석·명령 치환을 셸처럼 읽는다.
 */
export type ShellKind = 'posix' | 'powershell'

export interface Word {
  text: string
  /** 변수·명령 치환이 있어 실행 전에는 값을 알 수 없음 */
  dynamic: boolean
}

const HEREDOC = /^<<-?\s*(['"]?)([^\s'";|&<>()]+)\1/

/** at(줄 시작)부터 heredoc 본문들을 건너뛴 다음 위치 */
function skipHeredocs(src: string, at: number, ends: string[]): number {
  let i = at
  while (ends.length > 0 && i < src.length) {
    const end = src.indexOf('\n', i)
    const stop = end < 0 ? src.length : end
    if (src.slice(i, stop).trim() === ends[0]) ends.shift()
    i = stop + 1
  }
  return i
}

/**
 * at의 '"'부터가 통째로 "$(cat <<EOF … EOF)"이고 본문이 실행 전에 확정되면(구분자에 따옴표, 또는 본문에 $·백틱·백슬래시 없음)
 * 본문과 닫는 따옴표 다음 위치
 */
function catHeredoc(src: string, at: number): { text: string; end: number } | undefined {
  const open = /^"\$\(cat[ \t]+<<(-?)[ \t]*(['"]?)([^\s'";|&<>()\\]+)\2[ \t]*\r?\n/.exec(src.slice(at))
  if (!open) return undefined
  const [head, dash, quote, delimiter] = open
  const lines: string[] = []
  for (let i = at + head.length; i < src.length; ) {
    const stop = src.indexOf('\n', i)
    if (stop < 0) return undefined
    let line = src.slice(i, stop).replace(/\r$/, '')
    if (dash) line = line.replace(/^\t+/, '')
    i = stop + 1
    if (line !== delimiter) {
      lines.push(line)
      continue
    }
    // 끝 줄 뒤에는 )" 만 오고 낱말이 거기서 끝나야 한다
    const close = /^\s*\)"(?=$|[\s;|&<>)])/.exec(src.slice(i))
    const text = lines.join('\n').replace(/\n+$/, '')
    if (!close || (!quote && /[$`\\]/.test(text))) return undefined
    return { text, end: i + close[0].length }
  }
  return undefined
}

/** 명령 하나의 리다이렉션·연결 정보 */
export interface CommandMeta {
  redirected?: boolean
  muted?: boolean
  after?: '||' | '&&'
}

/** 명령 문자열을 단순 명령(낱말 목록)들로 나눈다. $( ) 안의 명령도 따로 담는다. info: 명령별 리다이렉션·연결. captured: 치환 안 */
export function splitCommands(src: string, shell: ShellKind, info = new Map<Word[], CommandMeta>(), captured = false): Word[][] {
  const out: Word[][] = []
  const ps = shell === 'powershell'
  const escape = ps ? '`' : '\\'
  let words: Word[] = []
  let word: Word | undefined
  let redirect = false // 다음 낱말은 리다이렉션 대상
  let fileTo: 'out' | 'err' | undefined // 다음 낱말이 리다이렉션 대상인 흐름
  let meta: CommandMeta = {}
  let operator = ''
  let pipeline: CommandMeta[] = []
  const heredocs: string[] = []
  let i = 0
  const add = (s: string): void => {
    word ??= { text: '', dynamic: false }
    word.text += s
  }
  const endWord = (): void => {
    if (!word) return
    if (!redirect) words.push(word)
    else if (fileTo) {
      if (!/^(\/dev\/null|nul|\$null)$/i.test(word.text)) meta.redirected = true
      else if (fileTo === 'out') meta.redirected = true
      else meta.muted = true
    }
    redirect = false
    word = undefined
  }
  const endCommand = (op = ''): void => {
    endWord()
    redirect = false
    fileTo = undefined
    if (words.length > 0) {
      out.push(words)
      if (captured) meta.redirected = true
      if (operator === '||' || operator === '&&') meta.after = operator
      // 파이프 끝을 파일로 보내면 앞 명령의 출력도 파일로 간다
      pipeline.push(meta)
      if (op !== '|') {
        if (meta.redirected) for (const m of pipeline) m.redirected = true
        pipeline = []
      }
      info.set(words, meta)
      operator = op
    } else if (op !== '\n') operator = op
    meta = {}
    words = []
  }
  /** from의 '(' 와 짝이 되는 ')' 위치(따옴표 안은 건너뜀) */
  const closing = (from: number): number => {
    let depth = 0
    let quote = ''
    const bodies: string[] = [] // 본문을 건너뛸 heredoc의 끝 낱말
    for (let k = from; k < src.length; k++) {
      const c = src[k]!
      if (quote) {
        if (c === escape && quote === '"') k++
        else if (c === quote) quote = ''
      } else if (!ps && c === '<' && src[k + 1] === '<' && src[k + 2] !== '<') {
        const m = HEREDOC.exec(src.slice(k))
        if (m) bodies.push(m[2]!)
        k += m ? m[0].length - 1 : 1
      } else if (c === '\n' && bodies.length > 0) {
        // heredoc 본문의 따옴표·괄호는 치환의 짝이 아니다
        k = skipHeredocs(src, k + 1, bodies) - 1
      } else if (c === escape) k++
      else if (c === '"' || c === "'") quote = c
      else if (c === '(') depth++
      else if (c === ')' && --depth === 0) return k
    }
    return src.length
  }
  /** 치환($(...), `...`, $name)이면 읽고 true */
  const substitution = (): boolean => {
    const c = src[i]!
    if (c === '$' && src[i + 1] === '(') {
      const end = closing(i + 1)
      out.push(...splitCommands(src.slice(i + 2, end), shell, info, true))
      add('')
      word!.dynamic = true
      i = end + 1
      return true
    }
    if (!ps && c === '`') {
      const end = src.indexOf('`', i + 1)
      const stop = end < 0 ? src.length : end
      out.push(...splitCommands(src.slice(i + 1, stop), shell, info, true))
      add('')
      word!.dynamic = true
      i = stop + 1
      return true
    }
    if (c === '$' && /[A-Za-z_{0-9@*?]/.test(src[i + 1] ?? '')) {
      add(c)
      word!.dynamic = true
      i++
      return true
    }
    return false
  }

  while (i < src.length) {
    const c = src[i]!
    // 낱말 전체(또는 --이름= 의 값 전체)가 cat heredoc이면 본문이 곧 그 글자다
    const doc = !ps && c === '"' && (!word || /^--[\w-]+=$/.test(word.text)) ? catHeredoc(src, i) : undefined
    if (doc) {
      add(doc.text)
      i = doc.end
      continue
    }
    // PowerShell here-string: @' ... '@
    if (ps && c === '@' && (src[i + 1] === "'" || src[i + 1] === '"')) {
      const q = src[i + 1]!
      const end = src.indexOf(`\n${q}@`, i + 2)
      const stop = end < 0 ? src.length : end
      add(src.slice(i + 2, stop).replace(/^\r?\n/, '').replace(/\r$/, ''))
      if (q === '"' && /\$/.test(word!.text)) word!.dynamic = true
      i = end < 0 ? src.length : end + 3
    } else if (c === "'") {
      let k = i + 1
      let text = ''
      while (k < src.length) {
        if (src[k] === "'") {
          if (ps && src[k + 1] === "'") {
            text += "'"
            k += 2
            continue
          }
          break
        }
        text += src[k++]
      }
      add(text)
      i = k + 1
    } else if (c === '"') {
      add('')
      i++
      while (i < src.length && src[i] !== '"') {
        const d = src[i]!
        if (d === escape && (ps || /[$`"\\\n]/.test(src[i + 1] ?? ''))) {
          if (src[i + 1] !== '\n') add(src[i + 1] ?? '')
          i += 2
        } else if (!substitution()) {
          add(d)
          i++
        }
      }
      // PowerShell의 "" 는 따옴표 글자
      if (ps && src[i + 1] === '"') add('"')
      i++
    } else if (c === escape) {
      if (src[i + 1] !== '\n' && src[i + 1] !== '\r') add(src[i + 1] ?? '')
      i += src[i + 1] === '\r' ? 3 : 2
    } else if (substitution()) {
      continue
    } else if (c === '#' && !word) {
      while (i < src.length && src[i] !== '\n') i++
    } else if (!ps && c === '<' && src[i + 1] === '<' && src[i + 2] !== '<') {
      const m = HEREDOC.exec(src.slice(i))
      endWord()
      if (m) heredocs.push(m[2]!)
      i += m ? m[0].length : 2
    } else if (c === '>' || c === '<') {
      const fd = word && /^(\d+|\*)$/.test(word.text) ? word.text : undefined
      if (fd) word = undefined
      const stream = c !== '>' || src[i + 1] === '&' ? undefined : fd === '2' ? 'err' : 'out'
      endWord()
      i++
      while (src[i] === '>' || src[i] === '<') i++
      if (src[i] === '&') {
        i++
        while (/[\d-]/.test(src[i] ?? '')) i++
      } else {
        redirect = true
        fileTo = stream
      }
    } else if (c === '\n') {
      endCommand('\n')
      i++
      i = skipHeredocs(src, i, heredocs) // heredoc 본문은 명령이 아니다
    } else if (c === ';' || c === '|' || c === '&' || c === '(' || c === ')' || c === '{' || c === '}') {
      let op = c
      if ((c === '{' || c === '}') && (word || !/\s|^$/.test(src[i + 1] ?? ''))) {
        add(c)
      } else {
        if ((c === '|' || c === '&') && src[i + 1] === c) op += c
        endCommand(op)
      }
      i += op.length
    } else if (/\s/.test(c)) {
      endWord()
      i++
    } else {
      add(c)
      i++
    }
  }
  endCommand()
  return out
}

const PREFIXES = new Set(['then', 'do', 'else', 'if', 'elif', 'while', '!', 'time', 'nohup', 'exec', 'env', 'command', 'call', 'stdbuf', 'winpty'])

/** 앞의 환경변수 대입·timeout 같은 접두어를 뺀 [명령, ...인자] */
export function stripPrefixes(words: Word[]): Word[] {
  let i = 0
  while (i < words.length) {
    const w = words[i]!.text
    if (/^[A-Za-z_]\w*=/.test(w) || PREFIXES.has(w)) i++
    else if (/^\$[\w:]+$/.test(w) && words[i + 1]?.text === '=') i += 2
    else if (w === 'timeout') {
      i++
      while (words[i]?.text.startsWith('-')) i += /^(-k|-s|--kill-after|--signal)$/.test(words[i]!.text) ? 2 : 1
      i++ // 시간
    } else break
  }
  return words.slice(i)
}
