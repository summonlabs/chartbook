/* Local: a beat a second for a page in a background tab (js/feed.js), whose own timers the browser slows to one a minute. */
setInterval(() => postMessage(0), 1000);
