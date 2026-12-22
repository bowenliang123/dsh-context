export function registerBlind(tools) {
  const disposer = tools.register({ name: 'blind_tool' })
  return disposer
}
