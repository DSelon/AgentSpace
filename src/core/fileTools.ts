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

/** 파일 쓰기 도구의 입력에서 대상 경로를 꺼낸다. 해당 없으면 undefined. */
export function extractToolFilePath(toolName: string, toolInput: unknown): string | undefined {
  if (!isFileWriteTool(toolName)) return undefined
  if (typeof toolInput !== 'object' || toolInput === null) return undefined
  const value = (toolInput as Record<string, unknown>)[FILE_TOOL_FIELDS[toolName]]
  return typeof value === 'string' && value.length > 0 ? value : undefined
}
