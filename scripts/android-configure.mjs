import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { patchManifest } from './androidManifest.mjs'

const root = 'android/app/src/main'
const packagePath = 'java/com/ntinginya/personallifeos'
const templatePath = 'scripts/android/com/ntinginya/personallifeos'

const files = ['MainActivity.java', 'JarvisAppControlPlugin.java']

for (const name of files) {
  const source = join(templatePath, name)
  const destination = join(root, packagePath, name)

  if (!existsSync(source)) {
    console.error(`Missing JARVIS Android template: ${source}`)
    process.exit(1)
  }

  mkdirSync(dirname(destination), { recursive: true })
  copyFileSync(source, destination)
  console.log(`Installed ${destination}`)
}

const manifest = process.argv[2] || join(root, 'AndroidManifest.xml')

if (!existsSync(manifest)) {
  console.error(`Not found: ${manifest}. Generate Android first.`)
  process.exit(1)
}

const before = readFileSync(manifest, 'utf8')
const after = patchManifest(before)

if (after !== before) writeFileSync(manifest, after)

console.log(
  after === before
    ? 'AndroidManifest.xml already configured.'
    : 'AndroidManifest.xml configured.'
)
console.log('JARVIS Android native setup complete.')
