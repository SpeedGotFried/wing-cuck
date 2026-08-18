>
const progressBar = document.querySelector('.progress-bar')
const dots = document.querySelector('#dots')
const statusLabel = document.querySelector('#status-text')

let dotCount = 0
let progress = 0
const duration = 60000
const step = 100
let interval1, interval2, interval3

window.addEventListener('message', event => {
  if (event.data.type === 'main-application-loaded') {
    progress = 100
    updateProgress(progress)
    finishSplash()
    window.desktopAppRef['SPLASH_FINISHED']()
  }
  // todo: to uncomment later
  // if (event.data.type === 'db-updated') {
  //   progress = 70
  //   clearInterval(interval2)
  //   phase2()
  // }
})

interval1 = setInterval(() => {
  progress += 1
  updateProgress(progress)
  if (progress >= 30) {
    clearInterval(interval1)
    phase1()
  }
}, step)

function phase1() {
  const target = 70
  const increment = (step / duration) * (target - 30)

  interval2 = setInterval(() => {
    progress += increment
    if (progress >= target) {
      clearInterval(interval2)
      // todo: to comment later
      phase2()
    }
    updateProgress(progress)
  }, step)
}

function phase2() {
  const target = 90
  const increment = (step / duration) * (target - 70)

  interval3 = setInterval(() => {
    progress += increment
    if (progress >= target) {
      clearInterval(interval3)
    }
    updateProgress(progress)
  }, step)
}
function updateProgress(p) {
  progressBar.style.width = `${Math.min(p, 100)}%`
}

setInterval(() => {
  dotCount = (dotCount + 1) % 4
  statusLabel.textContent = getLoadingText(progress)
  dots.innerText = '.'.repeat(dotCount).padEnd(4, ' ')
}, 400)

function getLoadingText(progress) {
  if (progress < 20) {
    return 'Loading'
  } else if (progress < 40) {
    return 'Initializing application'
  } else if (progress < 60) {
    return 'Updating'
  } else if (progress < 80) {
    return 'Setting up environment'
  } else {
    return 'Almost there'
  }
}
function finishSplash() {
  clearInterval(interval1)
  clearInterval(interval2)
  clearInterval(interval3)
