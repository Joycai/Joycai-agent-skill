import { connect } from './storage/db.ts'
import { register } from './project/sync.ts'
if (process.argv.length !== 3) throw Error('用法：pnpm connect "项目根目录"')
const db = connect()
try {
  const id = await register(db, process.argv[2])
  console.log('已登记本机项目，打开或刷新应用查看。', id)
} finally {
  db.close()
}
