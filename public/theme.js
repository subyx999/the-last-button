(() => {
  const key = 'tlb-theme'
  let saved = null
  try {
    saved = localStorage.getItem(key)
  } catch (error) {
    console.warn('Could not read the saved appearance preference.', error)
  }
  const preference = saved === 'light' || saved === 'dark' || saved === 'system' ? saved : 'light'
  const theme = preference === 'system'
    ? matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
    : preference
  const root = document.documentElement
  root.dataset.theme = theme
  root.dataset.themePreference = preference
  root.style.colorScheme = theme
  const themeColor = document.querySelector('meta[name="theme-color"]')
  if (themeColor) themeColor.content = theme === 'dark' ? '#171715' : '#f2efe7'
})()
