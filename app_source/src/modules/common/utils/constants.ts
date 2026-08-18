}
export let DOMAIN = "https://lex.infosysapps.com"
export let SOURCE = 'WINGSPAN'
export const ROOTORG = "Infosys"
export const DEV_MODE = false
export const loadLocalHostPlayer = false

export function setDomain(domain: string) {
  DOMAIN = domain
}

export function setSource(source: string) {
  SOURCE = source
