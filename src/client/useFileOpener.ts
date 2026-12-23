import { useEffect, useMemo, useState } from 'react'
import { previewAddressOf, type FileEntry } from './fileActivity'
import { canOpenPathsOf, openPathVia, openResourceVia, type ClientCtx } from './services'

export function useFileOpener(ctx: ClientCtx): ((path: string) => void) | undefined {
  const [canOpenPaths, setCanOpenPaths] = useState(false)
  useEffect(() => {
    let live = true
    void canOpenPathsOf(ctx).then(can => {
      if (live) setCanOpenPaths(can)
    })
    return () => {
      live = false
    }
  }, [ctx])
  return useMemo(() => (canOpenPaths ? openPathVia(ctx) : undefined), [canOpenPaths, ctx])
}

export function useFilePreview(ctx: ClientCtx, sessionId: string | undefined, workspace: string | undefined): ((entry: FileEntry) => boolean) | undefined {
  return useMemo(() => {
    const open = openResourceVia(ctx)
    if (open === undefined) return
    return (entry: FileEntry): boolean => {
      const address = previewAddressOf(entry.path, entry.form, entry.pattern, sessionId, workspace)
      return address !== undefined && open(address)
    }
  }, [ctx, sessionId, workspace])
}

export function usePathPreview(ctx: ClientCtx, sessionId: string | undefined, workspace: string | undefined): ((path: string) => boolean) | undefined {
  return useMemo(() => {
    const open = openResourceVia(ctx)
    if (open === undefined || sessionId === undefined || sessionId === '') return
    return (path: string): boolean => {
      const address = previewAddressOf(path, 'text', false, sessionId, workspace)
      return address !== undefined && open(address)
    }
  }, [ctx, sessionId, workspace])
}
