/** IPC로 넘어온 오류 문구 앞에 붙는 'Error invoking remote method ...' 접두를 뗀다 */
export function stripIpcError(message: string): string {
  return message.replace(/^Error invoking remote method '[^']*': (Error: )?/, '')
}
