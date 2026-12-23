import type { Translate } from './i18n'

const FORM_KEYS: ReadonlySet<string> = new Set(['instructions', 'catalog', 'snapshot', 'notice', 'relay', 'recall', 'context'])

const MODE_KEYS: ReadonlySet<string> = new Set(['plan.on', 'plan.off'])

const ORIGIN_KEYS = new Map<string, string>([
  ['project-dsh', 'ov.skills.src.project'],
  ['project-agents', 'ov.skills.src.project'],
  ['user-dsh', 'ov.skills.src.user'],
  ['user-agents', 'ov.skills.src.user'],
  ['bundled', 'ov.skills.src.bundled'],
  ['custom', 'skill.src.custom'],
  ['runtime', 'skill.src.runtime'],
])

export function formLabelOf(t: Translate, form: string | undefined): string {
  return t(`form.${form !== undefined && FORM_KEYS.has(form) ? form : 'context'}`)
}

export function modeLabelOf(t: Translate, name: string | undefined): string {
  if (name === undefined) return 'ev.mode.?'
  return MODE_KEYS.has(name) ? t(`ev.mode.${name}`) : name
}

export function skillOriginLabel(t: Translate, source: string | undefined): string {
  if (source === undefined || source === '') return ''
  const key = ORIGIN_KEYS.get(source)
  return key !== undefined ? t(key) : source
}
