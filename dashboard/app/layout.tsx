import './style.css'
import './picker.css'

export const metadata = {
  title: 'Framebase · 图像工作台',
  description: '本地参考图项目样本库',
}
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  )
}
