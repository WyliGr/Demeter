try {
  var t = localStorage.getItem('demeter.theme.v1');
  if (t !== 'dark' && t !== 'light') {
    t = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  document.documentElement.dataset.theme = t === 'dark' ? 'demeter-dark' : 'demeter';
} catch (e) {
  document.documentElement.dataset.theme = 'demeter';
}
