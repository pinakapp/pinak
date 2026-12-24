// Vor dem ersten Rendern: gespeichertes Theme (system | light | dark) als Klasse auf <html> setzen, damit nichts aufblitzt.
(function () {
  try {
    var t = localStorage.getItem('pinak:theme');
    var dark = t === 'dark' || (t !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
    var r = document.documentElement;
    r.classList.toggle('dark', dark);
    r.style.colorScheme = dark ? 'dark' : 'light';
  } catch (e) { /* ohne localStorage: Systemeinstellung per CSS */ }
})();
