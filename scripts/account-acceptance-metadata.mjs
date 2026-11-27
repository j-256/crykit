import { lstat } from 'node:fs/promises'
import { basename } from 'node:path'

export const OS_METADATA_NAME = '.DS_Store'

// Case-insensitive filesystems can resolve alternate spellings to the same metadata file
export function isAccountInputMetadataName(name) {
  return name.toLowerCase() === OS_METADATA_NAME.toLowerCase()
}

export function hasAccountInputMetadataSegment(path) {
  return path.split(/[/\\]/).some(isAccountInputMetadataName)
}

export async function copyAccountRuntimeInput(source) {
  if (!isAccountInputMetadataName(basename(source))) return true
  if (!(await lstat(source)).isFile()) throw new Error(`Unsupported qualification asset type: ${source}`)
  return false
}
