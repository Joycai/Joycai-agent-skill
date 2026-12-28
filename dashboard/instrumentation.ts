// Start after boot, including recovery before a browser visits the server.
// Never open the user's library when Next is generating production assets.
export async function register() {
  if (
    process.env.NEXT_RUNTIME === 'nodejs' &&
    process.env.NEXT_PHASE !== 'phase-production-build'
  ) {
    const { startRebuilder } = await import('./server/project/sync')
    startRebuilder()
  }
}
