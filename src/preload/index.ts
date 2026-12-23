import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { API_METHODS, EVENT_CHANNEL, type Api } from '../shared/api'
import type { PushEvent } from '../shared/types'

const invoke = Object.fromEntries(
  API_METHODS.map((method) => [method, (...args: unknown[]) => ipcRenderer.invoke(method, ...args)])
)

const api = {
  ...invoke,
  onEvent(cb: (e: PushEvent) => void): () => void {
    const listener = (_event: unknown, e: PushEvent): void => cb(e)
    ipcRenderer.on(EVENT_CHANNEL, listener)
    return () => ipcRenderer.removeListener(EVENT_CHANNEL, listener)
  },
  pathForFile: (file: File): string => webUtils.getPathForFile(file)
} as unknown as Api

contextBridge.exposeInMainWorld('api', api)
