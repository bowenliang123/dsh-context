import type {Category, ContextHeaders, ContextTimeline, SkillInfo} from '../../shared/types'
import type {CallSubCalls} from '../ptcSubCalls'
import type {AttachmentOpener, ContentFetcher, ConversationNodeLike, HeaderFetcher, ImageLoader} from '../services'
import type {DeltaFetcher, DetailState} from '../timelineSource'
import type {CatFocus} from './browserHelpers'

export type ToolSourcesFetcher = (names: readonly string[]) => Promise<ReadonlyMap<string, string> | null>

export interface ContextBrowserProps {
  locale?: string
  data: ContextTimeline
  headers: ContextHeaders | null
  convNodes?: readonly ConversationNodeLike[]
  fetchContent?: ContentFetcher
  fetchHeader?: HeaderFetcher
  fetchDelta?: DeltaFetcher
  fetchCallInner?: (callId: string, cutSeq: number) => Promise<CallSubCalls | null>
  previewSeq?: number | null
  pinSeq?: number | null
  dna?: boolean
  onDnaChange?: (on: boolean) => void
  delta?: boolean
  onDeltaChange?: (on: boolean) => void
  nodeFocus?: {step: number | 'live'; key: string; cat: Category | 'system' | 'tools'} | null
  onNodeFocusHandled?: () => void
  catFocus?: CatFocus | null
  onCatFocusHandled?: () => void
  hoverKey?: string | null
  onHoverKey?: (key: string | null) => void
  onOpenCat?: (cat: string | null) => void
  loadImage?: ImageLoader
  openAttachment?: AttachmentOpener
  detailState?: DetailState
  onDetailRetry?: () => void
  session?: string
  workspace?: string
  fetchSkills?: (cwd: string | undefined, sessionId: string | undefined) => Promise<ReadonlyMap<string, SkillInfo> | null>
  fetchToolSources?: ToolSourcesFetcher
  previewPath?: (path: string) => boolean
  openExternalPath?: (path: string) => void
}
