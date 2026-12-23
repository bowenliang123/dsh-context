import de from './i18n/de.json'
import en from './i18n/en.json'
import es from './i18n/es.json'
import fr from './i18n/fr.json'
import ja from './i18n/ja.json'
import pt from './i18n/pt.json'
import ru from './i18n/ru.json'
import zh from './i18n/zh.json'

export type DictKey = keyof typeof zh
export type Translate = (key: string, params?: Record<string, string | number>) => string

export const DICT_ZH = zh
export const DICT_DE = de satisfies Record<DictKey, string>
export const DICT_EN = en satisfies Record<DictKey, string>
export const DICT_ES = es satisfies Record<DictKey, string>
export const DICT_FR = fr satisfies Record<DictKey, string>
export const DICT_JA = ja satisfies Record<DictKey, string>
export const DICT_PT = pt satisfies Record<DictKey, string>
export const DICT_RU = ru satisfies Record<DictKey, string>

export const DICTS = { de: DICT_DE, en: DICT_EN, es: DICT_ES, fr: DICT_FR, ja: DICT_JA, pt: DICT_PT, ru: DICT_RU, zh: DICT_ZH }
