import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { DialogProvider } from './components/Dialogs'
import { resolveTheme } from './theme'
import './theme.css'
import './styles/index.css'

// 설정을 받기 전에도 깜빡임 없이 OS(=저장된 테마가 반영된 nativeTheme) 기준으로 먼저 적용한다.
document.documentElement.dataset.theme = resolveTheme('system')

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <DialogProvider>
      <App />
    </DialogProvider>
  </StrictMode>
)
