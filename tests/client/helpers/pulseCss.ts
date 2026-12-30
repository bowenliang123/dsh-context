import {readFileSync} from 'node:fs'
import {join} from 'node:path'

export interface CssRule {
  selectors: string[]
  body: string
}

export function pulseCss(): string {
  return readFileSync(join(process.cwd(), 'src/client/styles/pulse.css'), 'utf8')
}

export function cssRulesOf(source: string): CssRule[] {
  return [...source.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(match => ({selectors: match[1].split(',').map(item => item.trim()), body: match[2]}))
}

export function pulseContainerRules(css: string): {query: string; rules: CssRule[]}[] {
  return [...css.matchAll(/@container pulse \(([^)]+)\) \{((?:[^{}]|\{[^{}]*\})*)\}/g)].map(match => ({query: match[1].trim(), rules: cssRulesOf(match[2])}))
}
