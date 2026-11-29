try {
  if (localStorage.getItem('jungil-theme') === 'dark') document.documentElement.dataset.theme = 'dark';
} catch {
  // Keep the default theme when local storage is unavailable.
}
