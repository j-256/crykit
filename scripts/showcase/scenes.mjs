export const scenes = [
  {
    file: 'cover.png', height: 1120, heading: 'Nomad crystal', route: '#/map/base/630',
    alt: 'Nomad crystal selected on the world map with its location and coordinates',
  },
  {
    file: 'build.png', height: 1240, heading: 'Rowan',
    section: 'Plan a build', mentions: ['Rowan', 'Warrior', 'gear', 'skills'],
    alt: "Rowan's Warrior build with class growth, battle skills, and equipped gear",
  },
  {
    file: 'team.png', height: 1460, heading: 'Sample starter Team',
    members: ['Rowan', 'Mira', 'Tavi', 'Sol'],
    section: 'Check a party', mentions: ['4 across', 'Team gear', 'Mira and Sol', 'two copies', 'Hemp Robe'],
    alt: 'Team gear requirements and the equipment of four sample party members side by side',
  },
  {
    file: 'reference.png', height: 1120, heading: 'Artisan Rapier',
    section: 'Find an item', mentions: ['Artisan Rapier', 'proficiency', 'buy', 'pass'],
    alt: 'Artisan Rapier stats, purchasing requirements, and merchant location',
  },
]
export const viewportWidth = 1440
// Raise pixel density to keep small labels sharp when enlarged without changing the layout or map zoom
export const density = 4

export function validateScene(scene, { heading, inFrame, imagesReady, overflow, errors, members }) {
  const issues = [...errors]
  if (heading !== scene.heading) issues.push('Expected ' + scene.heading + ', found ' + heading)
  if (scene.members && (members?.length !== scene.members.length || scene.members.some((name, i) => members[i] !== name))) {
    issues.push('Expected team members ' + scene.members.join(', ') + ', found ' + (members?.join(', ') || 'none'))
  }
  if (!inFrame) issues.push('Subject outside the viewport or obscured')
  if (!imagesReady) issues.push('Incomplete artwork')
  if (overflow) issues.push('Horizontal overflow')
  if (issues.length) throw new Error(scene.file + ': ' + issues.join(', '))
}

export async function stableFrame(capture) {
  // Chromium encodes identical frames consistently within a run
  const maxFrames = 6
  let previous
  for (let attempt = 0; attempt < maxFrames; attempt++) {
    const frame = await capture()
    if (previous?.equals(frame)) return frame
    previous = frame
  }
  throw new Error('Page remained unstable after ' + maxFrames + ' frames')
}
