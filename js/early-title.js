// The last quote title (quote.js renderQuote keeps it), set before the first paint: the window does not open as a bare
// "Chartbook". A classic script in <head>, not inline: the page's CSP allows no inline script.
try {
  const t = localStorage.getItem("cd.lastTitle");
  if(t && t.endsWith("Chartbook")) document.title = t;
} catch {}
