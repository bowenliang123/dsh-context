import assert from 'node:assert/strict'
import {describe, test} from 'vitest'
import {parsePtcSdk, ptcSdkActiveOf, ptcSdkBlockText, ptcSdkSectionText, ptcSdkToolsModelOf, toolGuidanceSectionName, type PtcSdkTool} from '../../src/shared/ptcSdk'
import type {HeaderEpochContent, SystemPromptNode, SystemPromptSection} from '../../src/shared/types'

const BT = String.fromCharCode(96)
const BS = String.fromCharCode(92)
const fence = BT + BT + BT

function sdkWrap(tools: string): string {
  return `## Writing code for ${BT}run_code${BT}\n\n${fence}ts\ntype JsonValue = null\ndeclare function inspect(...values: unknown[]): void;\n${fence}\n\n${tools}`
}

function availBlock(name: string, desc: string, sig: string, blank = true): string {
  const sep = desc === '' ? '\n' : blank ? '\n\n' : '\n'
  return `Available ${BT}run_code${BT} tool ${BT}${name}${BT}:${sep}${desc !== '' ? `${desc}\n` : ''}${fence}ts\n${sig}\n${fence}`
}

function sys(seq: number, sections?: SystemPromptSection[], extra: Partial<SystemPromptNode> = {}): SystemPromptNode {
  return {seq, time: seq, tokens: 100, ...(sections !== undefined ? {sections} : {}), ...extra}
}

function byNameOf(tools: PtcSdkTool[], name: string): PtcSdkTool | undefined {
  return tools.find(t => t.name === name)
}

describe('ptcSdkActiveOf, toolGuidanceSectionName, section/block text', () => {
  test('folds active/retired/reset across system messages with position and seq tie-breaks and full tool section keys', () => {
    assert.equal(toolGuidanceSectionName('read'), 'tool:read')
    const a = sys(
      5,
      [
        {name: 'tools:sdk', state: 'active', contentIndex: 0},
        {name: 'tool:read', state: 'active', contentIndex: 1},
        {name: 'tool:', state: 'active', contentIndex: 2},
        {name: 'persona', state: 'active', contentIndex: 3},
      ],
      {position: 10},
    )
    const b = sys(8, [{name: 'tools:sdk', state: 'retired'}], {position: 20})
    const a2 = sys(6, [{name: 'tool:read', state: 'active', contentIndex: 4}], {position: 10})
    const act1 = ptcSdkActiveOf([b, a2, a])
    assert.equal(act1.sdk, undefined)
    assert.deepEqual(act1.toolSections.get('tool:read'), {sysSeq: 6, contentIndex: 4})
    assert.equal(act1.toolSections.has('tool:'), false)
    assert.equal(act1.toolSections.has('persona'), false)
    assert.equal(act1.toolSections.size, 1)

    const r = sys(30, [{name: 'tools:sdk', state: 'active'}], {reset: true})
    const act2 = ptcSdkActiveOf([r, a, b])
    assert.deepEqual(act2.sdk, {sysSeq: 30, contentIndex: undefined})
    assert.equal(act2.toolSections.size, 0)

    const r2 = sys(
      31,
      [
        {name: 'tools:sdk', state: 'active', contentIndex: 2},
        {name: 'tool:pwsh', state: 'active', contentIndex: 5},
      ],
      {reset: true},
    )
    const act3 = ptcSdkActiveOf([a, r2])
    assert.deepEqual(act3.sdk, {sysSeq: 31, contentIndex: 2})
    assert.deepEqual(act3.toolSections.get('tool:pwsh'), {sysSeq: 31, contentIndex: 5})

    const opaque = sys(40, undefined, {reset: true})
    const act4 = ptcSdkActiveOf([a, opaque])
    assert.equal(act4.sdk, undefined)
    assert.equal(act4.toolSections.size, 0)
    const empty = ptcSdkActiveOf([])
    assert.equal(empty.sdk, undefined)
    assert.equal(empty.toolSections.size, 0)
  })

  test('block/section text returns undefined only before content load and empty string for loaded missing/blank blocks', () => {
    const oddBlocks: Array<{text: string}> = [{text: '  SDK TEXT  '}, {text: '   '}, {} as {text: string}]
    const content: HeaderEpochContent = {tools: [], systemBlocks: oddBlocks}
    assert.equal(ptcSdkBlockText(undefined, 0), undefined)
    assert.equal(ptcSdkBlockText(content, undefined), undefined)
    assert.equal(ptcSdkBlockText(content, 99), '')
    assert.equal(ptcSdkBlockText(content, 2), '')
    assert.equal(ptcSdkBlockText({tools: []}, 0), '')
    assert.equal(ptcSdkBlockText(content, 1), '')
    assert.equal(ptcSdkBlockText(content, 0), 'SDK TEXT')

    const contents = new Map<number, HeaderEpochContent>([
      [10, content],
      [11, {tools: []}],
    ])
    assert.equal(ptcSdkSectionText(contents, undefined), undefined)
    assert.equal(ptcSdkSectionText(contents, {sysSeq: 10, contentIndex: undefined}), undefined)
    assert.equal(ptcSdkSectionText(contents, {sysSeq: 99, contentIndex: 0}), undefined)
    assert.equal(ptcSdkSectionText(contents, {sysSeq: 11, contentIndex: 0}), '')
    assert.equal(ptcSdkSectionText(contents, {sysSeq: 10, contentIndex: 1}), '')
    assert.equal(ptcSdkSectionText(contents, {sysSeq: 10, contentIndex: 0}), 'SDK TEXT')
  })
})

describe('parsePtcSdk Format A (Available run_code tool)', () => {
  test('parses real shape with escapes, JSDoc, exotic keys, nested objects, non-object args and tokens', () => {
    const readSig = [
      'tools.read: (args: {',
      '  /** Path to read, resolved by the filesystem backend. */',
      '  file_path: string;',
      '  /** 1-based first line to return. Defaults to 1. */',
      '  offset?: number;',
      '  limit: number;',
      '}) => Promise<string>',
    ].join('\n')
    const weirdSig = 'tools["my-tool"]: (args: { \'q:1\'?: string; "bad\\"q": number; "\\x41": boolean; "": string; noType: ; "noColon" }) => Promise<unknown>'
    const nestedSig =
      'tools.nested: (args: { /* comment with ; and : */ /** marker ) => Promise<fake> inside doc */ nested?: { a: number; b: string }; "semi;colon": \'x;y:1\' }) => Promise<Record<string, JsonValue>>'
    const nonObjSig = 'tools["odd-tool"]: (args: Record<string, JsonValue>) => Promise<string>'
    const emptyOutSig = 'tools.emptyOut: (args: {}) => Promise<>'
    const text = sdkWrap(
      [
        availBlock('read', 'Read file content', readSig),
        availBlock('my-tool', '\\# Escaped hash heading desc', weirdSig, false),
        availBlock('escapedBt', `${BS}${BT}Escaped backtick desc`, 'tools.escapedBt: (args: {x: string}) => Promise<number>'),
        availBlock('nested', '', nestedSig),
        availBlock('odd-tool', '', nonObjSig),
        availBlock('emptyOut', '   ', emptyOutSig),
      ].join('\n\n'),
    )
    const tools = parsePtcSdk(text)
    assert.deepEqual(
      tools.map(t => t.name),
      ['read', 'my-tool', 'escapedBt', 'nested', 'odd-tool', 'emptyOut'],
    )
    const read = byNameOf(tools, 'read')!
    assert.equal(read.binding, 'tools.read')
    assert.equal(read.description, 'Read file content')
    assert.equal(read.outputType, 'string')
    assert.deepEqual(read.params, [
      {name: 'file_path', typeText: 'string', optional: false, doc: 'Path to read, resolved by the filesystem backend.'},
      {name: 'offset', typeText: 'number', optional: true, doc: '1-based first line to return. Defaults to 1.'},
      {name: 'limit', typeText: 'number', optional: false},
    ])
    assert.ok(read.tokens > 0)
    const weird = byNameOf(tools, 'my-tool')!
    assert.equal(weird.binding, 'tools["my-tool"]')
    assert.equal(weird.description, '# Escaped hash heading desc')
    const nested = byNameOf(tools, 'nested')!
    assert.equal(nested.outputType, 'Record<string, JsonValue>')
    assert.deepEqual(
      nested.params?.map(p => p.name),
      ['nested', 'semi;colon'],
    )
    assert.equal(nested.description, undefined)
    assert.equal(byNameOf(tools, 'odd-tool')?.params, null)
    assert.equal(byNameOf(tools, 'odd-tool')?.outputType, 'string')
    assert.deepEqual(byNameOf(tools, 'emptyOut')?.params, [])
    assert.equal(byNameOf(tools, 'emptyOut')?.outputType, undefined)
    assert.equal(byNameOf(tools, 'escapedBt')?.description, '`Escaped backtick desc')
  })

  test('quoted space bindings and array/union/extra arg types kept with params null; only malformed signatures skipped', () => {
    const blocks = [
      availBlock('ok1', 'd1', 'tools.ok1: (args: {a: string}) => Promise<string>'),
      availBlock(`weird${BS}${BT}name`, 'd2', 'tools["custom-x"]: (args: {b: number}) => Promise<number>'),
      availBlock('', 'empty heading name', 'tools.empt: (args: {}) => Promise<unknown>'),
      `Available ${BT}run_code${BT} tool ${BT}nosig${BT}:\n\njust prose without code fence`,
      availBlock('nobinding', 'd', 'no colon marker here: (x: string) => Promise<string>'),
      availBlock('colonAt0', 'd', ': (args: {a: string}) => Promise<string>'),
      availBlock('wsbinding', 'd', 'tools.a b: (args: {a: string}) => Promise<string>'),
      availBlock('customprefix', 'd', 'custom.x: (args: {a: string}) => Promise<string>'),
      availBlock('trimmed', 'd', '   tools.trimmed   : (args: {a: string}) => Promise<string>'),
      availBlock('nopromise', 'd', 'tools.nop: (args: {a: string}) => string'),
      availBlock('noendgt', 'd', 'tools.noend: (args: {a: string}) => Promise<string'),
      availBlock('unclosedobj', 'd', 'tools.unclosed: (args: {a: string) => Promise<string>'),
      availBlock('junkafterobj', 'd', 'tools.junk: (args: {a: string} extra) => Promise<string>'),
      availBlock('arrayargs', 'd', 'tools.arr: (args: {a: string}[]) => Promise<string>'),
      availBlock('unionargs', 'd', 'tools.u: (args: {a: string} | {b: number}) => Promise<string>'),
      availBlock('promiseinsideobj', 'd', 'tools.pin: (args: {x: string; note: ") => Promise<"}) => Promise<string>'),
      availBlock('pinbad', 'd', 'tools.pinbad: (args: {x: string; note: ") => Promise<"}) => Foo<Bar>'),
      availBlock('emptyargsaftercolon', 'd', 'tools.ea: (args: ) => Promise<string>'),
      availBlock('nonobjargs', 'd', 'tools.nonobj: (args: string | null) => Promise<boolean>'),
      availBlock('emptyfence', 'd', '   '),
      availBlock('my tool', 'space binding tool', 'tools["my tool"]: (args: {q: number}) => Promise<Record<string, string>>'),
      availBlock('ok2', 'd9', 'tools.ok2: (args: {z: number}) => Promise<number>'),
    ].join('\n\n')
    const tools = parsePtcSdk(blocks)
    assert.deepEqual(
      tools.map(t => t.name),
      ['ok1', `weird${BT}name`, 'trimmed', 'junkafterobj', 'arrayargs', 'unionargs', 'promiseinsideobj', 'nonobjargs', 'my tool', 'ok2'],
    )
    assert.equal(byNameOf(tools, 'trimmed')?.binding, 'tools.trimmed')
    assert.equal(byNameOf(tools, `weird${BT}name`)?.binding, 'tools["custom-x"]')
    assert.equal(byNameOf(tools, 'my tool')?.binding, 'tools["my tool"]')
    assert.deepEqual(byNameOf(tools, 'my tool')?.params, [{name: 'q', typeText: 'number', optional: false}])
    for (const nullParamName of ['junkafterobj', 'arrayargs', 'unionargs', 'nonobjargs']) {
      assert.equal(byNameOf(tools, nullParamName)?.params, null, `${nullParamName} must keep card with params null`)
    }
    assert.deepEqual(
      byNameOf(tools, 'promiseinsideobj')?.params?.map(p => [p.name, p.typeText]),
      [
        ['x', 'string'],
        ['note', '") => Promise<"'],
      ],
    )
    assert.equal(byNameOf(tools, 'nonobjargs')?.outputType, 'boolean')
    assert.deepEqual(parsePtcSdk('plain prose with no sdk'), [])
  })

  test('ts fence closing is line-anchored so backticks inside JSDoc and string literal types do not truncate tool', () => {
    const sig = [
      'tools.bash: (args: {',
      '  /** Examples:',
      '   * ```ts',
      '   * const x = "```"',
      '   * ```',
      '   * Wrap examples in ```bash blocks */',
      '  command: string;',
      '  marker?: "```" | \'```\';',
      '}) => Promise<string>',
    ].join('\n')
    const text = sdkWrap(availBlock('bash', 'Runs shell snippets with ``` fences in prose', sig))
    const tools = parsePtcSdk(text)
    assert.equal(tools.length, 1)
    assert.equal(tools[0].name, 'bash')
    assert.equal(tools[0].outputType, 'string')
    assert.equal(tools[0].signature, sig)
    assert.deepEqual(tools[0].params, [
      {name: 'command', typeText: 'string', optional: false, doc: 'Examples: ```ts const x = "```" ``` Wrap examples in ```bash blocks'},
      {name: 'marker', typeText: '"```" | \'```\'', optional: true},
    ])
  })

  test('heading regex branches are disjoint and linear on huge backslash runs and escaped backticks', () => {
    const evil = `Available ${BT}run_code${BT} tool ${BT}${BS.repeat(30000)}`
    assert.deepEqual(parsePtcSdk(evil), [])
    const good = availBlock(`a${BS}${BT}b`, '', 'tools.ab: (args: {q: string}) => Promise<unknown>')
    assert.equal(parsePtcSdk(`${evil}\n${good}`)[0]?.name, `a${BT}b`)
  })
})

describe('parsePtcSdk Format B (ToolArgsMap) and precedence', () => {
  test('parses ToolArgsMap + ToolOutputMap with docs, optional flags, non-plain params null and default bindings', () => {
    const text = [
      'interface ToolArgsMap {',
      '/** Run a command */',
      'run_command: { command: string; timeout?: number };',
      '"my-tool"?: { path: string };',
      'arrParam: { x: string }[];',
      'unionParam: { a: string } | { b: number };',
      'recParam: Record<string, string>;',
      '// line comment inside interface',
      'plainParam: { z: string };',
      'badChunkNoColon',
      '}',
      'interface ToolOutputMap {',
      'run_command: { exitCode: number };',
      '}',
    ].join('\n')
    const tools = parsePtcSdk(text)
    assert.deepEqual(
      tools.map(t => t.name),
      ['run_command', 'my-tool', 'arrParam', 'unionParam', 'recParam', 'plainParam'],
    )
    assert.equal(tools[0].binding, 'tools.run_command')
    assert.equal(tools[0].description, 'Run a command')
    assert.deepEqual(tools[0].params, [
      {name: 'command', typeText: 'string', optional: false},
      {name: 'timeout', typeText: 'number', optional: true},
    ])
    assert.equal(tools[0].outputType, '{ exitCode: number }')
    assert.equal(tools[1].binding, 'tools["my-tool"]')
    assert.equal(tools[1].outputType, undefined)
    assert.ok(tools[1].signature.includes('Promise<unknown>'))
    assert.equal(tools[1].params?.[0]?.optional, false)
    assert.equal(tools[2].params, null)
    assert.equal(tools[3].params, null)
    assert.equal(tools[4].params, null)
    assert.deepEqual(tools[5].params, [{name: 'z', typeText: 'string', optional: false}])
  })

  test('handles missing braces, unclosed interfaces, precedence and empty maps', () => {
    assert.deepEqual(parsePtcSdk('interface ToolArgsMap'), [])
    assert.deepEqual(parsePtcSdk('interface ToolArgsMap { unclosed: string'), [])
    assert.deepEqual(parsePtcSdk('interface ToolArgsMap {}'), [])
    assert.equal(parsePtcSdk(`${availBlock('first', '', 'tools.first: (args: {}) => Promise<unknown>')}\ninterface ToolArgsMap { second: string }`)[0].name, 'first')
  })
})

describe('parsePtcSdk Python fallback', () => {
  test('ignores prose and non-Tools fences, parses class Tools Protocol async methods and # tools[...] subscripts', () => {
    assert.deepEqual(parsePtcSdk('Prose example: async def fake(x: str) -> str:\n    ...'), [])
    assert.deepEqual(parsePtcSdk(`${fence}python\nasync def orphan(x):\n${fence}`), [])
    assert.deepEqual(parsePtcSdk(`${fence}python\nclass ToolsHelper(Protocol):\n    async def notmatched(self):\n${fence}`), [])
    assert.deepEqual(parsePtcSdk(`${fence}python\nclass Tools(Protocol):\n    ...\n${fence}`), [])
    const classBody = [
      'class Tools(Protocol):',
      '    async def read_file(self, args: ReadFileArgs) -> str:',
      '',
      '        """Read a file from disk."""',
      '    async def write_file(self, args: WriteFileArgs) -> None:',
      "        '''Write content to a file'''",
      '    async def multi_doc(self, args: MultiArgs) -> int:',
      '        """First line of summary',
      '        More detail here',
      '        """',
      '    async def empty_doc(self, args: EmptyArgs) -> None:',
      '        """"""',
      '    async def bare_doc(self, args: BareArgs) -> None:',
      '        """Unclosed doc start',
      '    async def café(self, args: CafeArgs) -> str:',
      '        """Unicode method"""',
      '    async def 路径(self, args: PathArgs) -> str:',
      '    async def read_file(self, args: DuplicateArgs) -> int:',
      '    async def no_doc(self) -> Any:',
      '        ...',
      '    # plain comment that is not a subscript entry',
      '    # tools["my-tool"](args: MyToolArgs) -> MyOut',
      '    # tools["my-tool"](args: MyToolArgs2) -> MyOut2',
      '    # tools[""](args: EmptyName) -> O',
      `    # tools["a${String.fromCharCode(92)}"b"](args: Esc) -> O2`,
      '    # tools["read_file"](args: DupSub) -> O3',
      '    # tools["_hidden"](args: HArgs) -> HOut',
      'tools: Tools',
      '    async def tail_method(self, args: TailArgs) -> TailOut:',
    ]
    const pyBlocks = [[`${fence}python`, 'class Other:', '    pass', fence].join('\n'), [`${fence}py`, ...classBody, fence].join('\r\n')].join('\n\n')
    const tools = parsePtcSdk(pyBlocks)
    assert.deepEqual(
      tools.map(t => t.name),
      ['read_file', 'write_file', 'multi_doc', 'empty_doc', 'bare_doc', 'café', '路径', 'no_doc', 'my-tool', 'a"b', '_hidden', 'tail_method'],
    )
    assert.equal(tools[0].description, 'Read a file from disk.')
    assert.equal(tools[0].binding, 'tools.read_file')
    assert.equal(tools[0].params, null)
    assert.equal(tools[0].signature, 'async def read_file(self, args: ReadFileArgs) -> str:')
    assert.equal(tools[1].description, 'Write content to a file')
    assert.equal(tools[2].description, 'First line of summary')
    assert.equal(tools[3].description, undefined)
    assert.equal(tools[4].description, 'Unclosed doc start')
    assert.equal(tools[5].description, 'Unicode method')
    assert.equal(tools[5].binding, 'tools.café')
    assert.equal(tools[6].name, '路径')
    assert.equal(tools[6].description, undefined)
    assert.equal(tools[7].description, undefined)
    const subTool = tools[8]
    assert.equal(subTool.name, 'my-tool')
    assert.equal(subTool.binding, 'tools["my-tool"]')
    assert.equal(subTool.signature, 'tools["my-tool"](args: MyToolArgs) -> MyOut')
    assert.equal(subTool.params, null)
    assert.equal(subTool.description, undefined)
    assert.equal(tools[9].binding, 'tools["a\\"b"]')
    const hiddenSub = tools[10]
    assert.equal(hiddenSub.name, '_hidden')
    assert.equal(hiddenSub.binding, 'tools["_hidden"]')
    assert.equal(hiddenSub.signature, 'tools["_hidden"](args: HArgs) -> HOut')
    assert.equal(tools[11].name, 'tail_method')
    assert.equal(tools[11].description, undefined)
    assert.ok(tools[0].tokens > 0)
  })
})

describe('ptcSdkToolsModelOf', () => {
  const tools: PtcSdkTool[] = [
    {name: 'beta', binding: 'tools.beta', description: 'Alpha description', params: [], signature: 'sig-beta', tokens: 10},
    {name: 'alpha', binding: 'tools.alpha', params: null, signature: 'unique-signature-marker', tokens: 30},
    {name: 'gamma', binding: 'custom.gamma', params: [], signature: 'sig-g', tokens: 10},
  ]

  test('sorts by name, size and count with deterministic tie-breaks and sums exact shown tokens', () => {
    assert.deepEqual(
      ptcSdkToolsModelOf(tools, '', 'name', () => 0).shown.map(t => t.name),
      ['alpha', 'beta', 'gamma'],
    )
    assert.equal(ptcSdkToolsModelOf(tools, '', 'name', () => 0).shownTokens, 50)
    assert.deepEqual(
      ptcSdkToolsModelOf(tools, '', 'size', () => 0).shown.map(t => t.name),
      ['alpha', 'beta', 'gamma'],
    )
    let calls = 0
    const hitsOf = (n: string): number => {
      calls++
      return n === 'beta' ? 5 : n === 'gamma' ? 9 : 2
    }
    assert.deepEqual(
      ptcSdkToolsModelOf(tools, '', 'count', hitsOf).shown.map(t => t.name),
      ['gamma', 'beta', 'alpha'],
    )
    assert.equal(calls, tools.length)
    assert.deepEqual(
      ptcSdkToolsModelOf(tools, '', 'count', () => 3).shown.map(t => t.name),
      ['alpha', 'beta', 'gamma'],
    )
  })

  test('filters case-insensitively across name, binding, description and signature', () => {
    assert.deepEqual(
      ptcSdkToolsModelOf(tools, '  ALPHA desc ', 'name', () => 0).shown.map(t => t.name),
      ['beta'],
    )
    assert.deepEqual(
      ptcSdkToolsModelOf(tools, 'CUSTOM.GAMMA', 'name', () => 0).shown.map(t => t.name),
      ['gamma'],
    )
    assert.deepEqual(
      ptcSdkToolsModelOf(tools, 'unique-signature', 'name', () => 0).shown.map(t => t.name),
      ['alpha'],
    )
    assert.deepEqual(
      ptcSdkToolsModelOf(tools, 'SIG-BETA', 'name', () => 0).shown.map(t => t.name),
      ['beta'],
    )
    assert.deepEqual(
      ptcSdkToolsModelOf(tools, 'no-such-thing', 'size', () => 0),
      {shown: [], shownTokens: 0},
    )
  })

  test('filters by plugin source and tolerates entries without a plugin', () => {
    const sourced: PtcSdkTool[] = [{...tools[0], plugin: '@deepseek-ai/dsh-tool-fs'}, tools[1], {...tools[2], plugin: 'mcp:fs'}]
    assert.deepEqual(
      ptcSdkToolsModelOf(sourced, ' DSH-TOOL-FS ', 'name', () => 0).shown.map(t => t.name),
      ['beta'],
    )
    assert.deepEqual(
      ptcSdkToolsModelOf(sourced, 'mcp:fs', 'name', () => 0).shown.map(t => t.name),
      ['gamma'],
    )
    assert.deepEqual(
      ptcSdkToolsModelOf(sourced, 'fs', 'name', () => 0).shown.map(t => t.name),
      ['beta', 'gamma'],
    )
  })
})
