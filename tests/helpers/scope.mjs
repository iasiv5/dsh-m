export function makeScope(dir, opts = {}) {
  const name = opts.profile ?? 'web'
  return {
    profile: { name, kind: 'web', dir, source: opts.source ?? 'fallback' },
    namespace: opts.namespace ?? 'host',
  }
}

export function makeBinding(scope, channel, policy) {
  return { profile: scope.profile, namespace: scope.namespace, channel, policy }
}
