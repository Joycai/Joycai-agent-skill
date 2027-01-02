import './styles/tokens.css'
import './styles/ui.css'
import './styles/layout.css'
import './styles/sidebar.css'
import './styles/catalog.css'
import './styles/assistant.css'
import './styles/modals.css'
import './styles/settings.css'
import './styles/batch.css'
import './styles/documents.css'
import './styles/responsive.css'
import './styles/a11y.css'
import { THEME_INIT_SCRIPT } from './theme'

export const metadata = {
  title: 'Framebase · 图像工作台',
  description: '本地参考图项目样本库',
}

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <head>
        <meta name="color-scheme" content="light dark" />
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body>{children}</body>
    </html>
  )
}
