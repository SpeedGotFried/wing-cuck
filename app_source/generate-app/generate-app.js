}
const fs = require('fs')
const path = require('node:path')
const { rootOrgDomains } = require('./rootorgDomains')
const { exec, spawn } = require('child_process')
const rootOrgs = ['FIFA', 'Infosys']

const environments = ['live', 'stage', 'dev', 'pfqa']

async function updateClientAssets(rootOrg, environment) {
  const stringDataToUpdate = fs.readFileSync(path.join('./generate-app/assets-to-update.json'), {
    encoding: 'utf8',
    flag: 'r',
  })
  const dataToUpdate = JSON.parse(stringDataToUpdate)
  console.log('STEP1: Updating client assets !')
  const rootOrgDataToUpdate = dataToUpdate[rootOrg] || {}

  Object.keys(rootOrgDataToUpdate).forEach(filename => {
    if (filename === 'site-config') {
      return
    }
    const fileToUpdate = rootOrgDataToUpdate[filename].location
    const fieldsToUpdate = rootOrgDataToUpdate[filename].fields
    const stringfileData = fs.readFileSync(path.join(fileToUpdate), {
      encoding: 'utf8',
      flag: 'r',
    })
    const fileData = JSON.parse(stringfileData)
    Object.keys(fieldsToUpdate).forEach(field => {
      const fields = field.split('.')
      const value = fieldsToUpdate[field]
      let ref = fileData
      for (let i = 0; i < fields.length - 1; i++) {
        const key = fields[i]
        if (!ref.hasOwnProperty(key)) {
          ref[key] = {}
        }
        ref = ref[key]
      }
      ref[fields[fields.length - 1]] = value
    })
    fs.writeFileSync(path.join(fileToUpdate), JSON.stringify(fileData))
  })
  console.log('STEP1: Completed!')
}

async function updateAppName(appName) {
  console.log('STEP4: Updating app name !')
  const filename = 'package.json'
  const stringfileData = fs.readFileSync(path.join(filename), {
    encoding: 'utf8',
    flag: 'r',
  })
  const fileData = JSON.parse(stringfileData)
  fileData.name = appName
  fs.writeFileSync(path.join(filename), JSON.stringify(fileData))

  console.log('STEP4: Completed!')
}

function updateTSFiles(rootOrg, environment) {
  console.log('STEP2: Updating type script files !')
  const DOMAIN = rootOrgDomains[rootOrg + '-' + environment]
  let fileData = fs.readFileSync(path.join('src/modules/common/utils/constants.ts'), {
    encoding: 'utf8',
    flag: 'r',
  })

  const data = { ROOTORG: rootOrg, DOMAIN, DEV_MODE: false }
  Object.keys(data).forEach(key => {
    const regEx = new RegExp(`export ${key === 'DOMAIN' ? 'let' : 'const'} ${key} = .*`, 'g')
    fileData = fileData.replace(
      regEx,
      `export ${key === 'DOMAIN' ? 'let' : 'const'} ${key} = ${
        key !== 'DEV_MODE' ? '"' + data[key] + '"' : data[key]
      }`,
    )
  })

  fs.writeFileSync(path.join('src/modules/common/utils/constants.ts'), fileData)
  console.log('STEP2: Completed !')
}

async function buildTypeScriptFiles() {
  console.log('STEP3: Building Typescript files!')
  await executeCommand('npm run tsbuild')
  console.log('STEP3: Completed!')
}

async function buildApp() {
  console.log('STEP5: Building App!')
  await executeCommand('npm run make')
  console.log('STEP5: Completed!')
}
function executeCommand(command) {
  return new Promise((resolve, reject) => {
    console.log('Executing ', command)
    const child = spawn(command, [], { shell: true })
    child.stdout.pipe(process.stdout)
    child.stderr.pipe(process.stderr)

    child.on('close', code => {
      if (code === 0) {
        resolve()
      } else {
        reject(new Error())
      }
    })
  })
}

async function init() {
  try {
    const args = process.argv
    const rootOrg = args[2] || 'Infosys'
    const environment = args[3]?.toLowerCase() || 'dev'
    const appName = args[4] || rootOrg + '-' + environment + '-' + 'wingspan'
    if (!rootOrgs.includes(rootOrg)) {
      throw Error('Invalid Rootorg !')
    }

    if (!environments.includes(environment)) {
      throw Error('Invalid Enviroment !')
    }

    console.log(`Building for rootOrg ${rootOrg} , environment ${environment}`)

    // step1
    updateClientAssets(rootOrg, environment)

    //step2
    updateTSFiles(rootOrg, environment)

    //step3
    await buildTypeScriptFiles()
    //step4
    await updateAppName(appName)
    //step5
    await buildApp()
  } catch (err) {
    console.log(err)
  }
}
init(