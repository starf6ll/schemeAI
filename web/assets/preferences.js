try {
  if (localStorage.getItem('freezer-theme') === 'light') document.documentElement.dataset.theme = 'light';
} catch { /* The system still works without browser storage. */ }
