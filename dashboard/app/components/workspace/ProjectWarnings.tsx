import { useState } from 'react'
import { live, type Snapshot } from '../../sync'
import { Disclosure } from '../ui'

export function ProjectWarnings({ snapshot }: { snapshot: Snapshot }) {
  const { id, fingerprint: known } = snapshot
  const [warnings, setWarnings] = useState(snapshot.warnings ?? [])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const count = snapshot.warningCount ?? warnings.length
  async function more() {
    setLoading(true)
    try {
      const next = await live<string[]>('warnings', {
        id,
        known,
        offset: warnings.length,
      })
      setWarnings([...warnings, ...next])
      setError('')
    } catch (e) {
      setError(e instanceof Error ? e.message : '读取失败')
    } finally {
      setLoading(false)
    }
  }
  return (
    <Disclosure className="sync-warnings" summary={`${count} 条项目提示`}>
      {warnings.map((text, n) => (
        <p key={n}>{text}</p>
      ))}
      {error && <p role="alert">{error}</p>}
      {warnings.length < count && (
        <button disabled={loading} className="textbtn" onClick={more}>
          {loading ? '正在读取…' : '查看更多提示'}
        </button>
      )}
    </Disclosure>
  )
}
