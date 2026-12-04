export const stableVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/

export function assertStableRelease(name, version, distTag) {
  if (!stableVersion.test(version) || distTag !== 'latest')
    throw new Error(`Expected a stable version on latest for ${name}, got ${version} on ${distTag}`)
}
