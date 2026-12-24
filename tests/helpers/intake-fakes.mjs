/** 变更受理测试假件（ADR-0043）：端口假件 + RecordingLadder（T5 通道写路径测试用）。 */

/** npm/GitHub 元数据端口假件：按 map 脚本回放，未编脚本即抛（防夹具静默走真网）。 */
export function scriptedNetPort(map) {
  return {
    npmLatest: (pkg) => Promise.resolve(map.latest?.[pkg] ?? (() => { throw new Error('scriptedNetPort: npmLatest 未编脚本 ' + pkg) })()),
    npmVersion: (pkg, v) => Promise.resolve(map.version?.[`${pkg}@${v}`] ?? { version: v, integrity: 'sha512-fake' }),
    npmTarballUrl: (pkg, v) => Promise.resolve(map.tarball?.[`${pkg}@${v}`] ?? `https://registry.npmjs.org/${pkg}/-/${v}.tgz`),
    githubLatestTag: (repo) => Promise.resolve(map.gh?.[repo] ?? (() => { throw new Error('scriptedNetPort: githubLatestTag 未编脚本 ' + repo) })()),
    precheck: () => Promise.resolve(null),
    packumentTimes: (pkg) => {
      const scripted = map.times?.[pkg]
      if (scripted === undefined) return Promise.reject(new Error('scriptedNetPort: packumentTimes 未编脚本 ' + pkg))
      return Promise.resolve(scripted)
    },
  }
}

/** 官方 pluginManager 端口假件：rows 为 listPlugins 回放，changes 依次回放写操作结果。 */
export function fakeManagerPort(rows = [], changes = []) {
  const calls = []
  const service = {
    listPlugins: async () => rows,
    setPluginEnabled: async (id, enabled) => { calls.push(['setPluginEnabled', id, enabled]); return changes.shift() ?? { application: 'restart-required' } },
    setBundleEnabled: async (name, enabled) => { calls.push(['setBundleEnabled', name, enabled]); return changes.shift() ?? { application: 'restart-required' } },
    installBundle: async (spec, o) => { calls.push(['installBundle', spec, o]); return changes.shift() ?? { application: 'restart-required' } },
    removeBundle: async (name) => { calls.push(['removeBundle', name]); return changes.shift() ?? { application: 'restart-required' } },
    listBundles: async () => [],
  }
  return { port: { get: () => service, ensure: async () => service }, calls, service }
}

/**
 * RecordingLadder（ADR-0043 决策 9 ②）：记录 ladder 调用序 ['install'|…, req] 并按 map
 * 回放结果（map[cmd] 为函数时以 req 调用，否则原样回放）；未编脚本即抛（防静默假绿）。
 * 通道写路径测试（host-api/tools/cli）经 createIntake + 本假件构造真 intake 后断言
 * calls[i][1].scope.profile.dir 等实参。
 */
export function recordingLadder(map = {}) {
  const calls = []
  const replay = (cmd, req) => {
    const scripted = map[cmd]
    if (typeof scripted === 'function') return Promise.resolve(scripted(req))
    if (scripted !== undefined) return Promise.resolve(scripted)
    return Promise.reject(new Error('recordingLadder: 未编脚本 ' + cmd))
  }
  const ladder = {
    install: async (req) => { calls.push(['install', req]); return replay('install', req) },
    upgrade: async (req) => { calls.push(['upgrade', req]); return replay('upgrade', req) },
    uninstall: async (req) => { calls.push(['uninstall', req]); return replay('uninstall', req) },
    setEnabled: async (req) => { calls.push(['set-enabled', req]); return replay('set-enabled', req) },
    selfUpgrade: async (req) => { calls.push(['self-upgrade', req]); return replay('self-upgrade', req) },
  }
  return { ladder, calls }
}
