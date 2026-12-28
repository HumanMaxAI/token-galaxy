import { build } from 'esbuild'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pluginRoot = path.join(root, 'orca-token-galaxy')
const entry = path.join(pluginRoot, 'src', 'standalone', 'index.ts')
const cssPath = path.join(pluginRoot, 'src', 'panel', 'styles.css')
const outPath = path.join(root, 'token_galaxy', 'standalone_template.html')
const marker = '__TOKEN_GALAXY_EMBEDDED_DATA__'

const result = await build({
  entryPoints: [entry],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['es2020'],
  charset: 'utf8',
  minify: true,
  legalComments: 'none',
  write: false
})

const js = result.outputFiles[0].text.trim()
if (js.includes('</script')) {
  throw new Error('Bundled standalone script contains a literal </script sequence')
}

const css = fs.readFileSync(cssPath, 'utf8').trim()
const template = `<!doctype html>
<!-- Token Galaxy standalone page. MIT License, Copyright (c) 2026 HumanMaxAI. Bundles only this project's own code. -->
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'none'; font-src 'none'; connect-src 'none'; media-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'">
<title>Token Galaxy</title>
<style>
${css}

/* Standalone page only: fill the window instead of an Orca sidebar card. */
html,
body {
  background: #05060a;
  min-height: 100vh;
}
#g {
  min-height: 100vh;
  border-radius: 0;
}
</style>
</head>
<body class="tg-standalone">
<script id="tg-data" type="application/json">${marker}</script>
<script>
${js}
</script>
</body>
</html>
`

if (template.split(marker).length - 1 !== 1) {
  throw new Error('The standalone template must contain the data marker exactly once')
}
if (/https?:\/\//i.test(template)) {
  throw new Error('The standalone template must not contain external URLs')
}
fs.writeFileSync(outPath, template, 'utf8')
console.log(`Wrote ${path.relative(root, outPath)} (${Buffer.byteLength(template)} bytes)`)
