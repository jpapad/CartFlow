/** Inline script for <head>: applies the saved (or system) theme before the first paint. */
export const THEME_SCRIPT = `(function(){try{var t=localStorage.getItem("cartflow-theme");if(t!=="dark"&&t!=="light")t=matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";document.documentElement.setAttribute("data-theme",t)}catch(e){}})()`;
