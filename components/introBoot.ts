/** Session flag for the opening splash. Shared by the inline boot script and the client component. */
export const INTRO_STORAGE_KEY = "shodhsabha-intro-seen";

/**
 * Runs before the splash is parsed so a repeat visit in this tab does not paint the overlay.
 * `?intro=1` forces a replay for the demo. Kept synchronous and tiny on purpose.
 */
export const INTRO_BOOT_SCRIPT = `(function(){try{var q=new URLSearchParams(location.search);if(q.get("intro")==="1")return;if(sessionStorage.getItem(${JSON.stringify(INTRO_STORAGE_KEY)})==="1"){document.documentElement.setAttribute("data-intro","skip");}}catch(e){}})();`;
