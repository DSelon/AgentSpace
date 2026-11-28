import path from 'node:path'

/** root 안쪽(root 자신 포함)의 경로인지 */
export function isInside(root: string, target: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(target))
  if (rel === '') return true
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)
}

/** 렌더러가 보낸 상대 경로를 프로젝트 안쪽 절대 경로로 변환. 밖으로 나가면 예외. */
export function resolveInside(root: string, rel: string): string {
  if (rel.includes('\0')) throw new Error('잘못된 경로입니다.')
  if (path.isAbsolute(rel)) throw new Error('프로젝트 폴더 밖의 경로는 사용할 수 없습니다.')
  const abs = path.resolve(root, rel)
  if (!isInside(root, abs)) throw new Error('프로젝트 폴더 밖의 경로는 사용할 수 없습니다.')
  return abs
}

/** 에이전트 도구가 준 경로(절대/상대)를 프로젝트 상대 경로('/' 구분)로. 프로젝트 밖이거나 루트 자신이면 undefined. */
export function toProjectRel(root: string, p: string): string | undefined {
  const abs = path.resolve(root, p)
  if (!isInside(root, abs)) return undefined
  const rel = path.relative(path.resolve(root), abs)
  if (rel === '') return undefined
  return rel.split(path.sep).join('/')
}

/** Claude Code가 transcript 폴더 이름을 만드는 규칙: 영숫자가 아닌 모든 문자를 '-'로 */
export function encodeCwd(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, '-')
}

/** 200자를 넘으면 Claude Code가 이름을 잘라 해시를 붙이므로, 앞 200자 일치로 후보를 찾는다 */
export function matchesProjectDirName(dirName: string, cwd: string): boolean {
  const encoded = encodeCwd(cwd)
  if (encoded.length <= 200) return dirName === encoded
  return dirName.startsWith(encoded.slice(0, 200))
}

const IGNORED_DIRS = new Set(['node_modules', '.git', 'out', 'dist', '.next', '.cache'])

/** 파일 트리가 내용을 미리 읽지 않고(펼칠 때 읽음), 변경 이력도 남기지 않는 큰 폴더 */
const HEAVY_DIRS = new Set(['node_modules', '.git'])
export const isHeavyDirName = (name: string): boolean => HEAVY_DIRS.has(name)
/** 경로(상대, '/' 구분)가 큰 폴더이거나 그 안인지 */
export const isHeavyRel = (rel: string): boolean => rel.split('/').some(isHeavyDirName)

/** 파일 감시에서 제외할 경로인지(상대 경로, '/' 구분) */
export function isIgnoredRel(rel: string): boolean {
  return rel.split('/').some((seg) => IGNORED_DIRS.has(seg))
}

/**
 * 마크다운의 이미지 src를 프로젝트 상대 경로로. md 파일 기준 상대 경로이며 '/'로 시작하면 프로젝트 루트 기준.
 * 외부 URL(http:, data:, file: 등)이나 '//' 형태는 undefined. 프로젝트 밖으로 나가는지는 호출 측(resolveInside)이 검사한다.
 */
export function resolveImageRel(mdRel: string, src: string): string | undefined {
  let clean = src.split(/[?#]/)[0]
  try {
    clean = decodeURIComponent(clean)
  } catch {
    /* 디코딩할 수 없으면 그대로 사용 */
  }
  clean = clean.split('\\').join('/')
  if (!clean || /^[a-z][a-z0-9+.-]*:/i.test(clean) || clean.startsWith('//')) return undefined
  const base = clean.startsWith('/') ? '' : path.posix.dirname(mdRel.split('\\').join('/'))
  return path.posix.normalize(path.posix.join(base, clean.replace(/^\/+/, '')))
}

/**
 * 마크다운 본문의 파일 경로(인라인 코드, 링크 href)가 가리킬 수 있는 프로젝트 상대 경로 후보. md 파일 폴더 기준 → 프로젝트 루트 기준 순서.
 * 해석 규칙은 resolveImageRel과 같고, 프로젝트 밖으로 나가는 후보는 뺀다.
 */
export function fileLinkCandidates(mdRel: string, target: string): string[] {
  const list = [resolveImageRel(mdRel, target), resolveImageRel('', target)]
  return [...new Set(list)].filter((r): r is string => r !== undefined && r !== '..' && !r.startsWith('../'))
}

/** 새 파일·폴더 이름이 쓸 수 없는 것이면 사유, 괜찮으면 undefined */
export function validateEntryName(name: string): string | undefined {
  if (name.trim() === '') return '이름을 입력하세요.'
  if (name === '.' || name === '..') return '쓸 수 없는 이름입니다.'
  if (/[\\/:*?"<>|\x00]/.test(name)) return '이름에 \ / : * ? " < > | 문자는 쓸 수 없습니다.'
  if (/[. ]$/.test(name)) return '이름은 점이나 공백으로 끝날 수 없습니다.'
  return undefined
}

/** 복사본 이름: 'a.txt' → 'a 복사.txt' → 'a 복사 2.txt'. taken이 true인 이름은 피한다 */
export function copyName(name: string, isDir: boolean, taken: (candidate: string) => boolean): string {
  const ext = isDir ? '' : path.extname(name)
  const base = name.slice(0, name.length - ext.length)
  for (let n = 1; ; n++) {
    const candidate = `${base} 복사${n === 1 ? '' : ` ${n}`}${ext}`
    if (!taken(candidate)) return candidate
  }
}
