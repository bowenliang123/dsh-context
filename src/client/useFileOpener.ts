import { useEffect, useMemo, useState } from 'react'
import { canOpenPathsOf, openPathVia, type ClientCtx } from './services'

export function useFileOpener(ctx: ClientCtx): ((path: string) => void) | undefined {
  const [canOpenPaths, setCanOpenPaths] = useState(false)
  useEffect(() => {
    let live = true
    void canOpenPathsOf(ctx).then((can) => { if (live) setCanOpenPaths(can) })
    return () => { live = false }
  }, [ctx])
  return useMemo(() => (canOpenPaths ? openPathVia(ctx) : undefined), [canOpenPaths, ctx])
}
