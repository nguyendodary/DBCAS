import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const css = readFileSync(path.join(root, 'frontend/src/index.css'), 'utf8')

function block(selector) {
  const start = css.indexOf(selector)
  if (start < 0) throw new Error(`Missing token block ${selector}`)
  const open = css.indexOf('{', start)
  let depth = 0
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1
    if (css[i] === '}') {
      depth -= 1
      if (depth === 0) return css.slice(open + 1, i)
    }
  }
  throw new Error(`Unclosed token block ${selector}`)
}

function tokens(text) {
  return Object.fromEntries(
    [...text.matchAll(/--([\w-]+):\s*(#[0-9a-f]{3,8})\s*;/gi)].map((match) => [
      match[1],
      match[2],
    ]),
  )
}

function rgb(hex) {
  let value = hex.slice(1)
  if (value.length === 3) value = [...value].map((char) => char + char).join('')
  return [0, 2, 4].map((index) => parseInt(value.slice(index, index + 2), 16))
}

function luminance(hex) {
  const channels = rgb(hex).map((value) => {
    const channel = value / 255
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]
}

function hex(channels) {
  return `#${channels.map((value) => Math.round(value).toString(16).padStart(2, '0')).join('')}`
}

function contrast(foreground, background) {
  const a = luminance(foreground)
  const b = luminance(background)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

const themes = {
  dark: tokens(block(':root {')),
  light: tokens(block(":root[data-theme='light'] {")),
}

// Every text token is checked on every generic reading surface. Semantic text is
// additionally checked on its own tinted surface. Disabled text is checked at
// 3:1 because WCAG 2.2 SC 1.4.3 exempts inactive controls, but we still require
// it to be perceivable.
const textTokens = [
  'text',
  'text-muted',
  'text-subtle',
  'text-faint',
  'brand-text',
  'brand-soft',
  'primary',
  'success-text',
  'warning-text',
  'danger-text',
  'info-text',
  'secondary-text',
  'neutral-status-text',
]
const surfaces = ['bg', 'surface', 'surface-elevated', 'surface-muted', 'surface-sidebar']
const semanticOwn = [
  ['success-text', 'success-surface'],
  ['warning-text', 'warning-surface'],
  ['danger-text', 'danger-surface'],
  ['primary-foreground', 'primary'],
]

const graphicalPairs = [
  'chart-1',
  'chart-2',
  'chart-3',
  'chart-4',
  'chart-5',
  'chart-6',
  'chart-7',
  'chart-8',
  'chart-9',
  'chart-10',
  'chart-target',
]

let failed = 0
let checked = 0
for (const [name, values] of Object.entries(themes)) {
  console.log(`\n${name} theme`)
  for (const foreground of textTokens) {
    for (const background of surfaces) {
      if (!values[foreground] || !values[background]) continue
      checked += 1
      const ratio = contrast(values[foreground], values[background])
      const pass = ratio >= 4.5
      if (!pass) failed += 1
      console.log(
        `  ${pass ? 'PASS' : 'FAIL'} ${foreground} on ${background}: ${ratio.toFixed(2)}:1`,
      )
    }
  }
  if (values['text-disabled']) {
    for (const background of ['surface', 'surface-muted']) {
      if (!values[background]) continue
      checked += 1
      const ratio = contrast(values['text-disabled'], values[background])
      const pass = ratio >= 3
      if (!pass) failed += 1
      console.log(
        `  ${pass ? 'PASS' : 'FAIL'} text-disabled on ${background}: ${ratio.toFixed(2)}:1 (inactive 3:1)`,
      )
    }
  }
  for (const [foreground, background] of semanticOwn) {
    if (!values[foreground] || !values[background]) continue
    checked += 1
    const ratio = contrast(values[foreground], values[background])
    const pass = ratio >= 4.5
    if (!pass) failed += 1
    console.log(
      `  ${pass ? 'PASS' : 'FAIL'} ${foreground} on ${background}: ${ratio.toFixed(2)}:1`,
    )
  }
  for (const foreground of graphicalPairs) {
    for (const background of ['surface', 'bg']) {
      if (!values[foreground] || !values[background]) continue
      checked += 1
      const ratio = contrast(values[foreground], values[background])
      const pass = ratio >= 3
      if (!pass) failed += 1
      console.log(
        `  ${pass ? 'PASS' : 'FAIL'} ${foreground} on ${background}: ${ratio.toFixed(2)}:1 (graphic 3:1)`,
      )
    }
  }
}

function check(label, foreground, background, minimum, note = '') {
  checked += 1
  const ratio = contrast(foreground, background)
  const pass = ratio >= minimum
  if (!pass) failed += 1
  console.log(`  ${pass ? 'PASS' : 'FAIL'} ${label}: ${ratio.toFixed(2)}:1${note}`)
}

// Theme structure: form-control borders (--border-strong) must reach 3:1 on
// every surface (WCAG 2.2 SC 1.4.11), and in the light theme white cards must
// stand apart from the page canvas.
for (const theme of ['dark', 'light']) {
  const values = themes[theme]
  console.log(`\n${theme} structure`)
  if (theme === 'light') {
    check('surface on bg (card vs page)', values.surface, values.bg, 1.05, ' (separation 1.05:1)')
  }
  for (const background of surfaces) {
    check(`border-strong on ${background}`, values['border-strong'], values[background], 3, ' (control 3:1)')
  }
}

// In light mode the learner hero (.hero-photo), its video and the landing stay
// dark photo surfaces with fixed light text colours. REFERENCE_PHOTO_PIXEL is
// the brightest 10 % of the hero photo behind its text, sampled in the browser
// on 2026-12-04 (relative luminance 0.56). That text must reach 4.5:1 (3:1 for
// the large page title) over that pixel under the thinnest stop of the light
// --animated-media-overlay. The dark theme's hero uses theme tokens under its
// own 72-84 % overlay and is checked the same way.
const REFERENCE_PHOTO_PIXEL = [198, 198, 198]
const heroText = {
  dark: [
    [":root:not([data-theme='light']) .page-hero .hero-sub", 4.5],
  ],
  light: [
    [":root[data-theme='light'] .hero-photo-inner h1", 3],
    [":root[data-theme='light'] .page-hero .hero-sub", 4.5],
    [":root[data-theme='light'] .page-hero .eyebrow", 4.5],
    [":root[data-theme='light'] .hero-photo-inner > .mb-7 > div:first-child p", 4.5],
  ],
}

function ruleColor(selector, theme) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = css.match(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`))
  if (!match) throw new Error(`Missing rule ${selector}`)
  const value = match[1].match(/(?:^|[;{\s])color:\s*([^;]+);/)?.[1].trim()
  if (!value) throw new Error(`Rule ${selector} sets no color`)
  const token = value.match(/^var\(--([\w-]+)\)$/)
  const resolved = token ? themes[theme][token[1]] : value
  if (!/^#[0-9a-f]{6}$/i.test(resolved ?? '')) throw new Error(`Cannot resolve ${selector} color ${value}`)
  return resolved
}

for (const [theme, selector] of [['dark', ':root {'], ['light', ":root[data-theme='light'] {"]]) {
  const overlay = block(selector).match(/--animated-media-overlay:\s*linear-gradient\(([\s\S]*?)\);/)
  if (!overlay) throw new Error(`Missing ${theme} --animated-media-overlay`)
  const stops = [...overlay[1].matchAll(/rgb\(\s*(\d+)\s+(\d+)\s+(\d+)\s*\/\s*([\d.]+)\s*\)/g)].map(
    (stop) => [Number(stop[1]), Number(stop[2]), Number(stop[3]), Number(stop[4])],
  )
  if (!stops.length) throw new Error(`${theme} --animated-media-overlay has no rgb stops`)
  const thinnest = stops.reduce((low, stop) => (stop[3] < low[3] ? stop : low))
  const alpha = thinnest[3]
  const pixel = hex(REFERENCE_PHOTO_PIXEL.map((value, index) => thinnest[index] * alpha + value * (1 - alpha)))
  console.log(`\n${theme} hero photo (bright photo pixel under a ${Math.round(alpha * 100)} % overlay = ${pixel})`)
  for (const [rule, minimum] of heroText[theme]) {
    check(rule, ruleColor(rule, theme), pixel, minimum)
  }
}

// The landing stays a dark photo surface in light mode too: its header icon
// buttons and every stop of the title gradient must reach 3:1 over the same
// bright photo pixel under the thinnest light overlay stop.
{
  const light = block(":root[data-theme='light'] {")
  const overlay = light.match(/--animated-media-overlay:\s*linear-gradient\(([\s\S]*?)\);/)
  const stops = [...overlay[1].matchAll(/rgb\(\s*(\d+)\s+(\d+)\s+(\d+)\s*\/\s*([\d.]+)\s*\)/g)].map(
    (stop) => [Number(stop[1]), Number(stop[2]), Number(stop[3]), Number(stop[4])],
  )
  const thinnest = stops.reduce((low, stop) => (stop[3] < low[3] ? stop : low))
  const photo = REFERENCE_PHOTO_PIXEL.map((value, index) => thinnest[index] * thinnest[3] + value * (1 - thinnest[3]))
  const button = block(":root[data-theme='light'] .landing-header .header-icon-button {")
  const glass = button.match(/background:\s*rgb\(\s*(\d+)\s+(\d+)\s+(\d+)\s*\/\s*([\d.]+)\s*\)/)
  if (!glass) throw new Error('Missing light landing header icon background (rgb with alpha)')
  const behindIcon = hex(photo.map((value, index) => Number(glass[index + 1]) * Number(glass[4]) + value * (1 - Number(glass[4]))))
  console.log(`\nlight landing (photo pixel ${hex(photo)}, icon button background ${behindIcon})`)
  check('landing header icon', ruleColor(":root[data-theme='light'] .landing-header .header-icon-button", 'light'), behindIcon, 3)
  const title = block(":root[data-theme='light'] .landing-title {").match(/background-image:\s*linear-gradient\(([^;]*)\);/)
  if (!title) throw new Error('Missing light landing title gradient')
  const titleStops = [...title[1].matchAll(/#[0-9a-f]{6}\b|var\(--([\w-]+)\)/gi)].map((stop) => (stop[1] ? themes.light[stop[1]] : stop[0]))
  for (const stop of titleStops) check(`landing title gradient stop ${stop}`, stop, hex(photo), 3)
}

// Admin pages put their title and description directly on a photo (.page-photo).
// The worst photo pixel is black, so text must pass over black under the veil.
{
  const light = block(":root[data-theme='light'] {")
  const match = light.match(
    /--page-photo-veil:\s*rgb\(\s*(\d+)\s+(\d+)\s+(\d+)\s*\/\s*([\d.]+)\s*\)/,
  )
  if (!match) throw new Error('Missing light --page-photo-veil (rgb with alpha)')
  const worst = hex([1, 2, 3].map((index) => Number(match[index]) * Number(match[4])))
  console.log(`\nlight admin photo (black pixel under the veil = ${worst})`)
  for (const foreground of ['text', 'text-muted', 'text-subtle', 'text-faint', 'primary', 'danger-text']) {
    const value = themes.light[foreground]
    if (!value) continue
    checked += 1
    const ratio = contrast(value, worst)
    const pass = ratio >= 4.5
    if (!pass) failed += 1
    console.log(`  ${pass ? 'PASS' : 'FAIL'} ${foreground} on photo: ${ratio.toFixed(2)}:1`)
  }
}

console.log(`\n${checked} contrast pairs checked`)
if (failed) {
  console.error(`${failed} contrast check(s) failed`)
  process.exit(1)
}
console.log('All contrast checks passed')
