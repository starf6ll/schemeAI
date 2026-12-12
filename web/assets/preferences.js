(function () {
  const apply = (theme) => {
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'light' ? '#f4f4ef' : '#0f0f0e');
  };
  try {
    apply(localStorage.getItem('freezer-theme') === 'light' ? 'light' : 'dark');
  } catch {
    // Storage can be unavailable in private or embedded contexts; dark is still the default.
    apply('dark');
  }
})();
