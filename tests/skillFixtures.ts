export function skillContentBlock(name: string, body: string, dir = `/skills/${name}`): string {
  return [
    `<skill_content name="${name}">`,
    '<skill_resources>',
    `Base directory for this skill: ${dir}`,
    'Resolve relative paths mentioned by this skill against the base directory before using them.',
    '</skill_resources>',
    '',
    '<skill_instructions>',
    body,
    '</skill_instructions>',
    '</skill_content>',
  ].join('\n')
}
