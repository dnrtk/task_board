// fontsource の CSS から woff2 だけを参照する fonts.css を生成(バイナリを小さく保つため)
import { readFileSync, writeFileSync } from 'node:fs'
const out = []
for (const w of [400, 500, 700]) {
  const css = readFileSync(`node_modules/@fontsource/ibm-plex-sans-jp/${w}.css`, 'utf8')
  out.push(css
    .replace(/url\(\.\/files\//g, 'url(../node_modules/@fontsource/ibm-plex-sans-jp/files/')
    .replace(/,\s*url\([^)]*\.woff\) format\('woff'\)/g, ''))
}
writeFileSync('src/fonts.css', out.join('\n'))
