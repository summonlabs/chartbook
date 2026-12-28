// The last quote title (quote.js renderQuote keeps it), set before the first paint: the window does not open as a bare
// "ChartBook". A classic script in <head>, not inline: the page's CSP allows no inline script.
// A title saved before the name's capital B ("Chartbook") is shown with it.
try {
  const t = localStorage.getItem("cd.lastTitle");
  if(t && (t.endsWith("ChartBook") || t.endsWith("Chartbook"))) document.title = t.replace(/ · Chartbook$/, " · ChartBook");
} catch {}
