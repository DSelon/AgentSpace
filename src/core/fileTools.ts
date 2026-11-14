/** 파일을 쓰는 Claude Code 내장 도구와 경로 입력 필드 */
const FILE_TOOL_FIELDS: Record<string, string> = {
  Write: 'file_path',
  Edit: 'file_path',
  MultiEdit: 'file_path',
  NotebookEdit: 'notebook_path'
}

export function isFileWriteTool(toolName: string): boolean {
  return Object.prototype.hasOwnProperty.call(FILE_TOOL_FIELDS, toolName)
}

/** 파일을 읽는 도구와 경로 입력 필드. Grep/Glob의 path는 디렉토리일 수 있어 호출 측이 파일인지 확인한다. */
const FILE_READ_FIELDS: Record<string, { field: string; mustBeFile: boolean }> = {
  Read: { field: 'file_path', mustBeFile: false },
  Grep: { field: 'path', mustBeFile: true },
  Glob: { field: 'path', mustBeFile: true }
}

export interface ToolFileTarget {
  path: string
  access: 'read' | 'write'
  /** true이면 실제로 파일을 가리킬 때만 표시 대상(디렉토리 검색은 제외) */
  mustBeFile: boolean
}

/** 파일을 읽거나 쓰는 도구 호출의 대상 경로와 접근 종류. 해당 없으면 undefined. */
export function extractToolTarget(toolName: string, toolInput: unknown): ToolFileTarget | undefined {
  const write = extractToolFilePath(toolName, toolInput)
  if (write !== undefined) return { path: write, access: 'write', mustBeFile: false }
  if (!Object.prototype.hasOwnProperty.call(FILE_READ_FIELDS, toolName)) return undefined
  if (typeof toolInput !== 'object' || toolInput === null) return undefined
  const { field, mustBeFile } = FILE_READ_FIELDS[toolName]
  const value = (toolInput as Record<string, unknown>)[field]
  return typeof value === 'string' && value.length > 0 ? { path: value, access: 'read', mustBeFile } : undefined
}

/** 파일 쓰기 도구의 입력에서 대상 경로를 꺼낸다. 해당 없으면 undefined. */
export function extractToolFilePath(toolName: string, toolInput: unknown): string | undefined {
  if (!isFileWriteTool(toolName)) return undefined
  if (typeof toolInput !== 'object' || toolInput === null) return undefined
  const value = (toolInput as Record<string, unknown>)[FILE_TOOL_FIELDS[toolName]]
  return typeof value === 'string' && value.length > 0 ? value : undefined
}
