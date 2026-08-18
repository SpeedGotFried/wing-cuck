}
export function setLocalStorage() {
  return `localStorage.setItem(
    'filtersTranslation',
    JSON.stringify({
      en: {
        contentType: {
          translatedField: 'Content Type',
          value: {
            Survey: 'Survey',
            'Learning Journey': 'Learning Journey',
            'Learning Path': 'Program',
            Program: 'Program',
            Channel: 'Channel',
            Resource: 'Resource',
            Collection: 'Module',
            Course: 'Course',
            'Knowledge Board': 'Knowledge Board',
            Module: 'Module',
          },
        },
      },
    }),
  )`
