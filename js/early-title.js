// What the last visit looked like, set before the first paint. A classic script in <head>, not inline: the page's CSP
// allows no inline script.
// The last quote title (quote.js renderQuote keeps it): the window does not open as a bare "ChartBook".
// A title saved before the name's capital B ("Chartbook") is shown with it.
try {
  const t = localStorage.getItem("cd.lastTitle");
  if(t && (t.endsWith("ChartBook") || t.endsWith("Chartbook"))) document.title = t.replace(/ · Chartbook$/, " · ChartBook");
} catch {}
// The last theme (js/theme-scope.js rememberTheme keeps it): the saved data, which a linked phone reads encrypted,
// comes after the first paint, and every other theme opened with a flash of the default one.
try {
  const html = document.documentElement, ok = v => typeof v === "string" && /^[a-z][a-z-]{1,30}$/.test(v);
  const last = JSON.parse(localStorage.getItem("cd.lastTheme") || "null");
  if(last && ok(last.theme)){
    html.dataset.theme = last.theme;
    if(ok(last.scheme)) html.dataset.scheme = last.scheme;
    // the parts of the page that show a theme of their own, as the parser makes them
    const put = (el, attr, v) => { if(el && v) el.setAttribute(attr, v); };
    const icon = /^icons\/chartbook[a-z-]*\.svg$/.test(last.icon) ? last.icon : "";
    const dress = () => {
      put(document.querySelector('meta[name="theme-color"]'), "content", last.bar);
      put(document.querySelector('link[rel="icon"]'), "href", icon);
      for(const img of document.querySelectorAll(".logo img, #errBox .err-head img")) put(img, "src", icon);
      const side = document.getElementById("sidePanel");
      if(side && ok(last.side) && last.side !== last.theme){ put(side, "data-theme", last.side); put(side, "data-scheme", html.dataset.scheme); }
    };
    const seen = new MutationObserver(dress);
    seen.observe(html, { childList: true, subtree: true });
    document.addEventListener("DOMContentLoaded", () => { seen.disconnect(); dress(); }, { once: true });
  } else if(!localStorage.getItem("cd.userdata") && matchMedia("(prefers-color-scheme: light)").matches) html.dataset.theme = "light";   // the first start ever: theme.js systemTheme
} catch {}
