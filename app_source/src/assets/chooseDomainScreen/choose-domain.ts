.
import { NsApp } from '@common/models/common.model'

document.addEventListener('DOMContentLoaded', () => {
  void (async () => {
    try {
      const version = await (window as any).iapProctorRef?.IAP_GET_APP_VERSION?.()
      const el = document.getElementById('app-version')
      if (el && version) el.textContent = `v${version}`
    } catch {
      /* IPC not ready yet — version label stays blank */
    }
  })()

  const input: HTMLInputElement = document.getElementById('domain') as HTMLInputElement
  const button: HTMLButtonElement = document.getElementById('submit-btn') as HTMLButtonElement
  const errorMsg: HTMLElement = document.getElementById('error-msg') as HTMLElement
  const msg: HTMLElement = document.getElementById('msg') as HTMLElement
  let timeOut: any
  const domainCodeHash: { [code: string]: NsApp.Tenant } = {}
  button!.disabled = true
  button?.classList.add('disabled-md-button')
  button?.classList.remove('md-button')
  fetch(
    'https://lex.infosysapps.com/web/jsons/lex-live/native-apps-tenants-default-default-default.json',
  )
    .then(async response => {
      const rawdata: { tenants: NsApp.Tenant[] } = await response.json()

      const data = rawdata.tenants
      data.forEach(element => {
        domainCodeHash[element.code.toLowerCase()] = element
      })
      button.classList.remove('disabled-md-button')
      button.classList.add('md-button')
      button.disabled = false
    })
    .catch(error => {
      console.error(error)
      errorMsg.style.display = 'block'
      errorMsg.style.color = ''
      errorMsg.style.background = ''
      errorMsg.innerHTML = `
            <div>
              <div style="font-weight:bold; padding:8px 0">Application Launching Failed!</div>
              <div style="padding-bottom:6px">
              Click here to
              <a onclick="location.reload()" style="color:#00aeef; cursor:pointer;">
                reload
              </a>
              or try again after some time.
              </div>
              <div>
              If the issue still persists, <a href="mailto:wingspan-support@infosys.com" style="color:#00aeef;text-decoration:underline;">report here</a>.
              </div>
            </div>
            `

      button.disabled = true
      input.disabled = true
      button.classList.add('disabled-md-button')
      button.classList.remove('md-button')
    })
  button.addEventListener('click', () => {
    const code = input.value?.trim()
    errorMsg.style.display = 'none'
    updateDomain(code)
  })

  input.addEventListener('keydown', (event: KeyboardEvent) => {
    console.log(event)
    errorMsg.style.display = 'none'
    if (event.key === 'Enter' && input.value) {
      const code = input.value?.trim()
      updateDomain(code)
    }
  })
  function updateDomain(code: string) {
    if (!code) {
      errorMsg.style.display = 'block'
      errorMsg.textContent = 'Please enter a code or URL.'
      clearTimeout(timeOut)
      timeOut = setTimeout(() => {
        errorMsg.style.display = 'none'
      }, 3000)
    } else if (
      code.includes('localhost') || code.includes('127.0.0.1') ||
      (code && domainCodeHash[code.toLowerCase()]) ||
      Object.values(domainCodeHash).some(obj => {
        return (
          code.startsWith(obj.url) ||
          (obj.subdomain && code.includes(obj.subdomain) && code.startsWith('https://'))
        )
      })
    ) {
      const obj = domainCodeHash[code.toLowerCase()] || { url: code }
      ;(window as any).commonRef['UPDATE_DOMAIN'](obj)
      msg.textContent = `Loading ...`
      msg.style.display = 'block'
    } else {
      errorMsg.style.display = 'block'
      errorMsg.textContent = 'Invalid code or URL. Please try again.'
      clearTimeout(timeOut)
      timeOut = setTimeout(() => {
        errorMsg.style.display = 'none'
      }, 3000)
    }
  }
}