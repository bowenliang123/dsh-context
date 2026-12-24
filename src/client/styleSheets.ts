import { asRecord } from '../shared/decode'
import type { ClientCtx } from './dshFaces'
import { PLUGIN_NAME } from './meta'

const sheets = new Map<string, string>()

export function registerStyleSheet(path: string, css: string): void {
  sheets.set(path, css)
}

function nativeStylesHosted(ctx: ClientCtx): boolean {
  try {
    const modules = asRecord(ctx.get('modules'))
    if (modules === null) return false
    return typeof modules.subscribeModules === 'function' && typeof modules.activeRecords === 'function'
  } catch {
    return false
  }
}

export function installFallbackStyles(ctx: ClientCtx): void {
  if (nativeStylesHosted(ctx)) return
  const existing = new Map<string, HTMLStyleElement>()
  for (const tag of document.querySelectorAll<HTMLStyleElement>('style[data-plugin-css]')) {
    const tagId = tag.getAttribute('data-plugin-css')
    if (tagId !== null && tag.getAttribute('data-plugin') === PLUGIN_NAME) existing.set(tagId, tag)
  }
  for (const [path, css] of sheets) {
    const tagId = `${PLUGIN_NAME}/${path}`
    let tag = existing.get(tagId)
    if (tag === undefined) {
      tag = document.createElement('style')
      tag.dataset.plugin = PLUGIN_NAME
      tag.dataset.pluginCss = tagId
      document.head.appendChild(tag)
      existing.set(tagId, tag)
    }
    if (tag.textContent !== css) tag.textContent = css
  }
}
