}
import fs from 'fs'
import path from 'path'
import { app } from 'electron'
import { NsApp } from '@common/models/common.model'

const SITE_CONFIG_RELATIVE_PATH = path.join(
  'assets',
  'app_player_and_toc_offline',
  'assets',
  'site-config.json',
)

const SITE_CONFIG_UPDATES: Record<string, Record<string, string>> = {
  FIFA: {
    'logos.app': 'assets/instances/FIFA/appLogos/FIFA-RED_Logo_blue_v41736240679735.png',
    'logos.company': 'assets/instances/FIFA/appLogos/FIFA-RED_Logo_blue_v41736240679735.png',
    'logos.appBottomNav': 'assets/instances/FIFA/appLogos/FIFA-RED_Logo_blue_v41736240679735.png',
    'logos.appTransparent': 'assets/instances/FIFA/appLogos/FIFA-RED_Logo_blue_v41736240679735.png',
    'logos.defaultContent': 'assets/instances/FIFA/appLogos/FIFA-RED_Logo_blue_v41736240679735.png',
    'details.appName': 'FIFA',
    defaultThemeClass: 'theme-blue_olympus-heart_of_ice',
    rootOrg: 'FIFA',
  },
  INFOSYS: {
    'logos.app': 'assets/instances/Lex/app_logos/lex-logo-transparent.svg',
    'logos.company': 'assets/instances/Lex/app_logos/lex-logo-transparent.svg',
    'logos.appBottomNav': 'assets/instances/Lex/app_logos/lex-logo-transparent.svg',
    'logos.appTransparent': 'assets/instances/Lex/app_logos/lex-logo-transparent.svg',
    'logos.defaultContent': 'assets/instances/Lex/app_logos/lex-logo-transparent.svg',
    'details.appName': 'Lex',
    defaultThemeClass: 'theme-onsen-night_blue',
    rootOrg: 'Infosys',
  },
}

function isUnsafePathSegment(segment: string) {
  return segment === '__proto__' || segment === 'constructor' || segment === 'prototype'
}

function setNestedValue(target: Record<string, any>, keyPath: string, value: string) {
  const parts = keyPath.split('.')
  if (parts.some(isUnsafePathSegment)) {
    return
  }

  let ref = target

  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i]
    if (isUnsafePathSegment(key)) {
      return
    }

    if (!Object.prototype.hasOwnProperty.call(ref, key) || typeof ref[key] !== 'object') {
      ref[key] = {}
    }
    ref = ref[key]
  }

  const finalKey = parts[parts.length - 1]
  if (isUnsafePathSegment(finalKey)) {
    return
  }

  ref[finalKey] = value
}

function resolveSiteConfigPath() {
  const candidates: string[] = []

  if (app.isPackaged) {
    // In a packaged app, main.js is at app.asar/app/main.js, so __dirname is
    // app.asar/app. Files marked with asarUnpack land at app.asar.unpacked/app/...
    // We must target that unpacked copy explicitly because fs.writeFileSync
    // cannot write into app.asar — Electron only intercepts reads, not writes.
    const unpackedAppDir = __dirname.replace('app.asar', 'app.asar.unpacked')
    candidates.push(path.join(unpackedAppDir, SITE_CONFIG_RELATIVE_PATH))
  } else {
    candidates.push(
      path.join(__dirname, SITE_CONFIG_RELATIVE_PATH),
      path.join(process.cwd(), 'app', SITE_CONFIG_RELATIVE_PATH),
      path.join(app.getAppPath(), 'app', SITE_CONFIG_RELATIVE_PATH),
    )
  }

  return candidates.find(candidate => fs.existsSync(candidate))
}

function getTenantKey(tenantData: NsApp.Tenant) {
  const code = tenantData?.code?.trim().toUpperCase()
  if (code && SITE_CONFIG_UPDATES[code]) {
    return code
  }

  try {
    const hostname = new URL(tenantData?.url || '').hostname.toLowerCase()
    if (hostname.includes('fifa')) {
      return 'FIFA'
    }
  } catch (error) {
    console.log(`Unable to parse tenant URL for site config update: ${error}`)
  }

  return 'INFOSYS'
}

export async function updateSiteConfigForTenant(tenantData: NsApp.Tenant) {
  try {
    const siteConfigPath = resolveSiteConfigPath()
    if (!siteConfigPath) {
      console.log('site-config.json not found. Skipping dynamic update.')
      return
    }

    const tenantKey = getTenantKey(tenantData)
    const fieldsToUpdate = SITE_CONFIG_UPDATES[tenantKey]
    if (!fieldsToUpdate) {
      console.log(`No site-config mapping found for tenant ${tenantKey}. Skipping update.`)
      return
    }

    const content = fs.readFileSync(siteConfigPath, 'utf8')
    const parsedContent = JSON.parse(content)

    Object.entries(fieldsToUpdate).forEach(([keyPath, value]) => {
      setNestedValue(parsedContent, keyPath, value)
    })

    fs.writeFileSync(siteConfigPath, JSON.stringify(parsedContent, null, 2), 'utf8')
    console.log(`Updated site-config.json for tenant ${tenantKey}`)
  } catch (error) {
    console.log(`Failed to update site-config.json dynamically: ${error}`)
  }
